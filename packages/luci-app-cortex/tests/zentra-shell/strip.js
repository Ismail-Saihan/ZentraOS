// The scripts are shipped without their comment blocks (the package's
// Makefile): the same code must be left. Compares the tokens of each file
// with node's own parser.
//   node --expose-internals strip.js SOURCE_DIR STRIPPED_DIR
'use strict';
const fs = require('fs'), path = require('path');
const acorn = require('internal/deps/acorn/acorn/dist/acorn');

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.js') ? [ path.join(d, e.name) ] : []);
const tokens = (s) => Array.from(acorn.tokenizer(`(function(){${s}\n})`, { ecmaVersion: 'latest' }), (t) => `${t.type.label}|${t.value?.pattern ?? t.value}`).join('\n');
const [ , , src, out ] = process.argv;
let bad = 0, before = 0, after = 0;

for (const f of walk(src)) {
	const a = fs.readFileSync(f, 'utf8'), b = fs.readFileSync(path.join(out, path.relative(src, f)), 'utf8');
	const notice = (s) => (s.match(/\/\*[\s\S]*?\*\//g) || []).filter((c) => /licen|copyright/i.test(c) && /^[ \t]*\/\*/.test(c)).length;

	before += a.length;
	after += b.length;
	if (tokens(a) !== tokens(b)) { bad++; console.log(`FAIL other code after stripping: ${f}`); }
	if (notice(a) !== notice(b)) { bad++; console.log(`FAIL a licence text is lost: ${f}`); }
}

console.log(`${before} -> ${after} characters`);
process.exit(bad || !before || after >= before ? 1 : 0);
