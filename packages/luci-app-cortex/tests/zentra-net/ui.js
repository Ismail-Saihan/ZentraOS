'use strict';
/* The page logic of the network area, on the real modules with a small uci:
 * safe apply's plan, address rules, a network that moves, port on/off and
 * link, DHCP & DNS server entries.  node ui.js <resources dir> */
const fs = require('fs');
const path = require('path');
const RES = process.argv[2];

String.prototype.format = function(...a) { let i = 0; return this.replace(/%[sd]/g, () => String(a[i++])); };
const L = { toArray: (x) => x == null || x === '' ? [] : Array.isArray(x) ? x : String(x).split(/\s+/).filter(Boolean), env: {}, resource: (x) => x, url: (...x) => `/cgi-bin/luci/${x.join('/')}` };
const node = () => new Proxy(function() {}, { get: (t, k) => k == Symbol.toPrimitive ? () => '' : node(), apply: () => node(), set: () => true });

/* load cortex/<x>.js or view/<x>.js with its requires */
function world(confs, stubs, ui) {
	let id = 0;
	const find = (c, s) => (confs[c] || []).filter((x) => x['.name'] == s)[0];
	const uci = {
		sections: (c, t) => (confs[c] || []).filter((s) => !t || s['.type'] == t),
		get: (c, s, o) => { const x = s[0] == '@' ? confs[c].filter((y) => y['.type'] == s.slice(1, -3))[0] : find(c, s); return o == null ? x : x?.[o]; },
		set: (c, s, o, v) => { find(c, s)[o] = v; },
		unset: (c, s, o) => { delete find(c, s)[o]; },
		add: (c, t, n) => { const s = n || `new${++id}`; (confs[c] ??= []).push({ '.name': s, '.type': t }); return s; },
		remove: (c, s) => { confs[c] = confs[c].filter((x) => x['.name'] != s); }
	};
	const base = { baseclass: { extend: (o) => o }, view: { extend: (o) => o }, dom: node(), ui: ui || node(), poll: node(), rpc: { declare: (d) => (...a) => Promise.resolve(stubs?.[d.method]?.(...a) ?? {}) }, uci };
	const done = {};
	const load = (n) => {
		if (base[n]) return base[n];
		if (!/^(cortex|view)\./.test(n)) return node();
		if (done[n]) return done[n];
		const src = fs.readFileSync(path.join(RES, `${n.replace(/\./g, '/')}.js`), 'utf8');
		const req = [ ...src.matchAll(/^'require ([a-z0-9.]+)(?: as ([a-z0-9]+))?';$/gmi) ].map((m) => [ m[2] || m[1].split('.').pop(), m[1] ]);

		return done[n] = new Function('L', '_', 'E', 'document', 'window', 'location', 'HTMLElement', ...req.map((r) => r[0]), src)(
			L, (s) => s, () => node(), node(), { location: { host: '192.0.2.1' } }, { hostname: '192.0.2.1' }, function() {}, ...req.map((r) => load(r[1])));
	};

	return { load, uci, confs, get: find };
}

let pass = 0, fail = 0;
function eq(got, want, what) {
	if (JSON.stringify(got) === JSON.stringify(want)) { pass++; return; }
	fail++;
	console.log(`FAIL ${what}\n   got:  ${JSON.stringify(got)}\n   want: ${JSON.stringify(want)}`);
}

const LAN = () => ({ '.name': 'lan', '.type': 'interface', proto: 'static', device: 'br-lan', ipaddr: '192.0.2.1/25' });
const BR = () => ({ '.name': 'dev0', '.type': 'device', name: 'br-lan', type: 'bridge', ports: [ 'lan3', 'lan1', 'lan2' ] });
const base = () => ({ network: [ BR(), LAN() ], firewall: [ { '.name': 'z', '.type': 'zone', name: 'lan', network: [ 'lan' ], input: 'ACCEPT' }, { '.name': 'w', '.type': 'zone', name: 'wan', network: [ 'wan' ] } ],
	dhcp: [ { '.name': 'dns', '.type': 'dnsmasq' }, { '.name': 'lan', '.type': 'dhcp', interface: 'lan', start: '10', limit: '50', leasetime: '12h' } ], uhttpd: [], system: [] });

