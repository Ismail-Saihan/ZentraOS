/*
 * The Policy Engine modules on an in-memory uci and a stand-in DOM. The
 * editors are driven through their forms: fill() takes the values the form
 * starts with, changes some, runs the visible rows' checks and saves.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const RES = path.join(__dirname, '../../htdocs/luci-static/resources');

const _ = (s) => s;
String.prototype.format = function(...a) { let i = 0; return this.replace(/%[sd]/g, () => String(a[i++])); };

class Node {
	constructor(tag, at, kids) {
		this.tag = tag; this.at = at || {}; this.kids = []; this.on = {}; this.style = {}; this.dataset = {}; this.className = this.at.class || '';
		this.value = this.at.value ?? ''; this.checked = this.at.checked != null; this.selected = this.at.selected != null; this.disabled = this.at.disabled != null; this.type = this.at.type; this.hidden = false;
		this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
		[].concat(kids ?? []).forEach((k) => this.appendChild(k));
		if (tag == 'select') this.value = (this.kids.filter((k) => k.selected)[0] || this.kids[0])?.at.value ?? '';
		Object.keys(this.at).forEach((k) => { if (typeof this.at[k] == 'function') this.addEventListener(k, this.at[k]); });
	}
	appendChild(k) { if (k != null && k !== '') { this.kids.push(k); if (typeof k == 'object') k.parent = this; } return k; }
	addEventListener(t, fn) { (this.on[t] ||= []).push(fn); }
	dispatchEvent(ev) { (this.on[ev.type] || []).forEach((fn) => fn(Object.assign(ev, { target: this, currentTarget: this, stopPropagation() {} }))); }
	setAttribute(k, v) { this.at[k] = v; }
	getAttribute(k) { return this.at[k] ?? null; }
	get children() { return this.kids.filter((k) => typeof k == 'object'); }
	get firstChild() { return this.kids[0]; }
	get lastChild() { return this.kids[this.kids.length - 1] || {}; }
	get selectedOptions() { return this.kids.filter((k) => k.selected); }
	get options() { return this.kids; }
	all(fn) { return this.children.flatMap((k) => (fn(k) ? [ k ] : []).concat(k.all(fn))); }
	querySelector() { return null; }
	querySelectorAll() { return []; }
	scrollIntoView() {} focus() {} remove() {}
	get textContent() { return this.text; }
	get text() { return this.kids.map((k) => typeof k == 'object' ? k.text : String(k)).join(''); }
}

const E = (tag, at, kids) => new Node(tag, at && !Array.isArray(at) && !(at instanceof Node) && typeof at == 'object' ? at : {}, kids ?? (Array.isArray(at) || typeof at == 'string' ? at : []));
const dom = { content: (n, k) => { n.kids = []; [].concat(k ?? []).forEach((x) => n.appendChild(x)); return n; } };
const L = { toArray: (x) => x == null || x === '' ? [] : Array.isArray(x) ? x : String(x).split(/\s+/).filter(Boolean), env: { resource: '/luci-static/resources' }, url: (p) => `/${p}`, resource: (x) => x,
	resolveDefault: (p, d) => Promise.resolve(p).catch(() => d), bind: (f, t) => f.bind(t) };

/* LuCI's baseclass, as far as the modules use it */
const baseclass = { extend: (o) => {
	function C(...a) { this.__init__?.(...a); }

	Object.defineProperties(C.prototype, Object.getOwnPropertyDescriptors(o));
	/* a module is used as an object, Form and Model with new */
	return new Proxy(C, { get: (t, k) => k in t.prototype && k != 'constructor' ? t.prototype[k] : t[k], set: (t, k, v) => { t.prototype[k] = v; return true; } });
} };

