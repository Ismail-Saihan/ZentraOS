#!/usr/bin/env node
/*
 * Host tests of the Policy Engine pages: what the editors write, the
 * lockout check, port-forward clashes and routes. With FW4 set (run.sh:
 * the image's own firewall compiler), every section the editors write is
 * also compiled, and one the compiler skips is a failure.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { world, BASE, RES } = require('./lib.js');

let pass = 0, fail = 0;
const tests = [];
const t = (name, fn) => tests.push([ name, fn ]);
const js = (x) => JSON.stringify(x);
const eq = (a, b, what) => { if (js(a) !== js(b)) throw new Error(`${what || ''}: ${js(a)} != ${js(b)}`); };
const has = (o, want, what) => Object.keys(want).forEach((k) => eq(o[k], want[k] === undefined ? undefined : want[k], `${what || ''} ${k}`));
const none = () => {};

/* compile the firewall config with fw4: { warnings, text } */
function compile(conf) {
	if (!process.env.FW4) return null;

	const f = path.join(process.env.TMPDIR || '/tmp', `zsec-${process.pid}.json`);

	fs.writeFileSync(f, js(Object.assign({}, conf, { helpers: [] })));

	const r = spawnSync(process.env.UCODE, process.env.FW4.split(' '), { env: Object.assign({}, process.env, { MOCK_UCI: f }), encoding: 'utf8' });

	fs.unlinkSync(f);

	return { warnings: r.stderr, text: r.stdout, code: r.status };
}

function compiled(w, ...want) {
	const c = compile({ firewall: w.of('firewall') });

	if (!c) return;
	if (c.code || !/chain input/.test(c.text)) throw new Error(`compiler failed: ${c.warnings.slice(0, 600)}`);
	if (/skip|ignor|invalid|unknown|must|unsupported|references/i.test(c.warnings)) throw new Error(`compiler: ${c.warnings.trim()}`);

	want.forEach((x) => { if (!(x instanceof RegExp ? x.test(c.text) : c.text.includes(x))) throw new Error(`not in the ruleset: ${x}\n${c.text.split('\n').filter((l) => /!fw4: (T|Allow-P)/.test(l)).join('\n')}`); });
}

const ENV = { devices: [ { ip: '192.0.2.20', name: 'nas' } ], open: [ { proto: 'tcp', port: 80, name: 'Web interface' }, { proto: 'udp', port: 51820, name: 'VPN' } ] };

/* ---- rules ---- */

t('a new rule with every condition', async () => {
	const w = world(BASE());

	w.fw.editRule(w.model, null, { src: 'lan', dest: 'wan' }, none);
	eq(await w.fill({ name: 'T1', src_kind: 'both', src_ip: '192.0.2.20 192.0.2.32/28', src_mac: '02:00:00:00:00:01', proto: 'tcp', src_port: '1024-65535', dest_kind: 'ip', dest_ip: '198.51.100.0/24',
		dest_port: '443 8000:8080', target: 'REJECT', sched: 'on', weekdays: [ 'Mon', 'Tue' ], start_time: '08:00', stop_time: '17:00', start_date: '2030-01-01', stop_date: '2030-02-01', utc_time: true,
		limit_n: '10', limit_unit: 'minute', limit_burst: '20', mark: '0x1/0xff', log: true, log_limit: '5', dscp: 'EF', device: 'br-lan' }), null, 'saved');

	const r = w.of('firewall', 'rule')[1];

	has(r, { src: 'lan', dest: 'wan', src_ip: [ '192.0.2.20', '192.0.2.32/28' ], dest_port: [ '443', '8000:8080' ], weekdays: 'Mon Tue', limit: '10/minute', limit_burst: '20', mark: '0x1/0xff', log: '1', log_limit: '5/minute', utc_time: '1' }, 'rule');
	compiled(w, 'limit rate 10/minute', 'burst 20 packets', 'meta day', '!fw4: T1', 'ether saddr');
});

t('an untouched rule stays byte for byte', async () => {
	const c = BASE();

	c.firewall.push({ '.name': 'odd', '.type': 'rule', name: 'Odd', src: 'lan', dest: 'wan', proto: [ 'tcp', 'udp' ], limit: '10/min', weekdays: '!sat sun', target: 'MARK', set_xmark: '0x2/0xff', enabled: '1', direction: 'out', device: 'eth1',
		icmp_type: undefined, log: 'prefix', ipset: '!grp src', helper: 'ftp', family: 'ipv4' }, { '.name': 'grp', '.type': 'ipset', name: 'grp', match: [ 'src_ip' ], entry: [ '192.0.2.9' ] });

	const w = world(c), before = js(w.uci.get('firewall', 'odd'));

	w.fw.editRule(w.model, w.uci.get('firewall', 'odd'), null, none);
	eq(await w.fill({}), null);
	eq(js(w.uci.get('firewall', 'odd')), before);
});

t('ICMP, mark, priority and no-tracking rules compile', async () => {
	const w = world(BASE());
	const add = async (v) => { w.fw.editRule(w.model, null, { src: 'lan', dest: 'wan' }, none); eq(await w.fill(v), null, v.name); };

	await add({ name: 'T-icmp', proto: 'icmp', icmp: [ 'echo-request', 'packet-too-big' ], icmp_more: '3/4', target: 'DROP' });
	await add({ name: 'T-mark', target: 'MARK', set_mark: '0x1/0xff' });
	await add({ name: 'T-dscp', target: 'DSCP', set_dscp: 'AF41' });
	await add({ name: 'T-notrack', target: 'NOTRACK' });
	await add({ name: 'T-esp', proto: 'custom', proto_custom: 'esp gre', target: 'ACCEPT' });
	await add({ name: 'T-any', src: '*', dest: '*', target: 'ACCEPT' });
	compiled(w, 'T-icmp', /mark and 0xffffff00 xor 0x1|mark or 0x1|T-mark/, 'dscp set', 'notrack', 'T-esp', 'T-any');
});

