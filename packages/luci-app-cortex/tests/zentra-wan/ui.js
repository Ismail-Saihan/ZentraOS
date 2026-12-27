#!/usr/bin/env node
/*
 * Host tests of the browser modules cortex/wgtun.js (.conf import and the
 * staged UCI of a tunnel), ovpn.js (the same for OpenVPN and its people), upnpconf.js, radio.js and the 160 MHz rule of
 * chanai.js, with data.js, set.js, vlan.js and wg.js real and an in-memory
 * uci. Addresses are documentation ones.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const res = path.join(__dirname, '../../htdocs/luci-static/resources/cortex');

String.prototype.format = function (...a) { let i = 0; return this.replace(/%[sdt]/g, () => String(a[i++])); };

const L = { toArray: (v) => v == null || v === '' ? [] : Array.isArray(v) ? v : String(v).split(/\s+/).filter(Boolean), env: {}, resource: (x) => x };
const B = { extend: (o) => o };
const _ = (s) => s;
const E = () => ({});
const K = (c) => `${c.repeat(42)}A=`;

let pass = 0, fail = 0;
async function t(name, fn) {
	try { await fn(); pass++; } catch (e) { fail++; console.log(`FAIL ${name}: ${e.message}`); }
}
function eq(a, b, what) {
	if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}

function world(confs) {
	let nid = 0;
	const find = (c, sid) => (confs[c] || []).filter((s) => s['.name'] == sid)[0];
	const uci = {
		sections: (c, ty) => (confs[c] || []).filter((s) => !ty || s['.type'] == ty),
		get: (c, sid, o) => o == null ? find(c, sid) : find(c, sid)?.[o],
		set: (c, sid, o, v) => { find(c, sid)[o] = v; },
		unset: (c, sid, o) => { delete find(c, sid)[o]; },
		add: (c, ty, name) => { const sid = name || `cfg${++nid}`; (confs[c] ||= []).push({ '.name': sid, '.type': ty }); return sid; },
		remove: (c, sid) => { confs[c] = confs[c].filter((s) => s['.name'] != sid); },
		move: (c, a, b, after) => { const x = find(c, a); confs[c] = confs[c].filter((s) => s != x); confs[c].splice(confs[c].indexOf(find(c, b)) + (after ? 1 : 0), 0, x); }
	};
	const rpc = { declare: (o) => () => Promise.resolve(o.method == 'generateKeyPair' ? { priv: K('g'), pub: K('h') } : null) };
	const load = (f, names, ...args) => new Function(...names, fs.readFileSync(path.join(res, f), 'utf8'))(...args);
	const data = load('data.js', [ 'L', 'baseclass', 'rpc', 'poll', 'uci', '_', 'E', 'document' ], L, B, rpc, {}, uci, _, E, {});
	const set = load('set.js', [ 'L', 'baseclass', 'dom', 'uci', 'ui', 'rpc', 'data', '_', 'E' ], L, B, {}, uci, {}, rpc, data, _, E);
	const wg = load('wg.js', [ 'L', 'baseclass', 'dom', 'rpc', 'uci', 'set', 'data', '_', 'E' ], L, B, {}, rpc, uci, set, data, _, E);
	const tun = load('wgtun.js', [ 'L', 'baseclass', 'uci', 'data', 'set', 'wg', '_' ], L, B, uci, data, set, wg, _);
	const ovpc = [];
	const ovrpc = { declare: (o) => (...a) => { ovpc.push([ o.method, ...a ]); return Promise.resolve(o.method == 'store' ? { ok: true, rev: '7' } : { ok: true }); } };
	const ov = load('ovpn.js', [ 'L', 'baseclass', 'rpc', 'uci', 'data', 'set', 'wg', 'tun', '_' ], L, B, ovrpc, uci, data, set, wg, tun, _);
	const upnp = load('upnpconf.js', [ 'baseclass', 'uci', 'data', 'set' ], B, uci, data, set);
	const chanai = load('chanai.js', [ 'L', 'baseclass', 'dom', 'rpc', 'ui', 'data', 'cui', '_', 'E' ], L, B, {}, rpc, {}, data, { BAND: data.BAND }, _, E);
	const radio = load('radio.js', [ 'L', 'baseclass', 'uci', 'data', 'set', 'chanai', '_', 'E' ], L, B, uci, data, set, chanai, _, E);

	return { uci, wg, tun, ov, ovpc, upnp, chanai, radio, confs };
}

const base = () => ({
	network: [
		{ '.name': 'lan', '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
		{ '.name': 'guest', '.type': 'interface', proto: 'static', ipaddr: '192.168.8.1', netmask: '255.255.255.0' },
		{ '.name': 'wan', '.type': 'interface', proto: 'dhcp' }
	],
	firewall: [
		{ '.name': 'zlan', '.type': 'zone', name: 'lan', network: [ 'lan' ] },
		{ '.name': 'zg', '.type': 'zone', name: 'net_guest', network: [ 'guest' ] },
		{ '.name': 'zwan', '.type': 'zone', name: 'wan', network: [ 'wan' ] }
	]
});

const CONF = [ '\ufeff[Interface]', '# comment', `PrivateKey = ${K('a')}`, 'Address = 192.0.2.2/32, 2001:db8::2/128', 'DNS = 192.0.2.1', 'PostUp = echo x',
	'', '[Peer]', `PublicKey = ${K('b')}`, `PresharedKey=${K('c')}`, 'AllowedIPs = 0.0.0.0/0, ::/0', 'Endpoint = vpn.example.net:51820', 'PersistentKeepalive = 25' ].join('\r\n');
const V = (o) => Object.assign({ enabled: true, addresses: [ '192.0.2.2/32' ], mtu: '', port: '', pub: K('b'), allowed: [ '0.0.0.0/0', '::/0' ], host: 'vpn.example.net', hport: '51820',
	keepalive: '25', nets: [ 'lan' ], kill: true, access: 'both', masq: false, key: '', psk: '' }, o);
const rules = (w, ty) => w.uci.sections('network', ty).map((r) => `${r.in} ${r.priority} ${r.lookup || r.action}`);

(async () => {
	const { tun } = world(base());

	await t('.conf: a provider file', () => {
		const r = tun.parse(CONF);

		eq(r.error, undefined, 'no error');
		eq([ r.v.addresses, r.v.allowed, r.v.host, r.v.hport, r.v.keepalive ], [ [ '192.0.2.2/32', '2001:db8::2/128' ], [ '0.0.0.0/0', '::/0' ], 'vpn.example.net', '51820', '25' ], 'values');
		eq(r.skipped, [ 'DNS', 'PostUp' ], 'skipped');
	});
	for (const [ name, from, to ] of [ [ 'bad key', K('a'), 'abc' ], [ 'bad address', '192.0.2.2/32', '192.0.2.300/32' ], [ 'bad endpoint', ':51820', ':99999' ],
		[ 'shell text as host', 'vpn.example.net', '$(reboot)' ], [ 'no peer key', 'PublicKey', 'PrivateKey' ], [ 'AmneziaWG', 'DNS = 192.0.2.1', 'Jc = 4' ],
		[ 'two peers', '[Peer]', '[Peer]\r\n[Peer]' ], [ 'unknown section', '[Peer]', '[Other]' ], [ 'no routes', 'AllowedIPs = 0.0.0.0/0, ::/0', '' ] ])
		await t(`.conf refused: ${name}`, () => eq(!!tun.parse(CONF.replace(from, to)).error, true, 'error'));
	await t('.conf refused: not one at all', () => eq([ '', 'hello', '{}' ].map((x) => !!tun.parse(x).error), [ true, true, true ], 'errors'));
	await t('endpoints', () => eq([ '[2001:db8::1]:51820', 'a.example.net:1', '192.0.2.1:0', '192.0.2.999:5', 'x' ].map(tun.endpoint),
		[ [ '2001:db8::1', '51820' ], [ 'a.example.net', '1' ], null, null, null ], 'parsed'));

	await t('client: IPv4 only, kill switch: IPv6 is blocked, zone and forwarding', async () => {
		const w = world(base());
		const pub = await w.tun.save('vpn', true, 'client', V({ nets: [ 'lan', 'guest' ] }));
		const s = w.uci.get('network', 'vpn');

		eq([ pub, s.private_key ], [ K('h'), K('g') ], 'keys made on the router');
		eq([ s.ip4table, s.ip6table, w.tun.peer('vpn').route_allowed_ips ], [ '301', '301', '1' ], 'own table');
		eq(rules(w, 'rule'), [ 'lan 1000 main', 'lan 1010 301', 'lan 1050 unreachable', 'guest 1000 main', 'guest 1010 301', 'guest 1050 unreachable' ], 'IPv4');
		eq(rules(w, 'rule6'), [ 'lan 1000 main', 'lan 1050 unreachable', 'guest 1000 main', 'guest 1050 unreachable' ], 'IPv6');
		eq(w.uci.sections('firewall', 'forwarding').map((f) => `${f.src}>${f.dest}`), [ 'lan>vpn', 'net_guest>vpn' ], 'forwarding');
		eq([ w.tun.ownZone('vpn').input, w.tun.ownZone('vpn').masq, w.tun.role(s) ], [ 'REJECT', '1', 'client' ], 'zone');
	});
	await t('client: with IPv6, no kill switch, then off, then removed', async () => {
		const w = world(base());
		const before = JSON.stringify(w.confs);

		await w.tun.save('vpn', true, 'client', V({ addresses: [ '192.0.2.2/32', '2001:db8::2/128' ], kill: false, key: K('a'), psk: K('c') }));
		eq([ rules(w, 'rule'), rules(w, 'rule6') ], [ [ 'lan 1000 main', 'lan 1010 301' ], [ 'lan 1000 main', 'lan 1010 301' ] ], 'rules');
		await w.tun.save('vpn', false, 'client', V({ enabled: false }));
		eq([ w.tun.rules('vpn').length, w.uci.get('network', 'vpn').disabled ], [ 0, '1' ], 'off: no rules left');
		eq([ w.uci.get('network', 'vpn').private_key, w.tun.peer('vpn').preshared_key ], [ K('a'), K('c') ], 'keys kept');
		eq([ w.tun.read(w.uci.get('network', 'vpn')).has_key, JSON.stringify(w.tun.read(w.uci.get('network', 'vpn'))).indexOf(K('a')) ], [ true, -1 ], 'never shown back');
		w.tun.remove('vpn');
		eq(JSON.stringify(w.confs), before, 'nothing left behind');
	});
	await t('two clients use different tables', async () => {
		const w = world(base());

		await w.tun.save('a', true, 'client', V());
		await w.tun.save('b', true, 'client', V({ nets: [ 'guest' ] }));
		eq([ w.uci.get('network', 'a').ip4table, w.uci.get('network', 'b').ip4table ], [ '301', '302' ], 'tables');
	});
	await t('site-to-site: LAN zone and port; one way; not a server', async () => {
		const w = world(base());

		await w.tun.save('site', true, 's2s', V({ allowed: [ '198.51.100.7/24' ], port: '51821' }));
		eq([ w.uci.get('firewall', 'zlan').network, w.wg.rule('site').dest_port, w.wg.isServer(w.uci.get('network', 'site')), w.tun.peer('site').allowed_ips ],
			[ [ 'lan', 'site' ], '51821', false, [ '198.51.100.0/24' ] ], 'both ways');
		await w.tun.save('site', false, 's2s', V({ allowed: [ '198.51.100.0/24' ], access: 'out', masq: true }));
		eq([ w.uci.get('firewall', 'zlan').network, w.wg.rule('site'), w.tun.ownZone('site').masq, w.tun.read(w.uci.get('network', 'site')).access ], [ [ 'lan' ], undefined, '1', 'out' ], 'one way');
		eq(w.tun.rules('site').length, 0, 'no routing rules');
	});

	/* single devices, ports and OpenVPN */
	const MAC = '02:00:00:00:00:01';
	const marks = (w) => w.uci.sections('firewall', 'rule').filter((r) => r.target == 'MARK' && r.dest == '*').map((r) => `${r.src} ${(r.src_mac || []).join(',')} ${r.set_xmark} ${r.enabled || ''}`);
	const mrules = (w, ty) => w.uci.sections('network', ty).map((r) => `${r.in || r.mark} ${r.priority} ${r.lookup || r.action}${r.dest ? ` ${r.dest}` : ''}`);

	await t('client: single devices and a port, all left behind nothing', async () => {
		const w = world(base()), before = JSON.stringify(w.confs);

		await w.tun.save('vpn', true, 'client', V({ nets: [], macs: [ MAC ], ports: [ { port: '51413', proto: 'tcp udp', ip: '192.168.1.50', to: '51413' } ] }));
		eq(marks(w), [ `lan ${MAC} 0x1000000/0x1000000 `, `net_guest ${MAC} 0x1000000/0x1000000 `, 'vpn  0x1000000/0x1000000 ' ], 'marks');
		eq(mrules(w, 'rule'), [ '0x1000000/0x1000000 1000 main', '0x1000000/0x1000000 1010 301', '0x1000000/0x1000000 1050 unreachable' ], 'rules');
		const r = w.uci.sections('firewall', 'redirect')[0];
		eq([ r.src, r.src_dport, r.dest, r.dest_ip, r.target, r.proto ], [ 'vpn', '51413', 'lan', '192.168.1.50', 'DNAT', [ 'tcp', 'udp' ] ], 'port');
		eq([ w.uci.get('firewall', 'cortex_vpn_marks').chain, w.tun.read(w.uci.get('network', 'vpn')).macs, w.tun.ofDevice(MAC.toLowerCase()) ], [ 'mangle_prerouting', [ MAC ], [ 'vpn', true ] ], 'read back');
		await w.tun.save('vpn', false, 'client', V({ enabled: false, nets: [], macs: [ MAC ] }));
		eq([ marks(w)[0], w.tun.rules('vpn').length ], [ `lan ${MAC} 0x1000000/0x1000000 0`, 0 ], 'off');
		w.tun.remove('vpn');
		eq(JSON.stringify(w.confs), before, 'nothing left behind');
	});
	await t('client: a tunnel to some subnets stops only those', async () => {
		const w = world(base());

		await w.tun.save('vpn', true, 'client', V({ allowed: [ '198.51.100.7/24' ] }));
		eq([ rules(w, 'rule').slice(-1), w.uci.sections('network', 'rule').slice(-1)[0].dest, rules(w, 'rule6') ], [ [ 'lan 1050 unreachable' ], '198.51.100.0/24', [ 'lan 1000 main' ] ], 'rules');
	});
	const O = (o) => Object.assign({ enabled: true, scope: 'pushed', subnets: [], nets: [], macs: [ MAC ], ports: [], kill: true, dns: 'usual', dns_server: [], dns_domains: [] }, o);
	await t('OpenVPN client: three kinds of traffic', () => {
		const w = world(base()), before = JSON.stringify(w.confs), M = '0x1000000/0x1000000';

		w.ov.saveClient('office', true, O(), '7');
		eq([ w.uci.get('network', 'office').cortex_rev, w.uci.get('network', 'office').cortex_kill ], [ '7', '0' ], 'no kill switch for announced networks');
		eq(w.ov.read(w.uci.get('network', 'office')).kill, true, 'but offered as on for another choice');
		eq([ mrules(w, 'rule'), mrules(w, 'rule6') ], [ [ `${M} 1000 main`, `${M} 1010 301` ], [ `${M} 1000 main`, `${M} 1010 301` ] ], 'announced');
		w.ov.saveClient('office', false, O({ scope: 'own', subnets: [ '10.20.0.0/16' ] }));
		eq(mrules(w, 'rule').slice(-1), [ `${M} 1050 unreachable 10.20.0.0/16` ], 'own subnets');
		w.ov.saveClient('office', false, O({ scope: 'all', kill: false, nets: [ 'guest' ], macs: [] }));
		eq([ mrules(w, 'rule'), mrules(w, 'rule6') ], [ [ 'guest 1000 main', 'guest 1010 301' ], [ 'guest 1000 main', 'guest 1010 301', 'guest 1050 unreachable' ] ], 'everything: IPv6 never passes by');
		eq([ marks(w), w.uci.get('firewall', 'cortex_vpn_marks') ], [ [], undefined ], 'no marks without devices');
		w.ov.removeClient('office');
		eq(JSON.stringify(w.confs), before, 'nothing left behind');
	});
	await t('OpenVPN client: one at a time', () => {
		const w = world(base());

		w.ov.saveClient('a', true, O(), '1');
		w.ov.saveClient('b', true, O({ macs: [ '02:00:00:00:00:02' ] }), '1');
		eq([ w.uci.get('network', 'a').disabled, w.tun.rules('a').length, w.uci.get('network', 'b').ip4table, w.tun.rules('b').length > 0 ], [ '1', 0, '302', true ], 'the first is off');
		eq(marks(w).filter((x) => /0x1000000/.test(x)).every((x) => / 0$/.test(x)), true, 'its marks too');
	});
	await t('OpenVPN client: on/off times', () => {
		const w = world(base());

		w.ov.saveClient('a', true, O({ times: true, times_days: [ '1' ], times_off: '18:00', times_on: '08:00' }), '1');
		w.confs.network.filter((s) => s['.name'] == 'a')[0].disabled = '1';
		w.confs.network.filter((s) => s['.name'] == 'a')[0].cortex_vpn_off = '1';
		eq([ w.ov.read(w.uci.get('network', 'a')).enabled, w.ov.read(w.uci.get('network', 'a')).times.offAt ], [ true, '18:00' ], 'off by its schedule is still on for the user');
	});
	const S = (o) => Object.assign({ enabled: true, transport: 'udp', port: '1194', subnet: '10.8.0.1/24', scope: 'home', dns: [], endpoint: '', upnp: true }, o);
	await t('OpenVPN server: its port follows it, home only or Internet', async () => {
		const w = world(base()), before = JSON.stringify(w.confs);
		const rule = () => { const r = w.ov.rule('srv'); return [ r.src, r.proto, r.dest_port, r.enabled ]; };
		const fwd = () => w.uci.sections('firewall', 'forwarding').map((f) => `${f.src}>${f.dest}`);

		await w.ov.saveServer('srv', true, S());
		eq([ rule(), fwd() ], [ [ 'wan', 'udp', '1194', undefined ], [ 'srv>lan', 'lan>srv' ] ], 'open');
		eq([ w.ov.vPort('1194', 'srv', 'udp'), w.ov.vSubnet('10.8.0.1/24', 'srv') ], [ null, null ], 'its own port and subnet are not taken');
		await w.ov.saveServer('srv', false, S({ port: '443', transport: 'tcp', scope: 'all' }));
		eq([ rule(), fwd() ], [ [ 'wan', 'tcp', '443', undefined ], [ 'srv>lan', 'lan>srv', 'srv>wan' ] ], 'moved');
		await w.ov.saveServer('srv', false, S({ enabled: false }));
		eq([ rule(), fwd() ], [ [ 'wan', 'udp', '1194', '0' ], [ 'srv>lan', 'lan>srv' ] ], 'closed when off');

		const a = await w.ov.savePerson('srv', null, { name: 'Phone', enabled: true, ip: '', ports: [ { port: '8080', proto: 'tcp', to: '80' } ] });
		const b = await w.ov.savePerson('srv', null, { name: 'Laptop', enabled: true, ip: '', ports: [] });
		eq([ /^p_[0-9a-f]{8}$/.test(a), w.uci.get('network', a).cortex_ip, w.uci.get('network', b).cortex_ip ], [ true, '10.8.0.2', '10.8.0.3' ], 'addresses');
		eq([ w.ov.vPersonIp('10.8.0.2', 'srv', b) != null, w.ov.vPersonIp('10.8.0.2', 'srv', a), w.ov.vPersonIp('10.9.0.2', 'srv') != null, w.ov.vPersonIp('10.8.0.1', 'srv') != null ], [ true, null, true, true ], 'address checks');
		await w.ov.saveServer('srv', false, S({ subnet: '10.9.0.1/24' }));
		const r = w.uci.sections('firewall', 'redirect')[0];
		eq([ w.uci.get('network', a).cortex_ip, w.uci.get('network', b).cortex_ip, r.dest_ip, r.dest_port, r.src ], [ '10.9.0.2', '10.9.0.3', '10.9.0.2', '80', 'wan' ], 'another subnet');
		eq([ w.ov.vPort('51820', 'srv', 'udp'), w.ov.vPort('70000', 'srv', 'udp') != null ], [ null, true ], 'ports');
		w.ov.removeServer('srv');
		eq(JSON.stringify(w.confs), before, 'nothing left behind');
	});
	await t('OpenVPN server: subnets in use are refused', async () => {
		const w = world(base());

		eq([ w.ov.vSubnet('192.168.1.5/24'), w.ov.vSubnet('10.8.0.0/24'), w.ov.vSubnet('10.8.0.1/30'), w.ov.vSubnet('10.8.0.1/24', null, [ '10.8.0.9/16' ]) ].every(Boolean), true, 'refused');
		eq([ w.ov.freeSubnet(), w.ov.freeSubnet([ '10.8.0.7/24' ]) ], [ '10.8.0.1/24', '10.8.1.1/24' ], 'suggested');
		await w.ov.saveServer('srv', true, S());
		eq(!!w.wg.clash('10.8.0.1/24'), true, 'WireGuard avoids it too');
		eq([ w.wg.portUsed('1194'), !!w.ov.vPort('1194', null, 'udp') ], [ true, true ], 'and its port');
	});

	await t('UPnP: secure, IPv4 only, and the refusing rule stays last', () => {
		const w = world({ upnpd: [] });

		w.upnp.save({ enabled: true, wan: 'wan', lans: [ 'lan', 'home' ], upnp: true, natpmp: false });
		w.upnp.saveRule(null, { action: 'allow', addr: '', ports: '1024-65535', name: 'High' });
		const s = w.uci.get('upnpd', 'config'), l = w.uci.sections('upnpd', 'perm_rule');

		eq([ s.enabled, s.secure_mode, s.ipv6_disable, s.enable_natpmp, s.internal_iface ], [ '1', '1', '1', '0', 'lan home' ], 'config');
		eq(l.map((r) => `${r.action} ${r.ext_ports} ${r.int_addr}`), [ 'allow 1024-65535 0.0.0.0/0', 'deny 0-65535 0.0.0.0/0' ], 'order');
		eq(w.upnp.rules().length, 1, 'the last rule is not listed');
	});
	await t('UPnP: off unless turned on', () => eq(world({ upnpd: [] }).upnp.read().enabled, false, 'off'));

	const AX = [ 'HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'VHT160', 'HE20', 'HE40', 'HE80', 'HE160' ];
	await t('radio: WiFi 6 modes', () => {
		const { radio } = world(base());

		eq([ radio.famOf(AX), radio.famOf([ 'HT20', 'VHT80' ]), radio.famOf([ 'HT20' ]) ], [ 'HE', 'VHT', 'HT' ], 'family');
		eq([ radio.widths(AX, 'HE80', false), radio.widths(AX, 'HE80', true) ], [ [ '20', '40', '80' ], [ '20', '40', '80', '160' ] ], 'widths');
	});
	await t('160 MHz: offered when only the recorded test is missing, not without radar detection', () => {
		const { chanai } = world(base());
		const w = (reasons) => chanai.caps({ band: '5g', width160: { available: false, reason: reasons[0], reasons } }, { htmodes: AX }, '5g', true).w160;

		eq([ w([ 'not_verified' ]).may, w([ 'no_radar_detection', 'not_verified' ]).may, w([ 'regdb' ]).may ], [ true, false, false ], 'rule');
		eq(w([ 'not_verified' ]).available, false, 'nothing picks it by itself');
	});

	console.log(`${pass} passed, ${fail} failed`);
	process.exit(fail ? 1 : 0);
})();
