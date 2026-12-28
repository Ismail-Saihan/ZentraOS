// Host test: Save on the System pages, Channel AI and Internet Latency only
// stages. Nothing is applied, a page shows what is staged, and a second save
// can take the first one back. node hold.js
'use strict';
const { world } = require('../zentra-sec/lib.js');
const js = (x) => JSON.stringify(x);
let bad = 0, n = 0;
const eq = (a, b, what) => { n++; if (js(a) !== js(b)) { bad++; console.log(`FAIL ${what}: ${js(a)} != ${js(b)}`); } };
const all = (node, tag, text) => node.all((x) => x.tag == tag && (text == null || x.text == text));
const settle = () => new Promise((ok) => setTimeout(ok, 5));

/* a view on the fake uci; editors[]: every editor it opened, last draw first */
function open(w, file, extra) {
	const editors = [];

	w.set.editor = (o) => { editors.unshift(o); return new (w.set.info('').constructor)('div'); };

	const p = w.use(`view/cortex/set/${file}.js`, Object.assign({ data: w.data, set: w.set, sys: w.use('cortex/system.js', { data: w.data, set: w.set }) }, extra));

	p.root = new (w.set.info('').constructor)('div');

	/* what set.editor's Save does with the values, then its redraw */
	const save = async (vals) => {
		const o = editors[0], v = Object.assign(o.form.values(), vals);

		await o.save(v);
		await w.uci.save();
		eq(typeof o.saved, 'function', `${file} redraws after a save`);
		await o.saved();
	};

	return { p, save, get form() { return editors[0].form; } };
}