t('marks of Multi-WAN are refused', async () => {
	const w = world(BASE());

	for (const [ mark, ok ] of [ [ '0x1', false ], [ '0x10000/0x10000', false ], [ '0x1/0xff', true ], [ '!0x1/0xff', false ], [ 'x', false ] ]) {
		w.fw.editRule(w.model, null, { src: 'lan', dest: 'wan' }, none);
		eq(await w.fill({ name: 'm', target: 'MARK', set_mark: mark }) == null, ok, mark);
	}

	const uc = fs.readFileSync(path.join(__dirname, '../../../cortex-multiwan/files/lib/cortex/multiwan.uc'), 'utf8');

	eq(w.fw.MWAN_MARK, 0xff << +/MARK_SHIFT = (\d+)/.exec(uc)[1], 'the same bits as multiwan.uc');
});

t('objects in rules: use, except, follow a rename, refuse removal', async () => {
	const w = world(BASE());
	const objs = w.page('objects');

	objs.m = w.model; objs.leases = []; objs.root = { kids: [], appendChild: none }; objs.list = none;

	for (const v of [ { name: 'o_mac', kind: 'mac', more_mac: '02:00:00:00:00:01' }, { name: 'o_net6', kind: 'net', family: 'ipv6', more_net: '2001:db8::/32', comment: 'six' }, { name: 'o_port', kind: 'port', more_port: '80 443' },
		{ name: 'o_ip', kind: 'ip', more_ip: '192.0.2.7 192.0.2.8', timeout: '60', maxelem: '10' }, { name: 'o_net', kind: 'net', more_net: '198.51.100.0/24' } ]) {
		objs.edit(null);
		eq(await w.fill(v), null, v.name);
	}

	objs.edit(null);
	eq(Object.keys(await w.fill({ name: 'bad', kind: 'ip', more_ip: '2001:db8::1' })), [ 'more_ip' ], 'IPv6 in an IPv4 object');

	const rule = async (v) => { w.fw.editRule(w.model, null, { src: 'lan', dest: 'wan' }, none); return w.fill(Object.assign({ name: 'T' }, v)); };

	eq(await rule({ src_kind: 'object', src_obj: 'o_mac', src_not: true }), null);
	eq(await rule({ dest_kind: 'object', dest_obj: 'o_net6' }), null);
	eq(await rule({ dest_kind: 'object', dest_obj: 'o_port', proto: 'tcp' }), null);
	eq(await rule({ dest_kind: 'object', dest_obj: 'o_ip' }), null);
	eq(Object.keys(await rule({ dest_kind: 'object', dest_obj: 'o_port', proto: 'all' })), [ 'proto' ], 'ports need TCP or UDP');
	eq(Object.keys(await rule({ dest_kind: 'object', dest_obj: 'o_mac' })), [ 'dest_obj' ], 'a MAC is no destination');
	compiled(w, 'ether saddr != @o_mac', 'ip6 daddr @o_net6', 'tcp dport @o_port', 'ip daddr @o_ip', 'comment "six"', 'timeout 60s');

	const s = w.of('firewall', 'ipset')[0];

	objs.edit(s);
	eq(await w.fill({ name: 'phones' }), null);
	eq(w.of('firewall', 'rule')[1].ipset, '!phones src', 'rule follows');
	objs.edit(s);
	eq(Object.keys(await w.fill({ enabled: false })), [ 'enabled' ], 'in use: not disabled');
	eq(await Promise.resolve().then(() => w.open.remove()).then(() => 'gone', () => 'refused'), 'refused');
});

/* ---- zones ---- */

t('zones: every option, permissions, rename, remove', async () => {
	const c = BASE();

	c.network.push({ '.name': 'iot', '.type': 'interface', proto: 'static', ipaddr: '198.51.100.1', netmask: '255.255.255.0' });

	const w = world(c);

	w.fw.editZone(w.model, null, none);
	eq(await w.fill({ name: 'iot', network: [ 'iot' ], to: [ 'wan' ], from: [ 'lan' ], input: 'REJECT', forward: 'DROP', masq: true, masq_src: '192.0.2.0/24', masq_dest: '!198.51.100.0/24', masq6: true,
		masq_allow_invalid: true, mtu_fix: true, family: 'ipv4', device: 'tun0', subnet: '198.51.100.0/24', log: true, log_limit: '10' }), null);

	const z = w.model.zone('iot');

	has(z, { input: 'REJECT', forward: 'DROP', masq: '1', masq6: '1', mtu_fix: '1', device: [ 'tun0' ], log: '1', log_limit: '10/minute' });
	eq(w.of('firewall', 'forwarding').map((f) => `${f.src}>${f.dest}`), [ 'lan>wan', 'lan>iot', 'iot>wan' ]);
	compiled(w, 'iot.log_limit', /srcnat_iot/);

	w.fw.editZone(w.model, z, none);
	eq(await w.fill({ name: 'things', to: [] }), null);
	eq(w.of('firewall', 'forwarding').map((f) => `${f.src}>${f.dest}`), [ 'lan>wan', 'lan>things' ], 'renamed');
	w.fw.editZone(w.model, z, none);
	await w.open.remove();
	eq(w.of('firewall', 'forwarding').length, 1, 'permissions removed with the zone');
});

