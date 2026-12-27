// LuCI writes a bare string child as HTML: E('p', {}, s), dom.content(n, s),
// dom.append(n, s) and the titles of ui.showModal() and ui.addNotification().
// Inside an array it is text. Names come from strangers (SSIDs, host names,
// log lines, imported files), so only fixed texts may be passed bare.
//   node --expose-internals html.js FILE_OR_DIR...
'use strict';
const fs = require('fs'), path = require('path');
const acorn = require('internal/deps/acorn/acorn/dist/acorn');

const walk = (d) => !fs.statSync(d).isDirectory() ? [ d ] : fs.readdirSync(d).flatMap((n) => walk(path.join(d, n))).filter((f) => f.endsWith('.js'));

/* names that hold nodes or arrays everywhere they are passed bare */
const NODES = [ 'nodes', 'body', 'children', 'kids', 'out', 'head', 'buttons', 'lines', 'chips', 'grids', 'items', 'l', 'svg', 'options', 'undefined' ];
/* calls that give a string */
const TEXT = [ 'format', 'join', 'replace', 'String', 'trim', 'slice', 'toString', 'toUpperCase', 'toLowerCase', 'toFixed', 'netLabel', 'upLong' ];

function safe(n) {
	switch (n?.type) {
	case undefined: case 'Literal': case 'ArrayExpression': case 'ObjectExpression': return true;
	case 'TemplateLiteral': return !n.expressions.length;
	case 'ConditionalExpression': return safe(n.consequent) && safe(n.alternate);
	case 'LogicalExpression': return safe(n.right) && (n.operator == '&&' || safe(n.left));
	case 'AssignmentExpression': return safe(n.right);
	case 'Identifier': return NODES.includes(n.name);
	case 'MemberExpression': return [ 'node', 'link' ].includes(n.property.name);
	case 'CallExpression': {
		const name = n.callee.property?.name ?? n.callee.name;

		return name == '_' ? n.arguments[0].type == 'Literal' : !TEXT.includes(name);
	}
	}
	/* a chain (a?.b()) is judged by what it holds */
	return n.type == 'ChainExpression' ? safe(n.expression) : false;
}

/* LuCI prints null and undefined in a list as those words; '' prints nothing */
function empty(n) {
	switch (n?.type) {
	case 'Literal': return n.raw == 'null';
	case 'Identifier': return n.name == 'undefined';
	case 'ConditionalExpression': return empty(n.consequent) || empty(n.alternate);
	case 'LogicalExpression': return empty(n.right);
	}
	return false;
}

const prints = (n) => n?.type == 'ArrayExpression' && n.elements.some(empty);

function sinks(call) {
	const a = call.arguments, c = call.callee;

	if (c.name == 'E')
		return [ a.length > 2 ? a[2] : a[1] ];
	if ([ 'content', 'append' ].includes(c.property?.name) && c.object.name == 'dom')
		return [ a[1] ];
	if ([ 'showModal', 'addNotification', 'addTimeLimitedNotification' ].includes(c.property?.name))
		return [ a[0], a[1] ];
	return [];
}

function check(src, name) {
	const found = [];
	const visit = (n) => {
		if (!n || typeof n != 'object') return;
		if (Array.isArray(n)) return n.forEach(visit);
		if (n.type == 'CallExpression')
			sinks(n).filter((x) => !safe(x) || prints(x)).forEach((x) => found.push(`${name}:${x.loc.start.line}: ${src.slice(x.start, x.end).replace(/\s+/g, ' ').slice(0, 110)}`));
		for (const k in n) if (k != 'loc') visit(n[k]);
	};

	visit(acorn.parse(src, { ecmaVersion: 'latest', allowReturnOutsideFunction: true, locations: true }));

	return found;
}

/* the check itself: each of these is a hole, each of those is not */
const bad = [ "E('p', {}, x.name)", "E('p', `a ${b}`)", "dom.content(n, _('%s').format(ssid))", "dom.content(n, e.message)", "dom.content(n, a ? 'x' : b)",
	"ui.showModal(_('Block %s?').format(c.display), [])", "ui.addNotification(name, [])", "dom.content(n, [ t || null ])", "E('p', {}, [ a ? b : null ])" ];
const good = [ "E('p', {}, [ x.name ])", "E('p', { 'title': x })", "dom.content(n, '')", "dom.content(n, _('Saved.'))", "ui.showModal([ x ], [])", "dom.content(n, set.box(x))" ];
let fail = 0;

bad.forEach((s) => { if (!check(s, '').length) { fail++; console.log(`FAIL not caught: ${s}`); } });
good.forEach((s) => { if (check(s, '').length) { fail++; console.log(`FAIL caught by mistake: ${s}`); } });

const files = process.argv.slice(2).flatMap(walk);

files.forEach((f) => check(fs.readFileSync(f, 'utf8'), path.basename(f)).forEach((l) => { fail++; console.log(`FAIL text used as HTML (put it in [ ]) or null in a list (use ''): ${l}`); }));
console.log(`${files.length} scripts, ${fail} failed`);
process.exit(fail || !files.length ? 1 : 0);