(async () => {
	const conf = { system: [ { '.name': 'sys', '.type': 'system', hostname: 'router', zonename: 'UTC' }, { '.name': 'ntp', '.type': 'timeserver', server: [ '192.0.2.1' ] } ],
		luci: [ { '.name': 'main', '.type': 'core' } ], cortex: [], network: [], firewall: [],
		'cortex-led': [ { '.name': 'main', '.type': 'led', on: '1' } ],
		dropbear: [ { '.name': 'ssh', '.type': 'dropbear', enable: '1', Port: '22', PasswordAuth: 'on', RootPasswordAuth: 'on' } ] };
	const w = world(conf);

	Object.assign(w.set.info('').constructor.prototype, { toggleAttribute() {}, closest: () => null });

	/* General, with the online lookups */
	const g = open(w, 'management');
	g.p.zones = {}; g.p.clock = null;
	g.p.draw();
	eq([ g.form.values().devIcons, g.form.values().ispOn ], [ true, true ], 'lookups are on by default');
	await g.save({ hostname: 'router' });
	eq(w.of('cortex'), [], 'untouched lookups are not written');
	await g.save({ ispOn: false });
	eq([ w.uci.get('cortex', 'ui', 'isp_lookup'), w.uci.get('cortex', 'ui', 'device_icons') ?? null, g.form.values().ispOn ], [ '0', null, false ], 'provider lookup staged');
	await g.save({ ispOn: true });
	eq([ w.uci.get('cortex', 'ui', 'isp_lookup'), w.of('cortex').length ], [ '1', 1 ], 'and taken back');

	const l = open(w, 'lights');
	l.p.draw();
	await l.save({ on: false });
	eq(l.form.values().on, false, 'lights show what is staged');
	await l.save({ on: true });
	eq(w.uci.get('cortex-led', 'main', 'on'), '1', 'lights taken back');

	/* SSH: the second save compares with the first, not with the start */
	const a = open(w, 'access', { document: { getElementById: () => null } });
	a.p.keys = [ { data: 'x', type: 'ssh-ed25519' } ]; a.p.status = {};
	a.p.draw();
	await a.save({ pwlogin: false });
	eq([ w.uci.get('dropbear', 'ssh', 'PasswordAuth'), a.form.values().pwlogin ], [ 'off', false ], 'password login staged off');
	await a.save({ pwlogin: true });
	eq(w.uci.get('dropbear', 'ssh', 'PasswordAuth'), 'on', 'and on again');
	eq(w.asked, [], 'nothing was applied');

	/* ZentraOS Cloud: the switch and the server are staged; the state is the router's */
	const zc = world({ 'zentra-cloud': [ { '.name': 'main', '.type': 'cloud', mode: 'off', host: '' } ], dropbear: [], uhttpd: [], luci: [], network: [], firewall: [] });
	Object.assign(zc.set.info('').constructor.prototype, { toggleAttribute() {}, closest: () => null });
	const answer_of = { modes: [ 'off', 'view' ], host: '', state: 'off', shared: false, adopted: false };
	const card = open(zc, 'access', { document: { getElementById: () => null }, rpc: { declare: () => () => Promise.resolve(answer_of) } });
	card.p.keys = []; card.p.status = {};
	card.p.cloudNow = { s: answer_of };
	card.p.draw();
	eq(card.form.values().mode, 'off', 'cloud is off');
	await card.save({ mode: 'view', host: 'cloud.example.net' }).catch((e) => { if (!/declare|status/.test(e.message)) throw e; });
	eq([ zc.uci.get('zentra-cloud', 'main', 'mode'), zc.uci.get('zentra-cloud', 'main', 'host') ], [ 'view', 'cloud.example.net' ], 'cloud staged');
	eq(zc.asked, [], 'and not applied');

	/* Internet Latency: the editor shows staged targets, live data only for those in use */
	const live = { targets: [ { id: 'one', name: 'One', host: 'one.example.com', icon: { state: 'none' } } ], defaults: [] };
	const lw = world({ 'cortex-latency': [ { '.name': 'settings', '.type': 'settings', interval: '30' }, { '.name': 'one', '.type': 'target', name: 'One', host: 'one.example.com' },
		{ '.name': 'two', '.type': 'target', name: 'Two', host: 'two.example.com' } ] });
	let sent = null, staged = 0, answer = { ok: true, staged: true, targets: [] };
	const rpc = { declare: (d) => (...x) => { if (d.method == 'set_targets') { sent = x; return Promise.resolve(answer); } return Promise.resolve(d.method == 'status' ? live : {}); } };

	lw.L.require = () => Promise.resolve(lw.set);
	lw.set.staged = () => { staged++; return Promise.resolve(); };
	const lat = lw.use('cortex/latency.js', { data: lw.data, chart: {}, rpc });
	const box = lat.settings(lw.set, await lat.status());

	await settle();
	eq(all(box, 'div', 'Not applied yet').length, 1, 'the target that waits says so');
	eq(all(box, 'button').filter((b) => /icon/.test(b.at['aria-label'])).length, 1, 'only a target in use has an icon to fetch');
	all(box, 'button', 'Save')[0].dispatchEvent({ type: 'click' });
	await settle();
	eq([ sent[0].map((t) => t.id), sent[1], staged ], [ [ 'one', 'two' ], 30, 1 ], 'saved through the router\'s check, staged');
	eq(lw.asked, [], 'latency: nothing was applied');

	/* Channel AI */
	const cw = world({ wireless: [ { '.name': 'radio0', '.type': 'wifi-device', band: '2g' } ] });
	const seen = [];
	let held = 0;

	cw.set.staged = () => { held++; return Promise.resolve(); };
	const c = cw.use('view/cortex/set/chanai.js', { data: cw.data, set: cw.set, cui: {}, chanai: { fmt: {}, BAND: { '2g': '2.4 GHz' }, default2g: () => [ 1, 6, 11 ],
		setSettings: (o) => { seen.push(o); return Promise.resolve({ ok: true, staged: true }); } } });

	c.radios = () => [ { name: 'radio0', band: '2g' } ];
	c.st = {};
	c.cfg = { enabled: true, nightly: true, window_start: '03:00', window_end: '05:00', radios: {}, min_gain: 0.2, stay_bonus: 0.15, max_stations: 16, min_sta_ratio: 0.7, busy_bytes: 1000000, call_bytes: 150000 };

	const cb = c.settingsBox(), sw = all(cb, 'input').filter((i) => i.type == 'checkbox')[0], btn = all(cb, 'button', 'Save')[0];

	for (const to of [ false, true ]) {
		sw.checked = to;
		btn.dispatchEvent({ type: 'click' });
		await settle();
	}
	eq([ seen, held ], [ [ { enabled: false }, { enabled: true } ], 2 ], 'Channel AI: two saves, both staged');
	eq(cw.asked, [], 'Channel AI: nothing was applied');

	console.log(bad ? `hold.js: ${bad} of ${n} failed` : `hold.js: ok (${n})`);
	process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL hold.js', e); process.exit(1); });