t('an untouched zone and the global settings stay as they are', async () => {
	const w = world(BASE()), before = js(w.conf());

	w.fw.editZone(w.model, w.model.zone('wan'), none);
	eq(await w.fill({}), null);
	w.fw.defaultsForm(w.model, none);
	eq(await w.fill({}), null);
	eq(js(w.conf()), before);
	w.fw.defaultsForm(w.model, none);
	eq(await w.fill({ syn: false, invalid: true }), null);
	has(w.of('firewall', 'defaults')[0], { syn_flood: '0', drop_invalid: '1', input: 'REJECT' });
	compiled(w, 'invalid : drop');
});

t('a zone without its own policy shows the global one', () => {
	const c = BASE();

	delete c.firewall[2].input;

	const w = world(c);

	eq(w.model.base('wan', w.fw.GW), 'REJECT');
});

/* ---- lockout ---- */

const reach = (extra, change, loc) => {
	const c = BASE();

	c.firewall.push(...extra.map((s, i) => Object.assign({ '.name': `x${i}` }, s)));
	change?.(c);

	return world(c, { location: loc }).model.reach();
};
const R = (o) => Object.assign({ '.type': 'rule', src: 'lan', target: 'DROP', proto: 'all' }, o);

t('lockout: what the firewall does to this browser', () => {
	eq(reach([]), 'ok');
	eq(reach([ R({}) ]), 'lost', 'all to the router');
	eq(reach([ R({ enabled: '0' }) ]), 'ok', 'off');
	eq(reach([ R({ dest: 'wan' }) ]), 'ok', 'not to the router');
	eq(reach([ R({ src: '*' }) ]), 'lost', 'any zone');
	eq(reach([ R({ src: 'wan' }) ]), 'ok', 'other zone');
	eq(reach([ R({ proto: 'udp' }) ]), 'ok', 'UDP');
	eq(reach([ R({ proto: undefined, dest_port: [ '22', '53' ] }) ]), 'ok', 'other ports');
	eq(reach([ R({ proto: undefined, dest_port: [ '1-1000' ] }) ]), 'lost', 'range');
	eq(reach([ R({ proto: 'tcp', dest_port: [ '8080' ] }) ], null, { port: '8080' }), 'lost', 'own port');
	eq(reach([ R({ family: 'ipv6' }) ]), 'ok', 'IPv6');
	eq(reach([ R({ src_ip: [ '192.0.0.0/16' ] }) ]), 'lost', 'whole LAN');
	eq(reach([ R({ src_ip: [ '192.0.2.40' ] }) ]), 'maybe', 'one device');
	eq(reach([ R({ src_ip: [ '198.51.100.0/24' ] }) ]), 'ok', 'elsewhere');
	eq(reach([ R({ src_ip: [ '!192.0.2.0/24' ] }) ]), 'ok', 'all but the LAN');
	eq(reach([ R({ src_mac: [ '02:00:00:00:00:01' ] }) ]), 'maybe', 'one MAC');
	eq(reach([ R({ start_time: '08:00' }) ]), 'maybe', 'by time');
	eq(reach([ R({ target: 'ACCEPT', dest_port: [ '80' ], proto: 'tcp' }), R({}) ]), 'ok', 'allowed first');
	eq(reach([ R({}), R({ target: 'ACCEPT' }) ]), 'lost', 'allowed too late');
	eq(reach([ R({ ipset: 'nope src' }) ]), 'ok', 'a rule with a missing object is skipped');
	eq(reach([], (c) => { c.firewall[1].input = 'DROP'; }), 'lost', 'zone policy');
	eq(reach([], (c) => { c.firewall[1].network = []; }), 'lost', 'network in no zone');
	eq(reach([ { '.type': 'redirect', src: 'lan', src_dport: '80', dest_ip: '192.0.2.20', target: 'DNAT' } ]), 'lost', 'port 80 of the LAN forwarded away');
	eq(reach([ { '.type': 'redirect', src: 'wan', src_dport: '80', dest_ip: '192.0.2.20', target: 'DNAT' } ]), 'ok', 'from the Internet only');
	eq(reach([ { '.type': 'redirect', src: 'lan', src_dport: '53', target: 'DNAT' } ]), 'ok', 'DNS redirect');
});

t('lockout: asked before staging, dropped when declined', async () => {
	for (const sure of [ false, true ]) {
		const w = world(BASE(), { sure }), before = js(w.conf());

		w.fw.editRule(w.model, null, { src: 'lan', dest: w.fw.GW }, none);
		eq(await w.fill({ name: 'oops', target: 'DROP' }), sure ? null : 'Not saved.');
		eq(w.asked, [ 'You may lose access' ]);
		eq(js(w.conf()) == before, !sure, 'config');
	}

	const w = world(BASE(), { sure: false });

	await w.fw.commit(w.model, () => w.set.put('firewall', 'zlan', 'input', 'DROP')).then(() => { throw new Error('went ahead'); }, (e) => eq(e.message, 'Not saved.'));
	eq(w.asked, [ 'You may lose access' ], 'nothing applied');
});

/* ---- port forwards and NAT ---- */

