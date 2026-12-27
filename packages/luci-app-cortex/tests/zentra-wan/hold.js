#!/usr/bin/env node
/*
 * Saving on the Internet, WiFi and network pages only keeps a change for
 * Unsaved Changes: the dialogs and boxes with a save button of their own, on
 * the real modules with a small uci, rpc and page. Documentation addresses.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const res = path.join(__dirname, '../../htdocs/luci-static/resources');

String.prototype.format = function (...a) { let i = 0; return this.replace(/%[sd]/g, () => String(a[i++])); };

let pass = 0, fail = 0;
function eq(got, want, what) {
	if (JSON.stringify(got) === JSON.stringify(want)) { pass++; return; }
	fail++;
	console.log(`FAIL ${what}\n   got:  ${JSON.stringify(got)}\n   want: ${JSON.stringify(want)}`);
}

/* a page element, as much of one as these modules use */
class Node {
	constructor(tag, attr, kids) {
		Object.assign(this, { tag, on: {}, kids: [], style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } });
		Object.entries(attr || {}).forEach(([ k, v ]) => { if (typeof v == 'function') this.on[k] = v; else if (v != null) this[k == 'class' ? 'className' : k] = v; });
		this.fill(kids);
	}
	fill(kids) { this.kids = [].concat(kids ?? []).flat(9).filter((x) => x !== '' && x != null); }
	append(...x) { this.kids.push(...x); }
	appendChild(x) { this.kids.push(x); return x; }
	insertBefore(x) { this.kids.push(x); }
	addEventListener(k, fn) { this.on[k] = fn; }
	setAttribute(k, v) { this[k] = v; }
	contains() { return false; }
	get text() { return this.kids.map((k) => k instanceof Node ? k.text : String(k)).join(''); }
	all(tag) { return this.kids.flatMap((k) => k instanceof Node ? (k.tag == tag ? [ k ] : []).concat(k.all(tag)) : []); }
	button(label) { return this.all('button').filter((b) => b.text == label)[0]; }
	querySelector() { return null; }
	querySelectorAll() { return []; }
}
const E = (tag, attr, kids) => new Node(tag, attr, kids);

function world(confs, replies) {
	const log = [];
	let nid = 0;
	const find = (c, s) => (confs[c] || []).filter((x) => x['.name'] == s)[0];
	const uci = {
		sections: (c, t) => (confs[c] || []).filter((s) => !t || s['.type'] == t),
		get: (c, s, o) => o == null ? find(c, s) : find(c, s)?.[o],
		get_first: () => 'router',
		set: (c, s, o, v) => { find(c, s)[o] = v; },
		unset: (c, s, o) => { delete find(c, s)[o]; },
		add: (c, t, n) => { const s = n || `new${++nid}`; (confs[c] ??= []).push({ '.name': s, '.type': t }); return s; },
		remove: (c, s) => { confs[c] = confs[c].filter((x) => x['.name'] != s); },
		load: () => Promise.resolve(), unload() {},
		save: () => { log.push('save'); return Promise.resolve(); }
	};
	const ui = {
		modal: null,
		showModal: (t, kids) => { ui.modal = new Node('modal', {}, kids); return ui.modal; },
		hideModal: () => { ui.modal = null; },
		addNotification() {},
		changes: { changes: {}, init: () => { log.push('indicator'); return Promise.resolve(); }, apply: () => { log.push('APPLY'); } }
	};
	const rpc = { declare: (d) => (...a) => { log.push(d.method); return Promise.resolve(replies?.[d.method] ?? {}); } };
	const dom = { content: (n, k) => n.fill(k) };
	const L = { toArray: (x) => x == null || x === '' ? [] : Array.isArray(x) ? x : String(x).split(/\s+/).filter(Boolean), env: { resource: '/luci-static/resources' }, resource: (x) => x, url: (...x) => x.join('/'), hasSystemFeature: () => true };
	const cls = { extend: (o) => o };
	const doc = { dispatchEvent: (e) => log.push(e.detail), addEventListener() {}, createTextNode: (x) => x, querySelector: () => null, getElementById: () => null, createElementNS: (ns, tag) => new Node(tag) };
	const base = { baseclass: cls, view: cls, uci, ui, rpc, dom, poll: { add() {} },
		'cortex.apply': { run: () => { log.push('APPLY'); return Promise.resolve(true); }, checkAddress: () => null, neighbours: () => [] },
		'cortex.chanai': {}, 'cortex.ui': { check: () => '', group: () => '' }, 'cortex.chart': { rrd: () => Promise.resolve(null) } };
	const done = {};
	const load = (n) => {
		if (base[n]) return base[n];
		if (done[n]) return done[n];
		const src = fs.readFileSync(path.join(res, `${n.replace(/\./g, '/')}.js`), 'utf8');
		const req = [ ...src.matchAll(/^'require ([a-z0-9.]+)(?: as ([a-z0-9]+))?';$/gmi) ].map((m) => [ m[2] || m[1].split('.').pop(), m[1] ]);

		return done[n] = new Function('L', '_', 'E', 'document', 'window', 'location', 'CustomEvent', 'sessionStorage', 'history', ...req.map((r) => r[0]), src)(
			L, (s) => s, E, doc, {}, { hostname: '192.0.2.1', hash: '', pathname: '/' }, class { constructor(t, o) { this.detail = o.detail; } },
			{ getItem: () => null, setItem() {}, removeItem() {} }, { replaceState() {} }, ...req.map((r) => load(r[1])));
	};

	return { load, uci, ui, confs, log };
}