(async () => {
	/* the plan: where does the browser have to go? */
	let w = world(base());
	const a = w.load('cortex.apply');
	const web = { http: [ 80 ], https: [ 443 ], redirect: false };
	const at = (u) => new URL(u);
	const was = { addresses: { lan: [ '192.0.2.1/25' ] }, web };
	const plan = (addr, o, loc) => { const p = a.plan(was, { addresses: addr, web: Object.assign({}, web, o) }, at(loc || 'http://192.0.2.1/')); return [ p.net, p.targets, p.lost ]; };

	/* the page after a change: on the same tab, but nothing is done twice */
	eq([ a.place('#client', [ 'client' ]), a.place('#client', [ 'server' ]), a.place('#new', [ 'client' ]), a.place('', [ 'client' ]) ], [ '#client', '', '', '' ], 'the tab stays open');

	eq(plan({ lan: [ '192.0.2.1/25' ] }), [ null, [], false ], 'nothing moves');
	eq(plan({ lan: [ '198.51.100.1/24' ] }), [ 'lan', [ 'http://198.51.100.1' ], false ], 'a new address');
	eq(plan({ lan: [ '198.51.100.1/24' ] }, {}, 'https://192.0.2.1/'), [ 'lan', [ 'https://198.51.100.1' ], false ], 'and over https');
	eq(plan({ lan: [ '192.0.2.1/24' ] }), [ 'lan', [], false ], 'only the size changes: stay');
	eq(plan({ lan: [ '198.51.100.1/24' ] }, {}, 'http://router.lan/'), [ 'lan', [ 'http://198.51.100.1' ], false ], 'reached by name');
	eq(plan({ lan: [ '192.0.2.1/25' ] }, { redirect: true }), [ null, [ 'https://192.0.2.1' ], false ], 'https only');
	eq(plan({ lan: [ '192.0.2.1/25' ] }, { http: [ 8080 ] }), [ null, [ 'http://192.0.2.1:8080' ], false ], 'another port');
	eq(plan({ lan: [ '192.0.2.1/25' ] }, { https: [ 8443 ] }, 'https://192.0.2.1/'), [ null, [ 'https://192.0.2.1:8443' ], false ], 'the https port in use');
	eq(plan({ lan: [ '192.0.2.1/25' ] }, { https: [ 8443 ] }), [ null, [], false ], 'a port this browser does not use');
	eq(plan({ lan: [ '192.0.2.1/25' ] }, { https: [] }, 'https://192.0.2.1/'), [ null, [ 'http://192.0.2.1' ], false ], 'https switched off');
	eq(plan({ lan: [ '198.51.100.1/24' ] }, { http: [ 8080 ], https: [ 8443 ], redirect: true }), [ 'lan', [ 'https://198.51.100.1:8443' ], false ], 'address, port and scheme together');
	eq(plan({ lan: [ '192.0.2.1/25' ] }, { http: [], https: [] }), [ null, [], false ], 'web settings that cannot be read change nothing');
	eq(a.plan({ addresses: { lan: [ '192.0.2.1/25' ], iot: [ '203.0.113.1/24' ] }, web }, { addresses: { lan: [ '192.0.2.1/25' ] }, web }, at('http://203.0.113.1/')),
		{ changed: [], net: null, targets: [ 'http://192.0.2.1' ], lost: true }, 'the network in use is removed');

	/* radar checks: only a 5 GHz radio that starts on something else */
	const air = (r5, changes) => world(Object.assign(base(), { wireless: [ { '.name': 'radio0', '.type': 'wifi-device', band: '2g', channel: '6', htmode: 'HE20' },
		Object.assign({ '.name': 'radio1', '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80' }, r5) ] })).load('cortex.apply').radar(changes);
	const ch = (o, s) => [ [ 'set', s || 'radio1', o, 'x' ] ];
	eq([ air({}, undefined), air({}, ch('channel', 'radio0')), air({}, ch('txpower')), air({}, ch('ssid', 'wifinet0')), air({ disabled: '1' }, ch('disabled')) ], [ '', '', '', '', '' ], 'no radar check');
	eq([ air({}, ch('channel')), air({}, ch('htmode')), air({}, ch('country')), air({}, [ [ 'remove', 'radio1', 'disabled' ] ]), air({ channel: 'auto' }, ch('channel')) ], Array(5).fill('radar'), 'a 5 GHz channel, width, country, or radio switched on');
	eq([ [ '120', 'HE20' ], [ '128', 'HE80' ], [ '116', 'HE40' ], [ '100', 'HE160' ], [ '124', undefined ] ].map(([ channel, htmode ]) => air({ channel, htmode }, ch('channel'))), Array(5).fill('weather'), 'the block covers 120-128');
	eq([ [ '116', 'HE20' ], [ '100', 'HE80' ], [ '132', 'HE80' ], [ '36', 'HE160' ] ].map(([ channel, htmode ]) => air({ channel, htmode }, ch('channel'))), Array(4).fill('radar'), 'and next to it');
	eq(air({ channel: '120' }, ch('channel', 'radio0')), '', 'a radio that is left alone');

	/* pages that call ui.changes.apply(true) themselves (cortex/fw.js) get safe apply as well */
	const ui = { changes: { apply: () => 'stock', displayChanges: () => 'stock' } };
	const aw = world(base(), { status: () => ({}) }, ui).load('cortex.apply');
	let runs = 0;
	aw.run = () => { runs++; return Promise.resolve(true); };
	aw.__init__();
	eq([ await ui.changes.apply(true), await ui.changes.apply(), runs ], [ true, true, 2 ], 'direct calls are safe apply');

	/* addresses */
	const bad = (v, o) => a.checkAddress(v, o) != null;
	eq([ '192.0.2.1/24', '192.0.2.1/30', '10.0.0.1/8' ].map((v) => bad(v)), [ false, false, false ], 'good addresses');
	eq([ '192.0.2.0/24', '192.0.2.255/24', '224.0.0.1/24', '127.0.0.1/8', '0.0.0.1/8', '169.254.1.1/16', '255.1.1.1/8', '192.0.2.1/31', '192.0.2.1/7', '192.0.2.1', 'x', '' ].map((v) => bad(v)), Array(12).fill(true), 'bad addresses');
	const wan = [ { label: 'WAN', cidr: '198.51.100.7/24' } ];
	eq([ bad('198.51.100.129/25', wan), bad('198.51.100.1/16', wan), bad('198.51.101.1/24', wan) ], [ true, true, false ], 'clear of the Internet side');
	eq(a.neighbours('lan', [ { interface: 'lan', 'ipv4-address': [ { address: '192.0.2.1', mask: 25 } ] }, { interface: 'wan', 'ipv4-address': [ { address: '198.51.100.7', mask: 24 } ] } ]).map((x) => x.cidr), [ '198.51.100.7/24' ], 'not its own old address');

	/* a range that moves */
	let set = w.load('cortex.set');
	eq(set.moveRange([ '192.0.2.100', '192.0.2.120' ], [ '192.0.2.1', 25 ], [ '198.51.100.1', 24 ]), [ '198.51.100.100', '198.51.100.120' ], 'range moves');
	eq(set.moveRange([ '192.0.2.100', '192.0.2.120' ], [ '192.0.2.1', 25 ], [ '198.51.100.1', 28 ]), [ '198.51.100.4', '198.51.100.14' ], 'range into a small network');

	/* saving a network: address, fixed addresses, forwards, names */
	const c = base();
	c.dhcp.push({ '.name': 'h1', '.type': 'host', mac: '02:00:00:00:00:01', ip: '192.0.2.20' }, { '.name': 'd1', '.type': 'domain', name: 'router', ip: '192.0.2.1' });
	c.firewall.push({ '.name': 'r1', '.type': 'redirect', dest_ip: '192.0.2.20' }, { '.name': 'r2', '.type': 'redirect', dest_ip: '203.0.113.9' });
	w = world(c, { check: (o) => ({ ok: o.indexOf('42,bad') < 0 }) });
	const nets = w.load('view.cortex.set.networks');
	const vals = (o) => Object.assign({ cidr: '192.0.2.1/25', dhcp: 'server', start: '192.0.2.10', end: '192.0.2.59', gwmode: 'auto', dnsmode: 'auto', lease: '12h', v6: 'off', v6mode: 'both', dns6: '', dopts: '', gateway: '', rdns: '' }, o);
	const before = JSON.stringify([ c.network, c.firewall ]);

	await nets.save('lan', vals());
	eq(JSON.stringify([ c.network, c.firewall ]), before, 'an untouched network saves unchanged');
	await nets.save('lan', vals({ cidr: '198.51.100.5/24', start: '198.51.100.10', end: '198.51.100.59', dopts: '42,198.51.100.30\n26,1400' }));
	eq([ w.get('network', 'lan').ipaddr, w.get('network', 'lan').netmask ], [ '198.51.100.5/24', undefined ], 'the address, in the way it was written');
	eq([ w.get('dhcp', 'h1').ip, w.get('dhcp', 'd1').ip, w.get('firewall', 'r1').dest_ip, w.get('firewall', 'r2').dest_ip ], [ '198.51.100.20', '198.51.100.5', '198.51.100.20', '203.0.113.9' ], 'what names the old addresses moves along');
	eq([ w.get('dhcp', 'lan').start, w.get('dhcp', 'lan').limit, w.get('dhcp', 'lan').dhcp_option ], [ '10', '50', [ '42,198.51.100.30', '26,1400' ] ], 'range and custom options');
	const err = await nets.save('lan', vals({ cidr: '198.51.100.5/28', dopts: '42,198.51.100.30\n26,1400' })).then(() => null, (e) => e.message);
	eq([ /198\.51\.100\.20/.test(err), w.get('network', 'lan').ipaddr ], [ true, '198.51.100.5/24' ], 'a fixed address without a place stops it');
	eq([ !!await nets.save('lan', vals({ cidr: '198.51.100.5/24', dopts: '42,bad' })).then(() => null, (e) => e), w.get('dhcp', 'lan').dhcp_option.length ], [ true, 2 ], 'options dnsmasq refuses are not saved');

	/* ports */
	w = world(base());
	const vui = w.load('cortex.vlanui'), vlan = w.load('cortex.vlan');
	const model = () => vlan.model(vui.io);
	vlan.setPort(vui.io, model(), 'lan1', false);
	eq([ w.get('network', 'dev0').ports, model().off, w.uci.sections('network', 'bridge-vlan').length ], [ [ 'lan3', 'lan2' ], { lan1: { native: 1, mode: 'all', custom: [] } }, 0 ], 'a port off, without VLAN filtering');
	vlan.setPort(vui.io, model(), 'lan1', true);
	eq([ w.get('network', 'dev0').ports, model().off, w.get('network', 'dev0').cortex_off ], [ [ 'lan3', 'lan2', 'lan1' ], {}, undefined ], 'and on');
	w.confs.network.push({ '.name': 'iot', '.type': 'interface', proto: 'static', device: 'br-lan.20', ipaddr: '203.0.113.1/24' });
	vlan.write(vui.io, model(), { profiles: { lan2: { native: 20, mode: 'none', custom: [] } } });
	const lay = JSON.stringify(model().ports.lan2);
	vlan.setPort(vui.io, model(), 'lan2', false);
	eq(w.uci.sections('network', 'bridge-vlan').some((v) => String(v.ports).indexOf('lan2') >= 0), false, 'a port off leaves every VLAN');
	vlan.setPort(vui.io, model(), 'lan2', true);
	eq(JSON.stringify(model().ports.lan2), lay, 'and gets its networks back');
	eq(vui.link('lan1'), { sid: null, speed: 'auto', flow: true }, 'link as it comes');
	vui.saveLink('lan1', { speed: 'auto', flow: true });
	eq(vui.link('lan1').sid, null, 'untouched writes nothing');
	vui.saveLink('lan1', { speed: '100f', flow: false });
	let d = w.get('network', vui.link('lan1').sid);
	eq([ d.name, d.speed, d.duplex, d.autoneg, d.rxpause, d.txpause, vui.link('lan1').flow ], [ 'lan1', '100', '1', '1', '0', '0', false ], '100 Mbps without flow control');
	vui.saveLink('lan1', { speed: 'auto', flow: true });
	eq([ d.speed, d.duplex, d.autoneg, d.rxpause, vui.link('lan1').speed ], [ undefined, undefined, '1', '1', 'auto' ], 'back to Auto');

	/* DHCP & DNS: servers of others are kept */
	const s0 = [ '/mask.icloud.com/', '127.0.0.1#5053', '192.0.2.53', '/corp.example.net/192.0.2.54', '/a/b/192.0.2.1' ];
	const cd = base();
	cd.dhcp[0].server = s0.slice();
	w = world(cd, { check: () => ({ ok: true }) });
	const dns = w.load('view.cortex.set.dns');
	const srv = dns.readServers(s0);
	eq(srv, { doh: s0.slice(0, 2), up: [ '192.0.2.53' ], fwd: [ 'corp.example.net 192.0.2.54' ], other: [ '/a/b/192.0.2.1' ] }, 'whose entry is whose');
	const sv = (o) => Object.assign({ mode: 'manual', up: '192.0.2.53', fwd: 'corp.example.net 192.0.2.54', domain: '', rebind: true, rebindok: '', cache: '1000', log: false }, o);
	d = w.get('dhcp', 'dns');
	await dns.saveServer(d, srv, false, sv());
	eq(d, { '.name': 'dns', '.type': 'dnsmasq', server: s0 }, 'untouched saves nothing');
	await dns.saveServer(d, srv, false, sv({ mode: 'auto', fwd: '', domain: 'home', rebind: false, log: true }));
	eq([ d.server, d.noresolv, d.domain, d.local, d.rebind_protection, d.logqueries ], [ [ s0[0], s0[1], s0[4] ], undefined, 'home', '/home/', '0', '1' ], 'what changes, and only that');
	await dns.saveServer(d, dns.readServers(d.server), false, sv({ up: '192.0.2.60#5353 2001:db8::1' , fwd: '' }));
	eq([ d.server.slice(3), d.noresolv ], [ [ '192.0.2.60#5353', '2001:db8::1' ], '1' ], 'own servers only');
	eq([ 'corp.example.net 192.0.2.1', 'x', 'a b', 'a 192.0.2.1 c', 'a/b 192.0.2.1' ].map((l) => dns.fwdError(l) == null), [ true, false, false, false, false ], 'forwarding lines');

	console.log(`page logic: ${pass} passed, ${fail} failed`);
	process.exit(fail ? 1 : 0);
})().catch((e) => { console.log(e); process.exit(1); });