t('port forwards: written for the compiler', async () => {
	const w = world(BASE());
	const add = async (v) => { w.nat.editForward(w.model, null, ENV, none); eq(await w.fill(v), null, v.name); };

	await add({ name: 'T-web', src_dport: '8080', dest_port: '80', src_kind: 'ip', src_ip: '198.51.100.0/24', log: true });
	has(w.of('firewall', 'redirect')[0], { src: 'wan', dest: 'lan', target: 'DNAT', src_dport: '8080', dest_ip: '192.0.2.20', dest_port: '80', src_ip: '198.51.100.0/24', family: 'ipv4' });
	await add({ name: 'T-range', proto: 'udp', src_dport: '5000-5010', reflection_src: 'external', src_dip: '203.0.113.9' });
	await add({ name: 'T-six', dev: '-', ip: '2001:db8::20', src_dport: '8443' });
	await add({ name: 'T-host', proto: 'all', src_kind: 'mac', src_mac: '02:00:00:00:00:01', reflection: false });
	await add({ name: 'T-gre', proto: 'custom', proto_custom: 'gre', limit_n: '5', sched: 'on', weekdays: [ 'Sat' ] });
	compiled(w, 'counter log prefix "T-web: " dnat 192.0.2.20:80', 'T-range', 'dnat [2001:db8::20]:8443', 'T-host', 'T-gre', 'T-web (reflection)');
});

t('port forwards: refused values', async () => {
	const w = world(BASE());
	const bad = async (v) => { w.nat.editForward(w.model, null, ENV, none); const r = await w.fill(Object.assign({ name: 'x', src_dport: '80' }, v)); return typeof r == 'string' ? r : Object.keys(r || {}); };

	eq(await bad({ src_kind: 'ip', src_ip: '198.51.100.1 198.51.100.2' }), [ 'src_ip' ], 'a list makes fw4 skip the forward');
	eq(await bad({ src_dport: '80-90', dest_port: '180-190' }), [ 'dest_port' ], 'moved range');
	eq(await bad({ src_dport: '80 90' }), [ 'src_dport' ]);
	eq(await bad({ dev: '-', ip: '192.0.2.300' }), [ 'ip' ]);
	eq(typeof await bad({ dev: '-', ip: '2001:db8::1', src_kind: 'ip', src_ip: '198.51.100.1' }), 'string', 'mixed IP versions');
	eq(w.of('firewall', 'redirect').length, 0, 'nothing staged');
});

t('an old forward with a list as source is repaired on save', async () => {
	const c = BASE();

	c.firewall.push({ '.name': 'old', '.type': 'redirect', name: 'T-old', src: 'wan', src_dport: '22', dest: 'lan', dest_ip: '192.0.2.20', src_ip: [ '198.51.100.1' ], target: 'DNAT' });

	const w = world(c);

	w.nat.editForward(w.model, w.uci.get('firewall', 'old'), ENV, none);
	eq(await w.fill({}), null);
	eq(w.uci.get('firewall', 'old', 'src_ip'), '198.51.100.1');
	compiled(w, 'T-old');
});

t('port forward clashes', () => {
	const c = BASE();
	const F = (o) => Object.assign({ '.type': 'redirect', src: 'wan', dest_ip: '192.0.2.20', target: 'DNAT' }, o);

	c.firewall.push(F({ '.name': 'a', name: 'A', src_dport: '8000-8100' }), F({ '.name': 'b', name: 'B', src_dport: '8080', proto: 'tcp' }), F({ '.name': 'c', name: 'C', src_dport: '8080', enabled: '0' }),
		F({ '.name': 'd', name: 'D', src_dport: '51820', proto: 'udp' }), { '.name': 'wg', '.type': 'rule', src: 'wan', proto: 'udp', dest_port: '51820', target: 'ACCEPT' });

	const w = world(c), m = w.model, get = (sid) => m.clashes(w.uci.get('firewall', sid), sid, ENV.open);

	eq(get('a'), [ { kind: 'forward', name: 'B', first: false } ]);
	eq(get('b'), [ { kind: 'forward', name: 'A', first: true } ]);
	eq(get('d'), [ { kind: 'router', name: 'VPN', port: 51820 } ], 'the VPN port is open to the Internet');
	eq(m.clashes(F({ src_dport: '80' }), null, ENV.open), [], 'the web page is not reachable from the Internet');
	eq(m.clashes(F({ src: 'lan', src_dport: '80' }), null, ENV.open).length, 1, 'but it is from the LAN');
	eq(m.clashes(F({ src_dport: '8080', proto: 'udp', src_ip: '198.51.100.1' }), null, []).map((x) => x.name), [ 'A' ]);
	eq(m.policies().filter((p) => p.kind == 'redirect')[0].fam, 'ipv4', 'IPv4 unless said otherwise');
	eq(m.clashes(F({ src_dport: '8080', family: 'ipv6', dest_ip: '2001:db8::1' }), null, []), [], 'IPv6 apart');
});

t('NAT rules compile', async () => {
	const w = world(BASE());
	const add = async (v) => { w.nat.editNat(w.model, null, none); eq(await w.fill(v), null, v.name); };

	await add({ name: 'T-snat', src_ip: '192.0.2.0/24', target: 'SNAT', snat_ip: '203.0.113.10', proto: 'tcp', dest_port: '25', snat_port: '2500' });
	await add({ name: 'T-masq', src: 'lan', dest_ip: '198.51.100.0/24', log: true });
	await add({ name: 'T-keep', target: 'ACCEPT', dest_ip: '198.51.100.7', device: 'eth1' });
	compiled(w, /snat .*203.0.113.10:2500/, 'T-masq', 'T-keep');
	w.nat.editNat(w.model, null, none);
	eq(Object.keys(await w.fill({ name: 'x', target: 'SNAT' })), [ 'snat_ip' ]);
	w.nat.editNat(w.model, null, none);
	eq(Object.keys(await w.fill({ name: 'x', dest_ip: '2001:db8::1' })), [ 'family' ]);

	const s = w.of('firewall', 'nat')[0], before = js(s);

	w.nat.editNat(w.model, s, none);
	await w.fill({});
	eq(js(s), before, 'untouched');
});

