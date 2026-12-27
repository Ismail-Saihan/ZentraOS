// Smoke test of the setup wizard (view/cortex/setup.js) with gjs: the real
// cortex/data.js, set.js, radio.js, wan.js, chanai.js and the view are compiled
// as Function bodies, the way LuCI loads them, against stub LuCI objects
// (uci, rpc, view, baseclass, the Cortex backends). No DOM: it checks the
// step list, the defaults, what each step stages in UCI and the review.
//   gjs -m smoke.js RESOURCES_DIR
import GLib from 'gi://GLib';
import System from 'system';

const RES = ARGV[0];
const decoder = new TextDecoder();
let passed = 0, failed = 0;

function check(cond, what) {
	if (cond) {
		passed++;
	}
	else {
		failed++;
		print(`FAIL ${what}`);
	}
}

/* ---- LuCI globals ---- */

String.prototype.format = function(...args) {
	let i = 0;

	return this.replace(/%(0?\d*)(\.\d+)?([sdhqx%])/g, (m, w, p, t) => {
		if (t == '%') return '%';
		let v = args[i++];
		if (t == 'd') v = String(Math.floor(+v));
		v = String(v);
		return w && w[0] == '0' ? v.padStart(+w, '0') : v;
	});
};

const _ = (s) => s;
/* E() throws unless a check sets fakeE: the review step builds plain
   nodes then, read back the way LuCI's dom.append() renders them */
let fakeE = null;
const E = (...a) => { if (fakeE) return fakeE(...a); throw new Error('E() called: the DOM is not part of this test'); };
const L = {
	env: { apply_rollback: 90 },
	toArray(v) {
		if (v == null) return [];
		if (Array.isArray(v)) return v;
		if (typeof v == 'object') return [ v ];
		const s = String(v).trim();
		return s ? s.split(/\s+/) : [];
	},
	url: (...p) => `/cgi-bin/luci/${p.join('/')}`,
	resolveDefault: (p, d) => Promise.resolve(p).catch(() => d),
	resource: (p) => `/luci-static/resources/${p}`
};

function Base() {}
Base.extend = function(proto) {
	const C = function(...a) { if (this.__init__) this.__init__(...a); };
	C.prototype = Object.assign(Object.create(this.prototype), proto);
	C.extend = Base.extend;
	return C;
};

/* ---- a uci store with LuCI's semantics, over { conf: [ section ] } ---- */

function Uci(data) {
	this.d = JSON.parse(JSON.stringify(data));
	this.n = 0;
}

Object.assign(Uci.prototype, {
	sec(conf, sid) { return (this.d[conf] || []).find((s) => s['.name'] == sid) || null; },
	sections(conf, type) { return (this.d[conf] || []).filter((s) => !type || s['.type'] == type); },
	get(conf, sid, opt) {
		const s = this.sec(conf, sid);
		if (!s) return null;
		return opt == null ? s : (s[opt] ?? null);
	},
	set(conf, sid, opt, val) {
		const s = this.sec(conf, sid);
		if (!s) return;
		if (val == null || val === '' || (Array.isArray(val) && !val.length)) delete s[opt];
		else s[opt] = val;
	},
	unset(conf, sid, opt) { const s = this.sec(conf, sid); if (s) delete s[opt]; },
	add(conf, type, name) {
		const sid = name || `new${++this.n}`;
		(this.d[conf] ??= []).push({ '.name': sid, '.type': type });
		return sid;
	},
	remove(conf, sid) { this.d[conf] = (this.d[conf] || []).filter((s) => s['.name'] != sid); },
	load: () => Promise.resolve(),
	save: () => Promise.resolve()
});

/* ---- module loading ---- */

function load(rel, deps) {
	const [ ok, bytes ] = GLib.file_get_contents(`${RES}/${rel}`);
	if (!ok) throw new Error(`cannot read ${rel}`);

	const src = decoder.decode(bytes);
	const names = [];

	for (const m of src.matchAll(/^'require ([A-Za-z0-9_.-]+)(?: as ([A-Za-z0-9_]+))?';$/gm))
		names.push(m[2] || m[1].split('.').pop());

	const fn = new Function('_', 'L', 'E', ...names, src);
	const cls = fn(_, L, E, ...names.map((n) => {
		if (!(n in deps)) throw new Error(`${rel}: no stub for ${n}`);
		return deps[n];
	}));

	return typeof cls == 'function' ? new cls() : cls;
}

let uci;
const uciProxy = new Proxy({}, { get: (t, k) => typeof uci[k] == 'function' ? uci[k].bind(uci) : uci[k] });
const rpc = { declare: () => () => Promise.resolve({}) };
const dom = { content() {}, append(n, k) { if (n?.nodeType == 11) n.kids.push(...[].concat(k)); } };
globalThis.document = { createDocumentFragment: () => ({ nodeType: 11, kids: [] }) };

/* a node's text as dom.append() makes it: a child that is not a node
   becomes the text `${child}` (an array reads "a,b") */
function nodeText(n) {
	const kids = n?.kids;

	if (!Array.isArray(kids)) return n?.nodeType ? nodeText({ kids: [ kids ] }) : String(kids ?? '');

	return kids.map((c) => c?.nodeType ? nodeText(c) : c == null ? '' : `${c}`).join('');
}

/* the u-chip nodes under n */
function chipsOf(n, out = []) {
	if (n?.nodeType == 1 && /(^| )u-chip( |$)/.test(n.attrs?.class || '')) out.push(n);
	[].concat(n?.kids ?? []).forEach((c) => c?.nodeType ? chipsOf(c, out) : Array.isArray(c) && c.forEach((x) => chipsOf(x, out)));
	return out;
}
const ui = { menu: { load: () => Promise.resolve({}) }, changes: { init: () => Promise.resolve(), apply() {} } };
/* the real data.js (the shared facts and helpers), minus what needs the
   DOM or the router; port names stay short ("LAN1") for the checks below */