function world(conf, opts) {
	opts = opts || {};

	const load = () => JSON.parse(JSON.stringify(conf));
	let db = load();
	let nid = 0;
	const asked = [];
	const find = (c, sid) => (db[c] || []).filter((s) => s['.name'] == sid)[0];
	const uci = {
		load: () => Promise.resolve(), loadPackage: () => Promise.resolve(), save: () => { conf = JSON.parse(JSON.stringify(db)); return Promise.resolve(); },
		unload: (c) => { db[c] = load()[c]; },
		sections: (c, t) => (db[c] || []).filter((s) => !t || s['.type'] == t),
		get: (c, sid, o) => o == null ? find(c, sid) : find(c, sid)?.[o],
		set: (c, sid, o, v) => { find(c, sid)[o] = v; },
		unset: (c, sid, o) => { delete find(c, sid)[o]; },
		add: (c, t, name) => { const sid = name || `new${++nid}`; (db[c] ||= []).push({ '.name': sid, '.type': t }); return sid; },
		remove: (c, sid) => { db[c] = db[c].filter((s) => s['.name'] != sid); },
		move: (c, sid, at, after) => { const s = find(c, sid); db[c] = db[c].filter((x) => x !== s); db[c].splice(db[c].findIndex((x) => x['.name'] == at) + (after ? 1 : 0), 0, s); }
	};
	/* the "You may lose access" question: opts.sure answers it */
	const ui = { changes: { changes: opts.changes || {}, init: () => { asked.push('held'); return Promise.resolve(); }, apply() { asked.push('apply'); } }, hideModal() {}, addNotification() {},
		showModal: (t, kids) => { asked.push(t); kids[kids.length - 1].children[opts.sure ? 1 : 0].dispatchEvent({ type: 'click' }); } };
	const rpc = { declare: (d) => () => Promise.resolve(d.expect ? Object.values(d.expect)[0] : null) };
	const document = { createElementNS: () => new Node('svg'), querySelector: () => null, addEventListener() {}, dispatchEvent() {}, body: new Node('body') };
	const location = Object.assign({ hostname: '192.0.2.1', port: '', protocol: 'http:', hash: '', pathname: '/' }, opts.location);
	const mod = (file, names, vals) => new Function(...names, fs.readFileSync(path.join(RES, file), 'utf8'))(...vals);
	const base = { L, baseclass, dom, uci, ui, rpc, _, E, document, location, poll: {}, window: {}, history: { replaceState() {} }, CSS: { escape: (x) => x },
		HTMLElement: function() {}, CustomEvent: function(t) { this.type = t; }, Event: function(t) { this.type = t; }, view: { extend: (o) => o }, console: { warn() {}, log: console.log } };
	const use = (file, extra) => { const all = Object.assign({}, base, extra); return mod(file, Object.keys(all), Object.values(all)); };

	const data = use('cortex/data.js');
	const set = use('cortex/set.js', { data });
	let open = null;

	set.editor = (o) => { open = o; return E('div'); };

	const cui = { drawer: (t, build) => build(() => {}), chip: data.chip, icon: () => E('i'), check: (t) => E('label', {}, [ t ]), group: (id, t, body) => E('div', {}, [ t ].concat(body)) };
	const fw = use('cortex/fw.js', { data, set, cui });
	const nat = use('cortex/nat.js', { data, set, fw });
	const model = new fw.Model([ { interface: 'lan', device: 'br-lan', 'ipv4-address': [ { address: '192.0.2.1', mask: 24 } ] }, { interface: 'wan', device: 'eth1', 'ipv4-address': [ { address: '203.0.113.9', mask: 24 } ] } ]);
	const zwan = use('cortex/zwan.js', { data, set, cui });
	const page = (file) => use(`view/cortex/set/${file}.js`, { data, set, cui, fw, nat, zwan });
	const clients = () => { return use('view/cortex/clients.js', { data, set, cui, zwan, chart: {}, hw: {}, tun: {}, fs: {} }); };
	const vpn = (state) => {
		const wg = use('cortex/wg.js', { data, set }), tun = use('cortex/wgtun.js', { data, set, wg }), ov = use('cortex/ovpn.js', { data, set, wg, tun });

		return Object.assign(use('view/cortex/set/vpn.js', { data, set, cui, wg, tun, ov, zwan }), { live: {}, ov: state || {}, ddns: [], snap: null });
	};

	/* change values of the open editor and save: resolves to null, or the messages that stopped it */
	const fill = (vals) => {
		const o = open, v = Object.assign(o.form.values(), vals);
		const bad = o.form.rows.filter((r) => r.key && r.validate && (!r.show || r.show(v))).map((r) => [ r.key, r.validate(v[r.key], v) ]).filter((x) => x[1]);
		const unknown = Object.keys(vals).filter((k) => !o.form.rows.some((r) => r.key == k));

		if (unknown.length) throw new Error(`no such field: ${unknown}`);
		if (bad.length) return Promise.resolve(Object.fromEntries(bad));

		return Promise.resolve(o.save(v)).then(() => null, (e) => e.message);
	};

	return { use, uci, data, set, fw, nat, model, page, clients, vpn, ui, fill, asked, L, get open() { return open; }, conf: () => JSON.parse(JSON.stringify(db)), of: (c, t) => uci.sections(c, t) };
}

/* the router's own configuration in small, with documentation addresses */
const BASE = () => ({
	firewall: [
		{ '.name': 'def', '.type': 'defaults', syn_flood: '1', input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' },
		{ '.name': 'zlan', '.type': 'zone', name: 'lan', network: [ 'lan' ], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' },
		{ '.name': 'zwan', '.type': 'zone', name: 'wan', network: [ 'wan' ], input: 'REJECT', output: 'ACCEPT', forward: 'DROP', masq: '1', mtu_fix: '1' },
		{ '.name': 'f1', '.type': 'forwarding', src: 'lan', dest: 'wan' },
		{ '.name': 'ping', '.type': 'rule', name: 'Allow-Ping', src: 'wan', proto: 'icmp', icmp_type: [ 'echo-request' ], family: 'ipv4', target: 'ACCEPT' }
	],
	network: [
		{ '.name': 'loopback', '.type': 'interface', proto: 'static', ipaddr: '127.0.0.1', netmask: '255.0.0.0' },
		{ '.name': 'lan', '.type': 'interface', proto: 'static', device: 'br-lan', ipaddr: '192.0.2.1', netmask: '255.255.255.0' },
		{ '.name': 'wan', '.type': 'interface', proto: 'dhcp', device: 'eth1' }
	], dhcp: [], wireless: []
});

module.exports = { world, BASE, RES };