t('reorder moves one type only', async () => {
	const c = BASE();

	c.firewall.push({ '.name': 'r2', '.type': 'rule', name: 'b', src: 'lan', dest: 'wan', target: 'DROP' }, { '.name': 'p1', '.type': 'redirect' }, { '.name': 'p2', '.type': 'redirect' }, { '.name': 'r3', '.type': 'rule', name: 'c', src: 'lan', dest: 'wan' });

	const w = world(c);

	await w.fw.reorder(w.model, [ 'r3', 'ping', 'r2' ]);
	await w.fw.reorder(w.model, [ 'p2', 'p1' ], 'redirect');
	eq(w.of('firewall').slice(4).map((s) => s['.name']), [ 'r3', 'ping', 'p2', 'p1', 'r2' ]);
	eq(w.asked, [ 'held', 'held' ], 'saved, not applied');
});

t('switches: saved one after the other, never applied', async () => {
	const w = world(BASE());

	await Promise.all([ w.fw.commit(w.model, () => w.set.put('firewall', 'ping', 'enabled', '0')), w.fw.commit(w.model, () => w.set.put('firewall', 'f1', 'enabled', '0')) ]);
	eq([ w.uci.get('firewall', 'ping', 'enabled'), w.uci.get('firewall', 'f1', 'enabled') ], [ '0', '0' ]);
	eq(w.asked, [ 'held', 'held' ]);
	/* a declined one does not stop the next */
	const d = world(BASE(), { sure: false });

	await d.fw.commit(d.model, () => d.set.put('firewall', 'zlan', 'input', 'DROP')).catch(none);
	await d.fw.commit(d.model, () => d.set.put('firewall', 'ping', 'enabled', '0'));
	eq([ d.uci.get('firewall', 'zlan', 'input'), d.uci.get('firewall', 'ping', 'enabled') ], [ 'ACCEPT', '0' ]);
});