const tick = () => new Promise((r) => setTimeout(r, 5));
const TOAST = 'No changes to apply';	/* the ui stub counts no change */

/* a router that joined another one's WiFi (198.51.100.0/24) */
const joined = () => ({
	network: [ { '.name': 'lan', '.type': 'interface', proto: 'static', ipaddr: '192.0.2.1/25', device: 'br-lan' }, { '.name': 'wwan', '.type': 'interface', proto: 'dhcp' } ],
	firewall: [ { '.name': 'z1', '.type': 'zone', name: 'lan', network: [ 'lan' ], forward: 'REJECT' }, { '.name': 'z2', '.type': 'zone', name: 'wan', network: [ 'wwan' ] } ],
	wireless: [ { '.name': 'radio0', '.type': 'wifi-device', band: '2g' }, { '.name': 'sta', '.type': 'wifi-iface', device: 'radio0', mode: 'sta', network: 'wwan', ssid: 'Main', encryption: 'psk2', key: 'example-key' } ],
	dhcp: [ { '.name': 'lan', '.type': 'dhcp', interface: 'lan' } ]
});
const LIVE = [ { interface: 'wwan', up: true, 'ipv4-address': [ { address: '198.51.100.20', mask: 24 } ] } ];

(async () => {
	/* the repeater */
	let w = world(joined());
	let rp = w.load('cortex.repeaterui'), rep = w.load('cortex.repeater'), up = () => w.load('cortex.wifiwan').uplink();
	let shown = 0;

	rp.extend(up(), LIVE, () => shown++);
	await tick();
	w.log.length = 0;
	eq(/Nothing changes until you confirm it under Unsaved Changes/.test(w.ui.modal.text), true, 'the dialog says when it takes effect');
	await w.ui.modal.button('Save').on.click();
	eq([ w.log, shown, w.ui.modal, rep.find()?.net ], [ [ 'save', 'indicator', TOAST ], 1, null, 'wwan' ], 'extend: saved, not applied');

	w.ui.changes.changes = { network: [ [ 'add', 'repeater', 'interface' ], [ 'set', 'repeater', 'proto', 'relay' ] ] };
	let box = rp.box(rep.find(), LIVE, () => {}, () => shown++);
	eq([ /will extend Main once you confirm/.test(box.text), /not connected to/.test(box.text) ], [ true, false ], 'a repeater that waits reads plainly');
	w.log.length = 0;
	rp.undo(rep.find(), LIVE, true, () => shown++);
	await tick();
	w.log.length = 0;
	await w.ui.modal.button('Stop Extending').on.click();
	eq([ w.log, shown, rep.find(), up()?.net ], [ [ 'save', 'indicator', 'Saved. Confirm it under Unsaved Changes to use it.' ], 2, null, 'wwan' ], 'undo: saved, not applied');

	/* a connection that waits itself has no address to go by */
	w = world(joined());
	rp = w.load('cortex.repeaterui');
	w.ui.changes.changes = { wireless: [ [ 'set', 'sta', 'ssid', 'Main' ] ] };
	rp.extend(up(), LIVE);
	eq([ /saved but not in use yet/.test(w.ui.modal.text), !!w.ui.modal.button('Save') ], [ true, false ], 'no switch before the connection is confirmed');

	/* the local network moves away from the main router's addresses */
	w = world(joined());
	const t = { address: '203.0.113.1', netmask: '255.255.255.128', cidr: '203.0.113.0/25', offset: 0 };
	w.load('cortex.wifiwanui').move('lan', t, () => shown++);
	await tick();
	w.log.length = 0;
	await w.ui.modal.button('Save').on.click();
	eq([ w.log, shown, w.uci.get('network', 'lan', 'ipaddr') ], [ [ 'save', 'indicator', TOAST ], 3, '203.0.113.1/25' ], 'move: saved, not applied');

	/* what waits: rpcd's lists */
	const z = w.load('cortex.zwan');
	w.ui.changes.changes = { network: [ [ 'set', 'wan2', 'interface' ], [ 'set', 'wan', 'metric', '5' ], [ 'remove', 'old' ], [ 'remove', 'lan', 'dns' ] ] };
	eq([ 'wan2', 'wan', 'old', 'lan', 'x' ].map((n) => [ z.isNew('network', n), z.waits('network', n) ]), [ [ true, true ], [ false, true ], [ false, true ], [ false, true ], [ false, false ] ], 'new and changed sections');
	eq([ z.waits('network', 'wan', [ 'metric' ]), z.waits('network', 'wan', [ 'proto' ]), z.waits('wireless', 'wan') ], [ true, false, false ], 'one option, another file');
	w.ui.changes.changes = undefined;
	eq([ z.isNew('network', 'wan'), z.waits('network', 'wan') ], [ false, false ], 'not read yet');

	/* the speed test's schedule: the saved one, not the one in use */
	const used = { enabled: false, interval: 'daily', hours: 6, time: '03:00', weekday: 0, minute: 4, hour: 3 };
	const sched = (o) => world({ 'cortex-speedtest': [ Object.assign({ '.name': 'schedule', '.type': 'schedule', enabled: '0', interval: 'daily', hours: '6', time: '03:00', weekday: '0' }, o) ] }, { get_schedule: used }).load('cortex.speedtest').schedule();
	eq(await sched(), used, 'nothing waits');
	eq(await sched({ enabled: '1', time: '05:30' }), Object.assign({}, used, { enabled: true, time: '05:30', minute: null, hour: null }), 'a saved schedule that waits');

	/* WAN Mode */
	const st = { running: true, staged: true, mode: 'failover', targets: [ '192.0.2.53' ], interval: 10, down: 3, steering: true, active: 'wan', candidates: [],
		wans: [ { name: 'wan', enabled: true, exists: true, known: true, up: true, healthy: true, rtt: 9, weight: 50 }, { name: 'wan2', enabled: true, exists: true, known: false, up: false, weight: 50 } ] };
	w = world({}, { set: { ok: true } });
	const mw = w.load('cortex.multiwan'), set = w.load('cortex.set');
	const root = mw.settings(set, st, () => { shown++; });
	eq([ /saved but not in use yet/.test(root.text), /Traffic goes through/.test(root.text), /Not applied yet/.test(root.text), /Down/.test(root.text) ], [ true, false, true, false ], 'saved WAN Mode reads plainly');

	/* the lists: what is saved but not in use yet says so */
	const page = async (name, confs, changes, props) => {
		const p = world(confs);
		p.ui.changes.changes = changes;
		const v = Object.assign(p.load(`view.cortex.set.${name}`), { root: new Node('div'), live: {} }, props);
		v.list ? v.list() : v.draw();
		await tick();
		return v.root.text;
	};
	const two = Object.assign(joined(), { system: [], sqm: [] });
	two.network.push({ '.name': 'wan2', '.type': 'interface', proto: 'dhcp', device: 'lan3' }, { '.name': 'iot', '.type': 'interface', proto: 'static', ipaddr: '203.0.113.1/25' },
		{ '.name': 'r1', '.type': 'route', interface: 'lan', target: '198.51.100.128/25' });
	two.firewall[1].network.push('wan2');
	const fresh = { network: [ [ 'set', 'wan2', 'interface' ], [ 'set', 'iot', 'interface' ], [ 'add', 'r1', 'route' ] ] };
	const count = (s) => s.split('Not applied yet').length - 1;
	eq(count(await page('internet', two, fresh, { ports: [], hist: [], upstream6: () => '', wanAccess: () => '', offload: () => '' })), 1, 'a new Internet connection');
	eq(count(await page('networks', two, fresh, { leases: [], globals: () => '' })), 1, 'a new network');
	eq(count(await page('ddns', two, {}, { st: { installed: true, services: [ { id: 'ddns1', host: 'home.example.net', provider: '', iface: 'wan2', family: '4', enabled: true, waiting: true } ] } })), 1, 'a new Dynamic DNS name');

	two.wireless.push({ '.name': 'ap1', '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'iot', ssid: 'IoT' });
	const wifi = { rinfo: {}, freq: { radio0: [ { channel: 1 }, { channel: 6 } ] }, cpEdit: {}, plan: () => '', schedule: () => '', excluded: () => new Set() };
	eq(count(await page('wifi', two, { wireless: [ [ 'add', 'ap1', 'wifi-iface' ], [ 'set', 'radio0', 'disabled', '0' ] ] }, wifi)), 2, 'a new WiFi and a radio switched on');
	eq(count(await page('routing', two, fresh, { live: [], kernel: [], type: 'all', sel: { fam: new Set(), iface: new Set(), state: new Set() }, pg: {}, ifaces: [], ruleBoxes: () => [] })), 1, 'a new route');

	/* the Channel Plan's own save button */
	w = world(two);
	const plan = Object.assign(w.load('view.cortex.set.wifi'), wifi, { root: new Node('div'), cpEdit: { radio0: new Set([ 6 ]) }, list() {} });
	await plan.savePlan();
	eq([ w.log, w.uci.get('wireless', 'radio0', 'chanlist') ], [ [ 'save', 'indicator', TOAST ], [ '1' ] ], 'Channel Plan: saved, not applied');

	/* the browser's network while the new address waits: the one in use */
	const n = Object.assign(world(two).load('view.cortex.set.networks'), { live: { lan: { 'ipv4-address': [ { address: '192.0.2.129', mask: 25 } ] }, iot: { 'ipv4-address': [ { address: '192.0.2.1', mask: 25 } ] } } });
	eq(n.sessNet(), 'iot', 'this browser\'s network, by the address in use');

	/* the pages and modules of this area never apply */
	const files = [ 'ports', 'devices', 'topology', 'set/internet', 'set/wifi', 'set/networks', 'set/ddns', 'set/routing' ].map((f) => `view/cortex/${f}`)
		.concat([ 'vlan', 'vlanui', 'wan', 'wanform', 'wifiwan', 'wifiwanui', 'repeater', 'repeaterui', 'multiwan', 'zwan', 'speedtest', 'radio' ].map((f) => `cortex/${f}`));
	eq(files.filter((f) => /changes\.apply\s*\(|set\.apply(Unchecked)?\s*\(|uci\.apply\s*\(/.test(fs.readFileSync(path.join(res, `${f}.js`), 'utf8'))), [], 'no page applies by itself');

	console.log(`${pass} passed, ${fail} failed`);
	process.exit(fail ? 1 : 0);
})();