const dataReal = load('cortex/data.js', { baseclass: Base, rpc, poll: { add: () => null }, uci: uciProxy });
const data = Object.assign(Object.create(dataReal), { icon: () => null, portLabel: (d) => String(d || '').toUpperCase(),
	useStyles: () => Promise.resolve(), load: () => Promise.resolve(null) });
const view = { extend: (p) => Base.extend(p) };
const tasks = [];
const speedtest = { DAYS: [ 'Sunday', 'Monday' ], schedule: () => null, setSchedule: (o) => { tasks.push([ 'speedtest', o ]); return { ok: true }; } };
/* the real LAN bridge lookup (cortex/vlan.js lanBridge) over the fake uci; no VLAN model */
const vlanReal = load('cortex/vlan.js', { baseclass: Base });
const vlan = { model: () => null, write() {}, lanBridge: (io) => vlanReal.lanBridge(io) };
const vui = { io: { sections: (c, t) => uci.sections(c, t) }, lanBridge: () => vlanReal.lanBridge(vui.io), label: (n) => n, wanGuard: (snap, p) => p == 'lan1' ? 'This browser uses LAN1.' : null };
const hw = { offload: () => null };

const set = load('cortex/set.js', { baseclass: Base, dom, uci: uciProxy, ui, rpc, data, safe: {} });
const cui = { cap: () => null };
const chanaiReal = load('cortex/chanai.js', { baseclass: Base, rpc, ui, cui });
const chanai = Object.assign(Object.create(Object.getPrototypeOf(chanaiReal)), chanaiReal, {
	setSettings: (o) => { tasks.push([ 'chanai', o ]); return Promise.resolve({ ok: true }); }
});
const wan = load('cortex/wan.js', { baseclass: Base, uci: uciProxy, set, vlan, vui });
const radio = load('cortex/radio.js', { baseclass: Base, uci: uciProxy, data, set, chanai });
const tzc = load('cortex/tzcountry.js', { baseclass: Base });
const update = load('cortex/update.js', { baseclass: Base, dom, poll: { stop() {} }, rpc, ui, data });
function wizard() {
	return load('view/cortex/setup.js', { view, dom, uci: uciProxy, ui, rpc, request: {}, data, set, hw, wan, vui, chanai, radio, speedtest, tzc, update });
}

/* ---- fixtures ---- */

const FRESH = {
	network: [
		{ '.name': 'loopback', '.type': 'interface', proto: 'static', device: 'lo', ipaddr: '127.0.0.1', netmask: '255.0.0.0' },
		{ '.name': 'globals', '.type': 'globals', ula_prefix: 'auto' },
		{ '.name': 'br', '.type': 'device', name: 'br-lan', type: 'bridge', ports: [ 'lan1', 'lan2', 'lan3', 'lan4' ], igmp_snooping: '1', multicast_querier: '1' },
		{ '.name': 'lan', '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.254', netmask: '255.255.255.0', ip6assign: '60' }
	],
	wireless: [
		{ '.name': 'radio0', '.type': 'wifi-device', band: '2g', country: 'IN', htmode: 'HT20', disabled: '1' },
		{ '.name': 'default_radio0', '.type': 'wifi-iface', device: 'radio0', network: 'lan', mode: 'ap', ssid: 'OpenWrt', encryption: 'none', disabled: '1' },
		{ '.name': 'radio1', '.type': 'wifi-device', band: '5g', country: 'IN', htmode: 'VHT80', disabled: '1' },
		{ '.name': 'default_radio1', '.type': 'wifi-iface', device: 'radio1', network: 'lan', mode: 'ap', ssid: 'OpenWrt', encryption: 'none', disabled: '1' }
	],
	dhcp: [
		{ '.name': 'lan', '.type': 'dhcp', interface: 'lan', start: '100', limit: '150', leasetime: '12h' },
		{ '.name': 'wan', '.type': 'dhcp', interface: 'wan', ignore: '1' }
	],
	firewall: [
		{ '.name': 'd', '.type': 'defaults', flow_offloading: '1', flow_offloading_hw: '1' },
		{ '.name': 'zl', '.type': 'zone', name: 'lan', network: [ 'lan' ] },
		{ '.name': 'zw', '.type': 'zone', name: 'wan', network: [ 'wan', 'wan6' ] },
		{ '.name': 'ping', '.type': 'rule', name: 'Allow-Ping', src: 'wan' }
	],
	system: [ { '.name': 'sys', '.type': 'system', hostname: 'OpenWrt', zonename: 'UTC', timezone: 'UTC0' } ],
	cortex: [ { '.name': 'setup', '.type': 'setup' } ],
	luci: [ { '.name': 'main', '.type': 'core', lang: 'auto' }, { '.name': 'languages', '.type': 'internal' } ],
	dropbear: [ { '.name': 'main', '.type': 'dropbear', PasswordAuth: 'on', Port: '22' } ],
	'adblock-fast': [ { '.name': 'config', '.type': 'adblock-fast', enabled: '0' } ],
	upnpd: [ { '.name': 'config', '.type': 'upnpd', enabled: '0' } ]
};