t('nothing on these pages applies by itself', () => {
	const own = [ 'cortex/fw.js', 'cortex/nat.js', 'cortex/ovpn.js', 'cortex/wg.js', 'cortex/wgtun.js', 'cortex/upnpconf.js', 'view/cortex/clients.js' ]
		.concat([ 'vpn', 'forwards', 'zones', 'objects', 'policytable', 'upnp', 'schedule' ].map((x) => `view/cortex/set/${x}.js`));

	own.forEach((f) => eq(/changes\.apply\b|set\.apply\w*\(|setAlias|setIconOverride/.test(fs.readFileSync(path.join(RES, f), 'utf8')), false, f));
});

t('VPN page: what is saved and not applied yet says so', () => {
	const c = BASE();

	c.network.push({ '.name': 'srv', '.type': 'interface', proto: 'openvpn', cortex_role: 'server', cortex_port: '1194', cortex_transport: 'udp', cortex_subnet: '10.8.0.1/24' },
		{ '.name': 'p_00000001', '.type': 'openvpn_srv', description: 'Phone', cortex_ip: '10.8.0.2' },
		{ '.name': 'wg0', '.type': 'interface', proto: 'wireguard', listen_port: '51820', addresses: [ '192.168.7.1/24' ], disabled: '1' },
		{ '.name': 'office', '.type': 'interface', proto: 'openvpn', cortex_role: 'client', cortex_rev: '7' },
		{ '.name': 'home', '.type': 'interface', proto: 'openvpn', cortex_role: 'client', cortex_rev: '9' });

	const w = world(c, { changes: { network: [ [ 'set', 'office', 'interface' ], [ 'set', 'office', 'proto', 'openvpn' ], [ 'set', 'p_00000001', 'openvpn_srv' ], [ 'set', 'wg0', 'disabled', '1' ], [ 'set', 'home', 'cortex_rev', '9' ] ] } });
	const p = w.vpn({ vpns: { srv: { up: true, people: {} }, home: { up: true, remotes: [ { host: 'a.example.net', port: 1 } ] } },
		waiting: { office: { 7: { remotes: [ { host: 'vpn.example.net', port: 1194 } ], needs_user: true } }, home: { 9: { remotes: [ { host: 'b.example.net', port: 2 } ] } } } });
	const s = (n) => w.uci.get('network', n);

	eq(p.ovState(s('srv')), [ true, 'On' ]);
	eq(p.ovState(s('office')), [ false, 'Not applied yet' ]);
	eq(p.ovState(s('home')), [ true, 'Connected (change not applied yet)' ], 'the old connection still runs');
	eq([ p.st('office').needs_user, p.st('home').remotes[0].host, p.st('home').up ], [ true, 'b.example.net', true ], 'the saved file');

	const server = p.serverTab().map((n) => n?.text || '').join(' '), client = p.tunnelTab('client').map((n) => n?.text || '').join(' ');

	eq([ /Off \(change not applied yet\)/.test(server), /Phone.*Not applied yet/.test(server), /Not connected|undefined|null/.test(server) ], [ true, true, false ], server);
	eq([ client.includes('vpn.example.net:1194'), client.includes('b.example.net:2'), /Connecting|undefined|null/.test(client) ], [ true, true, false ], client);
});

t('clients: a name and an icon wait under Unsaved Changes', async () => {
	const c = BASE(), MAC = '02:00:00:00:00:0A';

	c.cortex = [ { '.name': 'old', '.type': 'client', mac: MAC.toLowerCase(), class: 'phone', name: 'Old' } ];

	const w = world(c), p = w.clients(), dev = { mac: MAC, ident: { alias: { name: 'Old' } } };

	p.snap = { identify: true };
	eq([ p.nameOf(dev).name, p.nameWaits(dev) ], [ 'Old', false ]);
	p.putName(dev, { name: 'Phone', note: 'n', vendor: '', model: '' });
	p.putIcon(dev, { dev_id: 42, name: 'Thing', vendor: 'Maker', icon: 'phone' });
	await p.hold();
	has(w.of('cortex')[0], { mac: MAC.toLowerCase(), class: 'phone', name: 'Phone', note: 'n', vendor: undefined }, 'name');
	has(w.of('cortex')[1], { '.name': 'icon_02000000000a', '.type': 'client_icon', mac: MAC, dev_id: '42', name: 'Thing', vendor: 'Maker', glyph: 'phone' }, 'icon');
	eq(w.asked, [ 'held' ], 'not applied');
	w.ui.changes.changes = { cortex: [ [ 'set', 'old', 'name', 'Phone' ] ] };
	eq(p.nameWaits(dev), true);
	p.putIcon(dev, { glyph: 'tablet' });
	has(w.of('cortex')[1], { dev_id: undefined, name: undefined, vendor: undefined, glyph: 'tablet' }, 'another icon');
	p.putIcon(dev, null);
	p.putName(dev, { name: '', note: '', vendor: '', model: '' });
	eq(w.of('cortex').map((s) => [ s['.name'], s.class, s.name ]), [ [ 'old', 'phone', undefined ] ], 'the class set elsewhere stays');
	p.putName({ mac: '02:00:00:00:00:0B' }, { name: 'New', note: '', vendor: '', model: '' });
	p.putName({ mac: '02:00:00:00:00:0B' }, { name: '', note: '', vendor: '', model: '' });
	eq(w.of('cortex').length, 1, 'nothing left: no entry');
	/* the section name is the one the router looks for */
	eq(/'icon_' \+ replace\(lc\(mac\), \/:\/g, ''\)/.test(fs.readFileSync(path.join(RES, '../../../../cortex-clientid/files/rpcd-cortex-clientid.uc'), 'utf8')), true, 'icon section');
});

/* ---- routes ---- */

const routing = (w, live) => {
	const p = w.page('routing');

	p.list = none;
	p.render([ null, null, [ { interface: 'lan', device: 'br-lan', 'ipv4-address': [ { address: '192.0.2.1', mask: 24 } ] } ], live || {} ]);

	return p;
};
const MW = { prio: 2000, span: 100, table: 201, wans: 8 };

t('routes: parsing and matching', () => {
	const c = BASE();

	c.network.push({ '.name': 'r1', '.type': 'route', target: '198.51.100.0/24', gateway: '192.0.2.9', interface: 'lan' }, { '.name': 'r2', '.type': 'route', target: '10.9.0.0/16', type: 'unreachable', interface: 'loopback' },
		{ '.name': 'r3', '.type': 'route', target: '10.8.0.0/16', interface: 'lan', disabled: '1' });

	const w = world(c);
	const p = routing(w, { route4: 'default via 203.0.113.1 dev eth1 proto static src 203.0.113.9\n198.51.100.0/24 via 192.0.2.9 dev br-lan proto static\nunreachable 10.9.0.0/16 proto static metric 5\ndefault via 203.0.113.1 dev eth1 table 201\nlocal 192.0.2.1 dev br-lan table local\n',
		route6: 'fe80::/64 dev br-lan\n2001:db8::/64 dev br-lan metric 1024\n', rule4: '0:\tfrom all lookup local\n2010:\tfrom all oif eth1 lookup 201\n500:\tfrom 192.0.2.5 lookup 100\n', rule6: '', multiwan: MW });
	const rows = p.rows();

	eq(rows.map((r) => [ r.dest, r.type, r.installed ]), [ [ '0.0.0.0/0', 'connected', true ], [ '198.51.100.0/24', 'static', true ], [ '10.9.0.0/16', 'static', true ], [ '0.0.0.0/0', 'pbr', true ], [ '2001:db8::/64', 'connected', true ], [ '10.8.0.0/16', 'static', false ] ]);
	eq(p.kernel.map((r) => p.owner(r)), [ 'System', 'Multi-WAN', 'System' ]);
});

t('static routes and policy-based routes: written and refused', async () => {
	const w = world(BASE(), { sure: false }), p = routing(w, { multiwan: MW });
	const save = async (fn, v) => { p[fn](null); const r = await w.fill(v); return r && typeof r == 'object' ? Object.keys(r) : r; };

	eq(await save('edit', { dest: '10.20.0.0/16', via: '192.0.2.9', iface: 'lan', metric: '5', table: '100', mtu: '1400', source: '192.0.2.1', onlink: true }), null);
	has(w.of('network', 'route')[0], { target: '10.20.0.0/16', gateway: '192.0.2.9', interface: 'lan', metric: '5', table: '100', mtu: '1400', source: '192.0.2.1', onlink: '1' });
	eq(await save('edit', { dest: '2001:db8:5::/48', via: 'fe80::1', iface: 'wan' }), null);
	eq(w.of('network', 'route6')[0].target, '2001:db8:5::/48');
	eq(await save('edit', { dest: '10.66.0.0/16', type: 'blackhole' }), null);
	has(w.of('network', 'route')[1], { type: 'blackhole', interface: 'loopback', gateway: undefined });
	eq(await save('edit', { dest: '10.20.1.1/16' }), [ 'dest' ], 'host bits');
	eq(await save('edit', { dest: '10.20.0.0/33' }), [ 'dest' ]);
	eq(await save('edit', { dest: '10.0.0.0/8', via: '2001:db8::1' }), [ 'via' ]);
	eq(await save('edit', { dest: '10.0.0.0/8', table: '203' }), [ 'table' ], 'a Multi-WAN table');

	eq(await save('editRule', { priority: '1000', src: '192.0.2.50', lookup: '100', proto: 'tcp', dport: '443', in: 'lan', mark: '0x1/0xff', suppress: '0' }), null);
	has(w.of('network', 'rule')[0], { priority: '1000', src: '192.0.2.50', lookup: '100', ipproto: 'tcp', dport: '443', in: 'lan', mark: '0x1/0xff', suppress_prefixlength: '0' });
	eq(await save('editRule', { family: '6', src: '2001:db8::/64', act: 'unreachable' }), null);
	eq(w.of('network', 'rule6')[0].action, 'unreachable');
	eq(await save('editRule', { priority: '2050', lookup: '100' }), [ 'priority' ], 'a Multi-WAN priority');
	eq(await save('editRule', { src: '2001:db8::1', lookup: '100' }), [ 'src' ]);
	eq(await save('editRule', { act: 'lookup' }), [ 'lookup' ]);
	eq(await save('editRule', { src: '192.0.2.0/24', lookup: '100' }), 'Not saved.', 'the router\'s answers would take that table');
	eq(await save('editRule', { src: '192.0.2.0/24', lookup: '100', in: 'lan' }), null, 'fine with Arrives On');
	eq(await save('editRule', { src: '192.0.2.77', lookup: '100' }), null, 'one device');
	eq(w.of('network', 'rule').length, 3);
});

t('an untouched route and rule stay as they are', async () => {
	const c = BASE();

	c.network.push({ '.name': 'r1', '.type': 'route', target: '198.51.100.0', netmask: '255.255.255.0', gateway: '192.0.2.9', interface: 'lan' }, { '.name': 'q', '.type': 'rule', src: '192.0.2.0/24', lookup: '100', in: 'lan', priority: '7' });

	const w = world(c), p = routing(w), before = js(w.conf());

	p.edit(w.uci.get('network', 'r1'));
	eq(await w.fill({}), null);
	p.editRule(w.uci.get('network', 'q'));
	eq(await w.fill({}), null);
	eq(js(w.conf()), before);
});

/* ---- the pages draw ---- */

t('the pages draw with every kind of policy', async () => {
	const c = BASE();

	c.firewall.push({ '.name': 'cortex_dns_redirect', '.type': 'redirect', src: 'lan', src_dport: '53', target: 'DNAT', proto: 'tcp udp' }, { '.name': 'a', '.type': 'redirect', name: 'A', src: 'wan', src_dport: '80', dest_ip: '192.0.2.20' },
		{ '.name': 'n', '.type': 'nat', name: 'N', src: 'wan', target: 'ACCEPT' }, { '.name': 'o', '.type': 'redirect', name: 'O', src: 'lan', dest: 'wan', src_dip: '203.0.113.9', target: 'SNAT' }, { '.name': 'g', '.type': 'ipset', name: 'g', match: 'src_ip src_port' });
	c.network.push({ '.name': 'q', '.type': 'rule', lookup: '100' });
	c.dhcp.push({ '.name': 'd', '.type': 'domain', name: 'nas', ip: '192.0.2.20' });

	const w = world(c);

	w.set.box = (t, i, b) => { const n = w.set.info(''); [].concat(b).forEach((x) => n.appendChild(x)); return n; };

	for (const [ name, args ] of [ [ 'zones', w.model ], [ 'policytable', w.model ], [ 'forwards', [ w.model, ENV ] ], [ 'objects', [ w.model, {} ] ], [ 'routing', [ null, null, [], { rule4: '0:\tfrom all lookup local', route4: 'default dev eth1', multiwan: MW } ] ] ]) {
		const text = w.page(name).render(args).text;

		if (/LuCI|OpenWrt|fw4|UCI\b|undefined|\[object/.test(text)) throw new Error(`${name}: ${/.{30}(LuCI|OpenWrt|fw4|UCI\b|undefined|\[object).{0,30}/.exec(text)?.[0]}`);
	}
});

/* ---- CyberSecure ---- */

const cyber = (g, adb) => {
	const c = Object.assign(BASE(), { banip: [ Object.assign({ '.name': 'global', '.type': 'banip', ban_enabled: '0' }, g) ],
		'adblock-fast': [ Object.assign({ '.name': 'config', '.type': 'adblock-fast', enabled: '1' }, adb), { '.name': 'cortex_ads', '.type': 'file_url', url: 'https://example.net/ads.txt', size: '5' }, { '.name': 'x1', '.type': 'file_url', name: 'Other', url: 'https://example.net/o.txt', enabled: '0' } ],
		'https-dns-proxy': [ { '.name': 'config', '.type': 'main' } ], cortex: [ { '.name': 'doh', '.type': 'doh', enabled: '0' } ] });
	const w = world(c), p = w.page('cybersecure');

	p.reload = none;
	p.lists = { countries: [ [ 'aq', 'Antarctica' ] ], feeds: [ { id: 'ipsum', descr: 'x' }, { id: 'feodo', descr: 'y' }, { id: 'tor', descr: 'tor exit nodes' }, { id: 'debl', descr: 'fail2ban' }, { id: 'urlhaus', descr: 'k', key: true } ] };
	p.take([ { status: 'statusFail', entries: 5, errors: [ { code: 'errorDownloadingList' }, { code: 'errorOhSnap' } ] }, { status: 'active', count: '12345', last: '2030-01-01 04:30:00', schedule: { mode: 'weekly', hour: 4, minute: 5, weekday: 1 } }, null ]);
	p.root = w.page('objects').root = new (w.set.info('').constructor)('div');

	return { w, p };
};

t('CyberSecure: saved but not confirmed yet', async () => {
	const { w, p } = cyber({ ban_enabled: '1' });
	const text = (s) => { p.ban = Object.assign({}, p.ban, { status: s }); p.threats(); p.stat(); return p.banStat.text; };

	eq(/^Active/.test(text('active')), true, 'in use');
	eq([ /^Starting/.test(text('')), p.banOn() ], [ true, [ true, true ] ], 'confirmed, still starting');
	p.waits = { banip: 2 };
	eq([ text('disabled'), p.banOn() ], [ 'Not applied yet', [ true, false ] ], 'switched on, waiting');
	w.uci.get('banip', 'global').ban_enabled = '0';
	eq([ /^Not applied yet/.test(text('active')), p.banOn() ], [ true, [ false, true ] ], 'switched off, still running');
});

t('CyberSecure: the update schedule is staged', async () => {
	const { w, p } = cyber({});
	const lists = () => w.uci.get('cortex', 'lists');

	p.updates();
	eq([ w.open.form.values().mode, w.open.form.values().time ], [ 'weekly', '04:05' ], 'an older router: from the crontab');
	eq(await w.fill({ mode: 'daily', time: '3:07' }), null);
	has(lists(), { mode: 'daily', hour: '3', minute: '7', weekday: '1' });
	p.updates();
	eq(w.open.form.values().time, '03:07', 'the page shows what is staged');
	eq(await w.fill({ mode: 'off' }), null, 'a second save');
	eq([ lists().mode, w.of('cortex', 'lists').length ], [ 'off', 1 ]);
});

t('CyberSecure: threat settings', async () => {
	const { w, p } = cyber({ ban_feed: [ 'mine', 'country' ], ban_country: [ 'aq' ] });
	const g = () => w.uci.get('banip', 'global');

	p.threats();
	eq(Object.keys(await w.fill({ region: true, countries: [] })), [ 'countries' ]);
	eq(await w.fill({ region: true, countries: [ 'aq' ], bad: true, more: [ 'debl' ], count: true, ban_synlimit: '50' }), null);
	has(g(), { ban_enabled: '1', ban_feed: [ 'mine', 'country', 'feodo', 'ipsum', 'debl' ], ban_feedinout: [ 'country', 'feodo', 'ipsum' ], ban_nftcount: '1', ban_synlimit: '50', ban_blockpolicy: undefined, ban_loginbound: undefined });

	const before = js(g());

	p.threats();
	eq(await w.fill({}), null);
	eq(js(g()), before, 'untouched');
	p.threats();
	await w.fill({ region: false, bad: false, more: [] });
	eq(g().ban_enabled, '0', 'off');
});

t('CyberSecure: content filter lists', async () => {
	const { w, p } = cyber(), s = w.uci.get('adblock-fast', 'x1');

	p.editList(null);
	eq(Object.keys(await w.fill({ name: 'n', url: 'http://example.net/a' })), [ 'url' ], 'https only');
	eq(Object.keys(await w.fill({ name: 'n', url: 'https://example.net/a$(id)' })), [ 'url' ]);
	eq(Object.keys(await w.fill({ name: 'n', url: 'https://example.net/ads.txt' })), [ 'url' ], 'twice');
	eq(await w.fill({ name: 'n', url: 'https://example.net/a.txt', action: 'allow' }), null);
	has(w.of('adblock-fast', 'file_url')[2], { name: 'n', action: 'allow', enabled: '1' });

	const before = js(s);

	p.editList(s);
	eq(await w.fill({}), null);
	eq(js(s), js(Object.assign(JSON.parse(before), { action: 'block' })), 'only the action is spelled out');
	p.content();
	eq(Object.keys(await w.fill({ block: 'not/a/domain' })), [ 'block' ]);
	eq(await w.fill({ block: 'a.example.net\nb.example.net', cortex_ads: false }), null);
	eq(w.uci.get('adblock-fast', 'config', 'blocked_domain'), [ 'a.example.net', 'b.example.net' ]);
	eq(w.uci.get('adblock-fast', 'cortex_ads', 'enabled'), '0');
});

t('CyberSecure draws and explains faults', () => {
	const { p } = cyber({ ban_enabled: '1' });

	p.draw();

	eq(/addresses on the lists/.test(p.banStat.text), true);
	eq(/A list could not be downloaded/.test(p.adbStat.text), true);
	if (/LuCI|OpenWrt|adblock-fast|banIP|undefined/.test(p.root.text)) throw new Error('names or gaps in the page');
});

(async () => {
	for (const [ name, fn ] of tests) {
		try { await fn(); pass++; }
		catch (e) { fail++; console.log(`FAIL ${name}: ${e.message}${process.env.V ? `\n${e.stack}` : ''}`); }
	}

	console.log(`${pass}/${pass + fail} ok${process.env.FW4 ? '' : ' (firewall compiler not found: rule compilation not checked)'}`);
	process.exit(fail ? 1 : 0);
})();