function loadResults(st) {
	return [ null, st, null,
		{ 'UTC': { tzstring: 'UTC0' }, 'Asia/Kolkata': { tzstring: 'IST-5:30' } },
		{ radio0: { config: { band: '2g' }, iwinfo: { htmodes: [ 'HT20', 'HT40' ] } },
			radio1: { config: { band: '5g' }, iwinfo: { htmodes: [ 'HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'VHT160' ] } } },
		[ { device: 'lan1' }, { device: 'lan2' }, { device: 'lan3' }, { device: 'lan4' } ],
		[], { ports: [ { device: 'lan1', up: true } ] },
		{ radios: [] }, { enabled: false }, { software: true, hardware: true, hardware_driver: true },
		{ enabled: false, interval: 'daily', hours: 6, weekday: 0, time: '03:00' },
		0,
		{ current: '2.4', available: false },
		[ { iso3166: 'IN', country: 'India' }, { iso3166: 'DE', country: 'Germany' } ] ];
}

/* confirm a step with its defaults plus overrides; keep: "Keep the default" */
function confirm(w, id, over, keep) {
	const s = w.steps.find((x) => x.id == id);

	if (!s) throw new Error(`no step ${id}`);
	if (keep) { w.state[id].kept = true; return; }
	w.state[id].kept = false;
	w.state[id].values = Object.assign(s.defaults(), over || {});
}

const sec = (conf, sid) => uci.get(conf, sid);

/* ---- 1. pure helpers ---- */
{
	uci = new Uci(FRESH);
	const w = wizard();

	check(w.strength('') == 0 && w.strength('short') == 0, 'strength: short is 0');
	check(w.strength('password123') == 1 && w.strength('aaaaaaaa') == 1 && w.strength('abcabcabc') == 1, 'strength: obvious ones are weak');
	check(w.strength('abcdefgh12') == 1, 'strength: two kinds under 12 is weak');
	check(w.strength('Tr0ub4dor&3xyz!') == 3, 'strength: mixed 15 characters is good');
	check(w.strength('Correct Horse Battery 9') == 4, 'strength: long and mixed is strong');
}

/* ---- the updates step: how new versions arrive ---- */
{
	uci = new Uci(FRESH);
	const w = wizard();

	w.prepare(loadResults({ done: false, password_set: false, hwnat: true }));
	const step = w.steps.find((s) => s.id == 'updates');

	check(step.defaults().auto == '1', 'updates: told of new versions unless chosen otherwise');
	step.stage({ auto: '2' });
	check(sec('zentra-update', 'main')?.auto == '2', 'updates: install automatically is staged');
	check(step.review({ auto: '2' })[0]?.[1] == 'Install automatically', 'updates: in the review');
	const r = loadResults({ done: false, password_set: false, hwnat: true });
	r[r.length - 2] = null;
	w.prepare(r);
	check(!w.steps.find((s) => s.id == 'updates'), 'updates: no step without the updater');
}

/* ---- 2. a fresh release router, every step confirmed ---- */
{
	uci = new Uci(FRESH);
	tasks.length = 0;
	const w = wizard();

	w.prepare(loadResults({ done: false, password_set: false, hwnat: true }));

	const ids = w.steps.map((s) => s.id);
	check(ids.join(',') == 'password,region,name,internet,wifi,local,perf,speedtest,security,updates,review', `fresh step order (${ids})`);
	check(w.steps[0].id == 'password' && !w.steps[0].required, 'password step first, but it can be skipped');
	check(w.first === true, 'first run');

	const d = (id) => w.steps.find((s) => s.id == id).defaults();
	check(d('wifi').on === true && d('wifi').enc == 'sae-mixed' && d('wifi').chanai === true, 'wifi defaults: on, WPA2/WPA3, Channel AI on');
	check(d('wifi').ssid_radio1 == 'OpenWrt-5G', `5 GHz name suggestion (${d('wifi').ssid_radio1})`);
	check(JSON.stringify(d('perf')) == JSON.stringify({ offload: true, hwnat: true, igmp: true, steering: true }), 'performance defaults on');
	check(d('internet').mode == 'none' && d('internet').port == 'lan4', `internet: nothing configured, lan4 suggested (${d('internet').port})`);
	check(d('local').address == '192.168.1.254' && d('local').start == '192.168.1.100' && d('local').end == '192.168.1.249', 'local network defaults');
	check(d('region').country == 'IN', 'country from the radios');
	check(d('speedtest').stime == '03:00' && d('speedtest').hours == '6', `speed test times are the router's (${d('speedtest').stime})`);

	confirm(w, 'password', {});
	w.pwDone = true;
	confirm(w, 'region', { zonename: 'Asia/Kolkata' });
	confirm(w, 'name', { hostname: 'home-gw' });
	confirm(w, 'internet', { mode: 'port', port: 'lan4', proto: 'dhcp' });
	confirm(w, 'wifi', { ssid: 'Home', key: 'a-long-wifi-pass' });
	confirm(w, 'local');
	confirm(w, 'perf');
	confirm(w, 'speedtest', { st: true, stime: '02:30' });
	confirm(w, 'security', { ssh: 'on', adblock: true });

	check(w.lanChange() == null, 'no LAN change');
	w.stamp = '123';
	w.stageAll();

	check(sec('system', 'sys').hostname == 'home-gw', 'hostname staged');
	check(sec('system', 'sys').zonename == 'Asia/Kolkata' && sec('system', 'sys').timezone == 'IST-5:30', 'time zone staged');
	check(sec('wireless', 'radio0').disabled == null && sec('wireless', 'radio1').disabled == null, 'both radios on');
	for (const r of [ 'default_radio0', 'default_radio1' ]) {
		const s = sec('wireless', r);
		check(s.ssid == 'Home' && s.key == 'a-long-wifi-pass' && s.encryption == 'sae-mixed' && s.disabled == null && s.network == 'lan', `${r} staged`);
	}
	check(sec('network', 'wan')?.proto == 'dhcp' && sec('network', 'wan').device == 'lan4', 'wan on lan4 by DHCP');
	check(sec('network', 'wan6')?.proto == 'dhcpv6', 'IPv6 companion');
	check(JSON.stringify(sec('network', 'br').ports) == JSON.stringify([ 'lan1', 'lan2', 'lan3' ]), 'lan4 left the LAN bridge');
	check(JSON.stringify(sec('firewall', 'zw').network) == JSON.stringify([ 'wan', 'wan6' ]), 'wan zone unchanged (already listed)');
	check(sec('firewall', 'd').flow_offloading == '1' && sec('firewall', 'd').flow_offloading_hw == '1', 'offload unchanged');
	check(sec('network', 'lan').ipaddr == '192.168.1.254' && sec('dhcp', 'lan').start == '100', 'local network unchanged');
	check(sec('adblock-fast', 'config').enabled == '1', 'ad blocking on');
	check(sec('dropbear', 'main').enable == null, 'SSH untouched');
	check(sec('cortex', 'setup').done == '1' && sec('cortex', 'setup').how == 'completed' && sec('cortex', 'setup').stamp == '123', 'done marker staged');

	const kinds = w.tasks.length;
	w.tasks.forEach((t) => t());
	check(kinds == 2, `session-staged calls: Channel AI, speed test (${kinds})`);
	check(tasks.some((t) => t[0] == 'chanai' && t[1].enabled === true), 'Channel AI turned on');
	check(tasks.some((t) => t[0] == 'speedtest' && t[1].enabled && t[1].time == '02:30'), 'speed test scheduled');

	const rev = Object.fromEntries(w.summary().map((r) => [ r.step.id, r ]));
	check(rev.password.lines.length == 1, 'review: password set');
	check(rev.name.lines[0]?.[1] == 'home-gw', 'review: router name');
	check(rev.internet.lines[0]?.[1].startsWith('Automatic (DHCP) · LAN4'), `review: internet (${rev.internet.lines[0]?.[1]})`);
	check(rev.wifi.lines[0]?.[1] == 'Home (2.4 GHz, 5 GHz)', `review: wifi (${rev.wifi.lines[0]?.[1]})`);
	check(rev.local.lines.length == 0 && !rev.local.kept, 'review: local network unchanged');
	check(rev.perf.lines.length == 0, 'review: performance unchanged');
	check(rev.security.lines.length == 1, 'review: ad blocking');
	check(rev.updates.lines.length == 0, 'review: updates left as they are');

	/* the review step itself: each row's chip reads its word, not an
	   array turned into text ("[object SVGSVGElement],Changes") */
	fakeE = (tag, a, k) => (a == null || typeof a != 'object' || Array.isArray(a) || a.nodeType) ?
		{ nodeType: 1, tag, attrs: {}, kids: a } : { nodeType: 1, tag, attrs: a, kids: k };
	try {
		const chips = chipsOf(w.reviewBody()).map(nodeText);
		const want = w.summary().map((r) => r.lines.length ? 'Changes' : r.kept ? 'Default' : 'No changes');

		check(chips.length == want.length && chips.every((t, i) => t == want[i]), `review: the chips read ${want.join('/')} (${chips.join('/')})`);
	}
	catch (e) {
		check(false, `review: the step renders (${e.message})`);
	}
	fakeE = null;
}

/* ---- 3. LAN address change, gateway mode, keep, hardware NAT off ---- */
{
	uci = new Uci(FRESH);
	tasks.length = 0;
	const w = wizard();

	w.prepare(loadResults({ done: false, password_set: true, hwnat: true }));
	check(w.steps[0].id == 'region' && !w.steps.find((s) => s.id == 'password').required, 'password optional and second when set');

	confirm(w, 'local', { address: '10.0.0.1', mask: '24', start: '10.0.0.100', end: '10.0.0.199' });
	confirm(w, 'wifi', null, true);
	confirm(w, 'perf', { hwnat: false });
	check(w.lanChange() == '10.0.0.1', 'LAN change detected');

	w.stageAll();
	check(sec('network', 'lan').ipaddr == '10.0.0.1' && sec('network', 'lan').netmask == '255.255.255.0', 'new LAN address');
	check(sec('dhcp', 'lan').start == '100' && sec('dhcp', 'lan').limit == '100', `DHCP range offsets (${sec('dhcp', 'lan').start}+${sec('dhcp', 'lan').limit})`);
	check(sec('wireless', 'default_radio0').ssid == 'OpenWrt' && sec('wireless', 'radio0').disabled == '1', 'wifi kept as it was');
	check(sec('firewall', 'd').flow_offloading_hw == null && sec('firewall', 'd').flow_offloading == '1', 'hardware flag off, software stays');
	const rev = Object.fromEntries(w.summary().map((r) => [ r.step.id, r ]));
	check(rev.wifi.kept && rev.wifi.lines.length == 0, 'review: wifi kept');
	check(rev.perf.lines.some((l) => l[0] == 'Hardware NAT'), 'review: hardware NAT');

	uci = new Uci(FRESH);
	const g = wizard();
	g.prepare(loadResults({ done: false, password_set: true, hwnat: true }));
	confirm(g, 'internet', { mode: 'gw', gwaddr: '192.168.1.1', gwdns: '', dhcpoff: true });
	confirm(g, 'local', { dhcp: true, start: '192.168.1.50', end: '192.168.1.60' });
	g.stageAll();
	check(sec('network', 'lan').gateway == '192.168.1.1' && JSON.stringify(sec('network', 'lan').dns) == '["192.168.1.1"]', 'gateway mode: LAN gateway and DNS');
	check(sec('dhcp', 'lan').ignore == '1' && sec('dhcp', 'lan').start == '100', 'gateway mode: DHCP off, the local step leaves it');
	check(sec('network', 'wan') == null, 'gateway mode: no wan');

	/* a network above 128.0.0.0 (the default 192.168.1.0/24): the offset
	   from the network number is unsigned (a signed one gave a start above 4 billion) */
	uci = new Uci(FRESH);
	const h = wizard();
	h.prepare(loadResults({ done: false, password_set: true, hwnat: true }));
	confirm(h, 'local', { dhcp: true, start: '192.168.1.50', end: '192.168.1.99' });
	h.stageAll();
	check(sec('dhcp', 'lan').start == '50' && sec('dhcp', 'lan').limit == '50', `DHCP range on 192.168.1.0/24 (${sec('dhcp', 'lan').start}+${sec('dhcp', 'lan').limit})`);
}

/* ---- 3a2. behind a router on another network, and DHCP's default gateway ---- */
{
	const at = (dhcp) => {
		uci = new Uci(FRESH);
		Object.assign(sec('dhcp', 'lan'), dhcp || {});
		const w = wizard();
		w.prepare(loadResults({ done: false, password_set: true, hwnat: true }));
		w.draw = () => {};
		return w;
	};
	const step = (w, id) => w.steps.find((s) => s.id == id);
	const cut = (w) => w.steps.findIndex((s) => s.id == 'perf');
	const gwIn = { mode: 'gw', gwaddr: '192.0.2.1', gwdns: '', dhcpoff: true };

	let w = at();
	check(!step(w, 'local').required && !w.lanOff(), 'local step can be kept');
	confirm(w, 'internet', gwIn);
	check(step(w, 'local').required && w.lanOff(), 'main router elsewhere: the local step is needed');
	confirm(w, 'local', null, true);
	w.go(cut(w));
	check(w.steps[w.idx].id == 'local' && !!w.notice, 'no way past it');
	confirm(w, 'local');
	check(w.val('local').address == '192.0.2.254' && w.val('local').start == '192.0.2.100', `address on the main router's network (${w.val('local').address})`);
	w.go(cut(w));
	check(w.steps[w.idx].id == 'perf' && w.notice == null, 'then on');
	check(w.lanChange() == '192.0.2.254', 'LAN change');
	w.stageAll();
	check(sec('network', 'lan').ipaddr == '192.0.2.254' && sec('network', 'lan').gateway == '192.0.2.1' && sec('dhcp', 'lan').ignore == '1', 'moved, main router as gateway, DHCP off');
	check(sec('dhcp', 'lan').dhcp_option == null, 'DHCP off: no gateway option');

	w = at();
	confirm(w, 'internet', Object.assign({}, gwIn, { gwaddr: '192.0.2.254' }));
	confirm(w, 'local');
	check(w.val('local').address == '192.0.2.253', 'not the main router\'s own address');
	w = at();
	confirm(w, 'internet', Object.assign({}, gwIn, { gwaddr: '192.168.1.254' }));
	confirm(w, 'local');
	check(w.val('local').address == '192.168.1.253' && !w.lanOff(), 'main router with this router\'s address: this one moves');

	/* this router keeps handing out addresses: with the main router as gateway */
	for (const kept of [ true, false ]) {
		w = at({ dhcp_option: [ '42,192.0.2.9' ] });
		confirm(w, 'internet', Object.assign({}, gwIn, { gwaddr: '192.168.1.1', dhcpoff: false }));
		confirm(w, 'local', null, kept);
		const lines = [].concat(...w.summary().map((r) => r.lines)).filter((l) => l[0] == 'Default gateway');
		check(JSON.stringify(lines) == '[["Default gateway","192.168.1.1"]]', `gateway in the review once (local kept: ${kept}, ${JSON.stringify(lines)})`);
		w.stageAll();
		check(JSON.stringify(sec('dhcp', 'lan').dhcp_option) == '["42,192.0.2.9","3,192.168.1.1"]', `clients go to the main router (local kept: ${kept})`);
	}
	w = at();
	confirm(w, 'internet', Object.assign({}, gwIn, { gwaddr: '192.168.1.1', dhcpoff: false }));
	confirm(w, 'local', { gw: '' });
	w.stageAll();
	check(!L.toArray(sec('dhcp', 'lan').dhcp_option).length, 'left empty: this router');

	/* an access point that gets its own Internet: the old main router goes */
	uci = new Uci(FRESH);
	sec('network', 'lan').gateway = '192.168.1.1';
	sec('network', 'lan').dns = [ '192.168.1.1' ];
	sec('dhcp', 'lan').dhcp_option = [ '3,192.168.1.1' ];
	w = wizard();
	w.prepare(loadResults({ done: false, password_set: true, hwnat: true }));
	confirm(w, 'internet');
	confirm(w, 'local');
	check([].concat(...w.summary().map((r) => r.lines)).filter((l) => /gateway/i.test(l[0])).length == 0, 'unchanged: nothing about the gateway in the review');
	confirm(w, 'internet', { mode: 'port', port: 'lan4', proto: 'dhcp' });
	confirm(w, 'local', null, true);
	w.stageAll();
	check(!L.toArray(sec('dhcp', 'lan').dhcp_option).length && !sec('network', 'lan').gateway, 'own Internet: devices use this router again');

	/* another main router: DNS, asked of the old one, follows; other DNS servers stay */
	for (const [ was, now ] of [ [ '192.168.1.1', '192.168.1.2' ], [ '192.0.2.53', '192.0.2.53' ] ]) {
		uci = new Uci(FRESH);
		Object.assign(sec('network', 'lan'), { gateway: '192.168.1.1', dns: [ was ] });
		w = wizard();
		w.prepare(loadResults({ done: false, password_set: true, hwnat: true }));
		confirm(w, 'internet');
		w.stageAll();
		check(JSON.stringify(sec('network', 'lan').dns) == JSON.stringify([ was ]), `DNS ${was} unchanged`);
		confirm(w, 'internet', { gwaddr: '192.168.1.2' });
		w.stageAll();
		check(JSON.stringify(sec('network', 'lan').dns) == JSON.stringify([ now ]), `new main router: DNS ${now}`);
	}

	/* nothing touched on a fresh router: no option appears */
	w = at();
	confirm(w, 'internet', { mode: 'port', port: 'lan4', proto: 'dhcp' });
	confirm(w, 'local');
	w.stageAll();
	check(sec('dhcp', 'lan').dhcp_option == null, 'fresh router: no gateway option');
}

/* ---- 3b. nothing configured stays "none" ---- */
{
	uci = new Uci(FRESH);
	const w = wizard();

	w.prepare(loadResults({ done: false, password_set: true, hwnat: true }));
	check(w.steps.find((s) => s.id == 'internet').defaults().mode == 'none', 'nothing configured: mode none');
}

/* ---- 4. re-run on a set-up router, everything kept ---- */
{
	const SETUP = JSON.parse(JSON.stringify(FRESH));
	SETUP.cortex[0].done = '1';
	uci = new Uci(SETUP);
	tasks.length = 0;
	const w = wizard();

	w.prepare(loadResults({ done: true, password_set: true, hwnat: true }));
	check(w.first === false, 're-run is not a first run');
	check(w.steps.find((s) => s.id == 'wifi').defaults().on === false, 're-run: wifi as configured (off)');
	check(w.steps.find((s) => s.id == 'perf').defaults().hwnat === true, 're-run: hardware NAT as configured');

	const before = JSON.stringify(uci.d);
	w.steps.forEach((s) => s.id != 'review' && confirm(w, s.id, null, true));
	w.stamp = '9';
	w.stageAll();
	const after = JSON.parse(JSON.stringify(uci.d));
	after.cortex[0] = JSON.parse(before).cortex[0];
	check(JSON.stringify(after) == before, 'everything kept: only the marker changes');
	check(w.tasks.length == 0, 'everything kept: no session calls');

	uci = new Uci(SETUP);
	const v = wizard();
	v.prepare(loadResults({ done: true, password_set: true, hwnat: true }));
	confirm(v, 'perf', {});
	v.stageAll();
	check(sec('firewall', 'd').flow_offloading_hw == '1', 'perf confirmed unchanged: nothing staged');

	uci = new Uci(FRESH);
	const r = wizard();
	r.prepare(loadResults({ done: false, password_set: false, hwnat: false }));
	check(r.steps.find((s) => s.id == 'perf').defaults().hwnat === false, 'no packet engine: no hardware NAT');
}

/* ---- 5. country suggestion from the time zone ---- */
{
	check(tzc.of('Asia/Kolkata') == 'IN' && tzc.of('Asia/Calcutta') == 'IN' && tzc.of('US/Eastern') == 'US', 'tz table: zones and old names');
	check(tzc.of('Atlantic/Jan_Mayen') == 'SJ' && tzc.of('Pacific/Yap') == 'FM' && tzc.of('Europe/Vaduz') == 'LI', 'tz table: merged zones keep their country');
	check(tzc.of('UTC') == null && tzc.of('Etc/UTC') == null && tzc.of('Nowhere/Else') == null, 'tz table: no country for UTC and unknown names');

	const noCountry = JSON.parse(JSON.stringify(FRESH));
	noCountry.wireless.forEach((x) => delete x.country);
	const region = (zone, fix, countries) => {
		uci = new Uci(fix);
		const w = wizard();
		w.browserZone = () => zone;
		const r = loadResults({ done: false, password_set: true, hwnat: true });
		if (countries) r[r.length - 1] = countries;
		w.prepare(r);
		return w.steps.find((x) => x.id == 'region').defaults();
	};

	check(region('Asia/Calcutta', noCountry).country == 'IN', 'country suggested from the browser time zone (old name)');
	check(region('Europe/Berlin', noCountry).country == 'DE', 'country follows the browser time zone');
	check(region('Europe/Berlin', FRESH).country == 'IN', 'a country already set wins over the time zone');
	check(region('UTC', noCountry).country == '', 'no suggestion from UTC');
	check(region('America/New_York', noCountry).country == '', 'no suggestion outside the radio country list');
	check(region('America/New_York', noCountry, []).country == 'US', 'suggestion kept when the country list is unavailable');
}

/* ---- 6. WAN staging (cortex/wan.js): untouched saves stage nothing ---- */
{
	const base = (net, zone) => {
		const d = JSON.parse(JSON.stringify(FRESH));
		d.network[2].ports = [ 'lan1', 'lan2', 'lan3' ];
		d.network.push(...net);
		d.firewall[2].network = zone;
		return d;
	};
	const FIX = {
		pppoe: base([ { '.name': 'wan', '.type': 'interface', proto: 'pppoe', device: 'lan4', username: 'u', password: 'p', service: 'isp',
			ac: 'AC1', keepalive: '5,1', ipv6: 'auto', reqprefix: '56', unknown_opt: 'x' },
			/* a PPPoE connection keeps its cloned MAC address on the port */
			{ '.name': 'd4', '.type': 'device', name: 'lan4', macaddr: '02:11:22:33:44:55' } ], [ 'wan' ]),
		dhcp: base([ { '.name': 'wan', '.type': 'interface', proto: 'dhcp', device: 'lan4', sendopts: [ '77:abc' ], vendorid: 'MSFT 5.0' },
			{ '.name': 'wan6', '.type': 'interface', proto: 'dhcpv6', device: 'lan4' } ], [ 'wan', 'wan6' ]),
		static: base([ { '.name': 'wan', '.type': 'interface', proto: 'static', device: 'lan4', ipaddr: '203.0.113.2/24', gateway: '203.0.113.1', dns: [ '1.1.1.1' ] },
			{ '.name': 'wan6', '.type': 'interface', proto: 'static', device: 'lan4', ip6addr: '2001:db8::2/64', ip6gw: '2001:db8::1', ip6prefix: '2001:db8:1::/48' } ], [ 'wan', 'wan6' ]),
		vlan: base([ { '.name': 'wan', '.type': 'interface', proto: 'pppoe', device: 'lan4.100', username: 'u', password: 'p', mtu: '1500' },
			{ '.name': 'd4', '.type': 'device', name: 'lan4', mtu: '1508' }, { '.name': 'd4v', '.type': 'device', name: 'lan4.100', mtu: '1508' } ], [ 'wan' ])
	};
	const run = (fix, fn) => {
		uci = new Uci(FIX[fix]);
		const log = [];
		for (const m of [ 'set', 'unset', 'add', 'remove' ]) {
			const f = uci[m].bind(uci);
			uci[m] = (...a) => { log.push([ m, ...a ].filter((x) => x !== undefined).map((x) => typeof x == 'object' && x ? JSON.stringify(x) : String(x)).join(' ')); return f(...a); };
		}
		fn();
		return log;
	};
	/* the editor's values: read() plus the changed fields */
	const edit = (fix, over) => run(fix, () => wan.save('wan', Object.assign(wan.read(uci.get('network', 'wan')), over), [ 'lan1', 'lan2', 'lan3', 'lan4' ]));
	const expect = (fix, over, want, what) => {
		const got = edit(fix, over);
		if (GLib.getenv('WAN_VERBOSE')) print(`${fix} ${JSON.stringify(over)} -> ${JSON.stringify(got)}`);
		check(JSON.stringify(got) == JSON.stringify(want), `wan ${fix}: ${what} (${JSON.stringify(got)})`);
	};
	const zone = (l) => `set firewall zw network ${JSON.stringify(l)}`;

	for (const fix of Object.keys(FIX))
		expect(fix, {}, [], 'untouched save stages nothing');

	expect('pppoe', { service: 'isp2' }, [ 'set network wan service isp2' ], 'service name');
	expect('pppoe', { lcpfail: '3' }, [ 'set network wan keepalive 3 1' ], 'LCP failures');
	expect('pppoe', { lcpadaptive: false }, [ 'set network wan keepalive_adaptive 0' ], 'adaptive LCP off');
	expect('pppoe', { ac: '' }, [ 'unset network wan ac' ], 'access concentrator cleared');
	expect('pppoe', { macaddr: '' }, [ 'unset network d4 macaddr' ], 'MAC clone off');
	expect('pppoe', { pdsize: '60' }, [ 'set network wan reqprefix 60' ], 'prefix size');
	expect('pppoe', { pdauto: true, pdsize: '' }, [ 'set network wan reqprefix auto' ], 'prefix size auto');
	expect('pppoe', { v6mode: 'slaac' }, [ 'set network wan reqprefix no' ], 'IPv6 SLAAC');
	expect('pppoe', { v6mode: 'off' }, [ 'set network wan ipv6 0', 'unset network wan reqprefix' ], 'IPv6 off');
	expect('pppoe', { mtu1500: true, mtu: '1500' }, [ 'set network wan mtu 1500', 'set network d4 mtu 1508' ], '1500 MTU');
	expect('pppoe', { extraips: [ '203.0.113.7/32' ] }, [ 'add network interface wan_ip', zone([ 'wan', 'wan_ip' ]), 'set network wan_ip proto static',
		'set network wan_ip device @wan', 'set network wan_ip ipaddr ["203.0.113.7/32"]' ], 'additional address');
	expect('pppoe', { dns6auto: false, dns6a: '2606:4700:4700::1111' }, [ 'set network wan peerdns 0', 'set network wan dns ["2606:4700:4700::1111"]' ], 'manual IPv6 DNS');
	expect('pppoe', { dns4auto: false, dns1: '1.1.1.1', dns2: '8.8.8.8' }, [ 'set network wan peerdns 0', 'set network wan dns ["1.1.1.1","8.8.8.8"]' ], 'manual IPv4 DNS');
	expect('pppoe', { v6mode: 'static', ip6addr: '2001:db8::2/64', ip6gw: '2001:db8::1' }, [ 'set network wan ipv6 1', 'unset network wan reqprefix',
		'add network interface wan6', zone([ 'wan', 'wan6' ]), 'set network wan6 proto static', 'set network wan6 device @wan',
		'set network wan6 ip6addr 2001:db8::2/64', 'set network wan6 ip6gw 2001:db8::1' ], 'static IPv6 companion');
	expect('pppoe', { proto: 'dhcp' }, [ 'set network wan proto dhcp', 'unset network wan username', 'unset network wan password', 'unset network wan ipv6',
		'unset network wan reqprefix', 'unset network wan service', 'unset network wan ac', 'unset network wan keepalive',
		'add network interface wan6', zone([ 'wan', 'wan6' ]), 'set network wan6 proto dhcpv6', 'set network wan6 device lan4', 'set network wan6 reqprefix 56' ], 'PPPoE to DHCP keeps the prefix size');

	expect('dhcp', { sendopts: [ '77:abc', '124:x' ] }, [ 'set network wan sendopts ["77:abc","124:x"]' ], 'DHCP client option added');
	expect('dhcp', { vendorid: '' }, [ 'unset network wan vendorid' ], 'vendor class cleared');
	expect('dhcp', { hostname: 'gw' }, [ 'set network wan hostname gw' ], 'hostname');
	expect('dhcp', { clientid: '01aabbccddeeff' }, [ 'set network wan clientid 01aabbccddeeff' ], 'client ID');
	expect('dhcp', { v6mode: 'slaac' }, [ 'set network wan6 reqaddress none', 'set network wan6 reqprefix no' ], 'IPv6 SLAAC companion');
	expect('dhcp', { v6mode: 'off' }, [ 'remove network wan6', zone([ 'wan' ]) ], 'IPv6 off drops the companion');
	expect('dhcp', { pdauto: false, pdsize: '56' }, [ 'set network wan6 reqprefix 56' ], 'prefix size on the companion');
	expect('dhcp', { v6opts: [ '16:abc' ] }, [ 'set network wan6 sendopts ["16:abc"]' ], 'DHCPv6 client option');
	expect('dhcp', { dns6auto: false, dns6a: '2001:4860:4860::8888' }, [ 'set network wan6 peerdns 0', 'set network wan6 dns ["2001:4860:4860::8888"]' ], 'IPv6 DNS on the companion');
	expect('dhcp', { tagged: true, vlan: '7' }, [ 'set network wan device lan4.7', 'set network wan6 device lan4.7' ], 'VLAN moves the companion too');

	expect('static', { gateway: '203.0.113.254' }, [ 'set network wan gateway 203.0.113.254' ], 'gateway only');
	expect('static', { dns2: '9.9.9.9' }, [ 'set network wan dns ["1.1.1.1","9.9.9.9"]' ], 'secondary DNS');
	expect('static', { ip6gw: '2001:db8::fe' }, [ 'set network wan6 ip6gw 2001:db8::fe' ], 'IPv6 gateway');
	expect('static', { v6mode: 'dhcpv6' }, [ 'set network wan6 proto dhcpv6', 'unset network wan6 ip6addr', 'unset network wan6 ip6gw', 'unset network wan6 ip6prefix' ], 'static IPv6 to DHCPv6');

	expect('vlan', { mtu1500: false, mtu: '' }, [ 'unset network wan mtu', 'remove network d4', 'remove network d4v' ], '1500 MTU off releases both devices');
	expect('vlan', { mtu: '1492', mtu1500: false }, [ 'set network wan mtu 1492', 'remove network d4', 'remove network d4v' ], 'custom MTU replaces 1500');
	expect('vlan', { vlan: '200' }, [ 'set network wan device lan4.200', 'remove network d4v', 'add network device', 'set network new1 name lan4.200', 'set network new1 mtu 1508' ], 'VLAN change moves the 1508 device');
	const rm = run('vlan', () => wan.remove('wan', [ 'lan1', 'lan2', 'lan3', 'lan4' ]));
	check(JSON.stringify(rm) == JSON.stringify([ 'remove network d4', 'remove network d4v', 'remove network wan', 'unset firewall zw network',
		'set network br ports ["lan1","lan2","lan3","lan4"]' ]), `remove releases the 1508 devices and the port (${JSON.stringify(rm)})`);
	check(run('pppoe', () => { wan.save('wan', Object.assign(wan.read(uci.get('network', 'wan')), { extraips: [ '203.0.113.7/32' ] }), []); wan.remove('wan', []); })
		.indexOf('remove network wan_ip') >= 0, 'remove drops the address alias');
	let listed;
	run('static', () => { wan.save('wan', Object.assign(wan.read(uci.get('network', 'wan')), { extraips: [ '203.0.113.7/32' ] }), []); listed = wan.wans().map((x) => x['.name']).join(); });
	check(listed == 'wan', `alias and companion are not listed as connections (${listed})`);

	/* the wizard's call (dnsmode/dns, v6 boolean, no new keys) on existing connections */
	const wiz = (fix, over) => run(fix, () => {
		const s = uci.get('network', 'wan');
		const [ port, vid ] = s.device.split('.');
		wan.save('wan', Object.assign({ port, tagged: !!vid, vlan: vid || '', proto: s.proto, address: wan.read(s).address, netmask: wan.read(s).netmask, gateway: s.gateway || '',
			user: s.username || '', pass: s.password || '', dnsmode: L.toArray(s.dns).length || s.peerdns == '0' ? 'manual' : 'auto', dns: L.toArray(s.dns).join(' '),
			v6: s.proto == 'pppoe' ? s.ipv6 == 'auto' || s.ipv6 == '1' : uci.get('network', 'wan6')?.proto == 'dhcpv6', mtu: s.mtu || '', name: 'wan' }, over), [ 'lan1', 'lan2', 'lan3', 'lan4' ]);
	});
	/* as before: the wizard reads an unset PPPoE "ipv6" as off */
	check(JSON.stringify(wiz('vlan')) == JSON.stringify([ 'set network wan ipv6 0' ]), 'wizard: unset PPPoE ipv6 is written as 0, as before');
	for (const fix of [ 'pppoe', 'dhcp', 'static' ])
		check(wiz(fix).length == 0, `wizard re-save of ${fix} stages nothing (${JSON.stringify(wiz(fix))})`);
	check(JSON.stringify(wiz('pppoe', { v6: false })) == JSON.stringify([ 'set network wan ipv6 0', 'unset network wan reqprefix' ]), 'wizard: PPPoE IPv6 off');
	check(JSON.stringify(wiz('dhcp', { user: 'n', pass: 'x', proto: 'pppoe' })).indexOf('set network wan ipv6 auto') > 0, 'wizard: new PPPoE writes ipv6 auto');
}

print(`setup wizard smoke test: ${passed} passed, ${failed} failed`);
System.exit(failed ? 1 : 0);
