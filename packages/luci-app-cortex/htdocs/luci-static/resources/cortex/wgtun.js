'use strict';
'require baseclass';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.wg as wg';

/*
 * WireGuard tunnels this router dials (Settings > VPN: VPN Client and
 * Site-to-Site): the .conf import and the staged UCI of a tunnel.
 *
 * VPN Client: the peer's routes go to a table of their own (ip4table,
 * ip6table) and routing rules send the chosen networks there, so the router
 * itself and every other network stay on the Internet connection:
 *   1000  local networks and other known subnets as before
 *   1010  the tunnel's table
 *   1050  nothing else (kill switch; always for IPv6 when the tunnel has none)
 * They come before the rules of WAN Mode (2000 up).
 * Single devices are told by their MAC address: a firewall rule sets the
 * VPN's mark bit on their packets, and the same routing rules apply to that
 * mark. Ports opened through the VPN are port forwards from its zone; the
 * mark keeps their answers in the VPN (/usr/share/cortex/vpn-marks.nft).
 * cortex/ovpn.js uses the same rules for OpenVPN.
 * Site-to-Site: the remote subnets are ordinary routes.
 * Licensed to the public under the Apache License 2.0.
 */

const TABLE = 301;
const PRIO = { local: '1000', table: '1010', stop: '1050' };
const ALL = [ '0.0.0.0/0', '::/0' ];
/* the first mark bit; WAN Mode has the eight below it (cortex.multiwan) */
const MARK0 = 24, MARKS = 7;
const MARKS_FILE = '/usr/share/cortex/vpn-marks.nft', MARKS_SID = 'cortex_vpn_marks';
const ACCESS = { both: 'both', out: 'out' };
const KEEPALIVE = '25';

const list = (v) => L.toArray(v);
const cidr4 = (v) => { const m = /^([0-9.]+)(?:\/([0-9]{1,2}))?$/.exec(v); return !!m && data.IP4.test(m[1]) && (m[2] == null || +m[2] <= 32); };
const cidr6 = (v) => { const m = /^([0-9A-Fa-f:.]+)(?:\/([0-9]{1,3}))?$/.exec(v); return !!m && data.isIp6(m[1]) && (m[2] == null || +m[2] <= 128); };
const isCidr = (v) => cidr4(v) || cidr6(v);
const isHost = (v) => data.isIp(v) || (/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(v) && v.length <= 253 && !/^[0-9.]+$/.test(v));
const isPort = (v) => /^[0-9]{1,5}$/.test(v) && +v >= 1 && +v <= 65535;
const has6 = (l) => l.some((a) => a.indexOf(':') >= 0);

/* "host:port" or "[2001:db8::1]:port" -> [ host, port ] or null */
function endpoint(v) {
	const m = /^\[([0-9A-Fa-f:.]+)\]:([0-9]+)$/.exec(v) || /^([^:\s]+):([0-9]+)$/.exec(v);

	return m && isHost(m[1]) && isPort(m[2]) ? [ m[1], m[2] ] : null;
}

/* a keepalive from a file: seconds, or "off" */
const alive = (v) => v == 'off' ? '0' : v;

/* the names of keys this page has no use for; the shell commands never run */
const SKIP = [ 'dns', 'table', 'preup', 'postup', 'predown', 'postdown', 'saveconfig', 'fwmark' ];
/* AmneziaWG's own keys */
const AMNEZIA = /^(jc|jmin|jmax|[sh][1-4]|i[1-5])$/;

return baseclass.extend({
	TABLE, PRIO, ALL, ACCESS, KEEPALIVE, isCidr, isHost, isPort, endpoint,

	/*
	 * A WireGuard .conf file -> { v, skipped } (v: values as read() gives
	 * them; skipped: names of settings that are not used), or { error }.
	 */
	parse(text) {
		const v = { key: '', addresses: [], mtu: '', port: '', pub: '', psk: '', allowed: [], host: '', hport: '', keepalive: '' };
		const skipped = [];
		const no = (error) => ({ error });
		let sect = null, peers = 0;

		if (String(text || '').length > 65536)
			return no(_('This file is too large for a WireGuard configuration.'));

		for (const raw of String(text || '').replace(/^\ufeff/, '').split(/\r?\n/)) {
			const l = raw.replace(/[#;].*$/, '').trim();
			let m;

			if (!l) continue;
			if ((m = /^\[([A-Za-z]+)\]$/.exec(l))) {
				sect = m[1].toLowerCase();
				if (sect == 'peer' && ++peers > 1)
					return no(_('This file has several peers. A tunnel here connects to one: remove the others from the file.'));
				if (sect != 'peer' && sect != 'interface')
					return no(_('This is not a WireGuard configuration.'));
				continue;
			}

			m = /^([A-Za-z0-9]+)\s*=\s*(.*)$/.exec(l);
			if (!m || !sect)
				return no(_('This is not a WireGuard configuration.'));

			const k = m[1].toLowerCase(), x = m[2].trim();
			const items = data.splitList(x);
			const bad = () => no(_('%s has a value that is not valid.').format(m[1]));

			if (sect == 'interface') {
				if (AMNEZIA.test(k))
					return no(_('This file is for a modified WireGuard (AmneziaWG), which this router does not support.'));
				if (k == 'privatekey') { if (!wg.KEY.test(x)) return bad(); v.key = x; }
				else if (k == 'address') { if (!items.length || !items.every(isCidr)) return bad(); v.addresses.push(...items); }
				else if (k == 'mtu') { if (set.vMtu(x)) return bad(); v.mtu = x; }
				else if (k == 'listenport') { if (!isPort(x)) return bad(); v.port = x; }
				else if (SKIP.indexOf(k) >= 0) skipped.push(m[1]);
				else return no(_('%s is not a WireGuard setting this page knows.').format(m[1]));
			}
			else {
				if (k == 'publickey') { if (!wg.KEY.test(x)) return bad(); v.pub = x; }
				else if (k == 'presharedkey') { if (!wg.KEY.test(x)) return bad(); v.psk = x; }
				else if (k == 'allowedips') { if (!items.every(isCidr)) return bad(); v.allowed.push(...items); }
				else if (k == 'endpoint') { const e = endpoint(x); if (!e) return bad(); [ v.host, v.hport ] = e; }
				else if (k == 'persistentkeepalive') { if (x != 'off' && !(/^[0-9]{1,5}$/.test(x) && +x <= 65535)) return bad(); v.keepalive = alive(x); }
				else return no(_('%s is not a WireGuard setting this page knows.').format(m[1]));
			}
		}

		if (!v.key) return no(_('The file has no private key.'));
		if (!v.addresses.length) return no(_('The file has no address for this router.'));
		if (!v.pub) return no(_('The file has no peer with a public key.'));
		if (!v.allowed.length) return no(_('The file does not say which addresses go through the tunnel (AllowedIPs).'));

		return { v, skipped: Array.from(new Set(skipped)) };
	},

	peer: (n) => wg.peers(n)[0] || {},

	/* 'client' (all traffic of the chosen networks) or 's2s' (remote subnets);
	   a tunnel made elsewhere is told by its peer's routes */
	role(s) {
		return s.cortex_role || (list(this.peer(s['.name']).allowed_ips).some((a) => ALL.indexOf(a) >= 0) ? 'client' : 's2s');
	},

	/* the values of tunnel s; keys: only whether they are there */
	read(s) {
		const n = s['.name'], p = this.peer(n);
		const z = set.zoneOf(n);

		return {
			enabled: this.enabled(s), addresses: list(s.addresses), mtu: s.mtu || '', port: s.listen_port || '',
			has_key: !!s.private_key, has_psk: !!p.preshared_key,
			pub: p.public_key || '', allowed: list(p.allowed_ips), host: p.endpoint_host || '', hport: p.endpoint_port || '',
			keepalive: p.persistent_keepalive || '',
			nets: list(s.cortex_vpn_nets), macs: list(s.cortex_vpn_macs), ports: this.ports(n), times: this.times(s), kill: s.cortex_kill != '0',
			access: z && z.name != n ? ACCESS.both : ACCESS.out, masq: z?.masq == '1'
		};
	},

	/* the networks a VPN client can serve: the local ones and the VPN servers' */
	nets: () => set.lans().map((s) => s['.name']).concat(wg.servers().map((s) => s['.name'])),

	/* turned on by the user; its schedule may keep it off right now */
	enabled: (s) => s.disabled != '1' || s.cortex_vpn_off == '1',

	/* on/off times (zentra-ovpn schedule) */
	times: (s) => ({ on: s.cortex_times == '1', days: s.cortex_time_days, offAt: s.cortex_time_off, onAt: s.cortex_time_on }),

	putTimes(n, v) {
		const put = (k, x) => set.put('network', n, k, x);

		put('cortex_times', v.times ? '1' : null);
		put('cortex_time_days', v.times ? v.times_days : null);
		put('cortex_time_off', v.times ? v.times_off : null);
		put('cortex_time_on', v.times ? v.times_on : null);
		/* the schedule looks at the clock again after every change */
		put('cortex_vpn_off', null);
	},

	freeTable(skip) {
		const taken = uci.sections('network', 'interface').filter((s) => s['.name'] != skip).map((s) => +s.ip4table);
		let t = TABLE;

		while (taken.indexOf(t) >= 0) t++;

		return String(t);
	},

	/* the routing rules this module made for tunnel n */
	rules: (n) => [ 'rule', 'rule6' ].flatMap((t) => uci.sections('network', t)).filter((r) => r.cortex_vpn == n),

	dropRules(n) {
		this.rules(n).forEach((r) => uci.remove('network', r['.name']));
	},

	/*
	 * nets: interfaces; mark: also what carries the VPN's mark; o.v6: the
	 * table has IPv6 routes; o.kill: true (everything) or the subnets that
	 * are stopped when the table has no route; o.stop6: stop all IPv6
	 */
	addRules(n, nets, mark, table, o) {
		const add = (type, sel, x) => {
			const r = uci.add('network', type);

			Object.entries(Object.assign({ cortex_vpn: n }, sel, x)).forEach(([ k, y ]) => uci.set('network', r, k, y));
		};

		nets.map((x) => ({ in: x })).concat(mark ? [ { mark: `${this.mark(table)}/${this.mark(table)}` } ] : []).forEach((sel) => [ 'rule', 'rule6' ].forEach((type) => {
			const six = type == 'rule6';

			add(type, sel, { priority: PRIO.local, lookup: 'main', suppress_prefixlength: '0' });
			if (!six || o.v6) add(type, sel, { priority: PRIO.table, lookup: table });
			if (six ? o.stop6 : o.kill === true) add(type, sel, { priority: PRIO.stop, action: 'unreachable' });
			if (!six && Array.isArray(o.kill))
				o.kill.forEach((dest) => add(type, sel, { priority: PRIO.stop, dest, action: 'unreachable' }));
		}));
	},

	/* the mark bit of the VPN with this table, or null when all are taken */
	mark(table) {
		const i = +table - TABLE;

		return i >= 0 && i < MARKS ? `0x${(2 ** (MARK0 + i)).toString(16)}` : null;
	},

	/* the firewall sections of VPN n's devices and ports */
	marks: (n) => [ 'rule', 'redirect' ].flatMap((t) => uci.sections('firewall', t)).filter((r) => n ? r.cortex_vpn == n : !!r.cortex_vpn),

	/* ports opened through VPN n: [ { port, proto, ip, to } ] */
	ports: (n) => uci.sections('firewall', 'redirect').filter((r) => r.cortex_vpn == n)
		.map((r) => ({ port: r.src_dport || '', proto: L.toArray(r.proto).join(' ') || 'tcp udp', ip: r.dest_ip || '', to: r.dest_port || r.src_dport || '' })),

	/* the local zones, where devices are */
	zones: () => Array.from(new Set(set.lans().map((s) => set.zoneOf(s['.name'])?.name).filter(Boolean))),

	/* the zone of the network that has address ip */
	zoneAt(ip) {
		const s = set.lans().filter((x) => { const r = wg.range(set.subnet(x)), i = data.ip2n(ip); return r && i >= r[0] && i < r[0] + r[1]; })[0];

		return s ? set.zoneOf(s['.name'])?.name : null;
	},

	/* stage the marks of VPN n: macs (devices that use it) and ports */
	putMarks(n, table, macs, ports, enabled) {
		const bit = this.mark(table);
		const add = (type, o) => {
			const sid = uci.add('firewall', type);

			Object.entries(Object.assign({ cortex_vpn: n }, o, enabled ? {} : { enabled: '0' })).forEach(([ k, x ]) => uci.set('firewall', sid, k, x));
		};
		/* dest '*': fw4 then marks before the route is chosen, not after */
		const rule = (o) => add('rule', Object.assign({ name: `VPN-${n}`, dest: '*', proto: 'all', family: 'any', target: 'MARK', set_xmark: `${bit}/${bit}` }, o));

		if ((macs.length || ports.length) && !bit)
			throw new Error(_('Single devices and open ports work with up to %d VPNs. Remove one first.').format(MARKS));

		this.marks(n).forEach((r) => uci.remove('firewall', r['.name']));
		if (macs.length) this.zones().forEach((src) => rule({ src, src_mac: macs }));
		if (ports.length) rule({ src: n });
		ports.forEach((p) => add('redirect', Object.assign({ name: `VPN ${n}: ${p.port}`, src: n, src_dport: p.port, proto: p.proto.split(' '), dest: this.zoneAt(p.ip) || 'lan', dest_ip: p.ip,
			family: 'ipv4', target: 'DNAT', reflection: '0' }, p.to && p.to != p.port ? { dest_port: p.to } : {})));

		this.putInclude();
	},

	/* the rules behind the marks, only while something uses them */
	putInclude() {
		const have = uci.get('firewall', MARKS_SID);

		if (!this.marks().length) { if (have) uci.remove('firewall', MARKS_SID); return; }
		if (!have) uci.add('firewall', 'include', MARKS_SID);
		Object.entries({ type: 'nftables', path: MARKS_FILE, position: 'chain-append', chain: 'mangle_prerouting' }).forEach(([ k, x ]) => set.put('firewall', MARKS_SID, k, x));
	},

	/* devices to choose from: [ { mac, ip, name } ]; keep: MACs that stay in the list */
	devices(snap, keep) {
		const out = new Map();

		(snap?.clients || []).filter((c) => !c.gateway && data.MAC.test(c.mac || '')).forEach((c) => out.set(c.mac.toUpperCase(), { mac: c.mac.toUpperCase(), ip: c.ip || '', name: c.display || c.name || c.mac }));
		(keep || []).filter((m) => !out.has(m.toUpperCase())).forEach((m) => out.set(m.toUpperCase(), { mac: m.toUpperCase(), ip: '', name: m }));

		return Array.from(out.values()).sort((a, b) => a.name.localeCompare(b.name));
	},

	/* the VPN a device uses, for its panel: [ name, on ] or null */
	ofDevice(mac) {
		const s = uci.sections('network', 'interface').filter((x) => x.cortex_role == 'client' && list(x.cortex_vpn_macs).some((m) => m.toUpperCase() == String(mac).toUpperCase()))
			.sort((a, b) => (a.disabled == '1') - (b.disabled == '1'))[0];

		return s ? [ s['.name'], s.disabled != '1' ] : null;
	},

	/* the tunnel's own firewall zone and who may enter it */
	ownZone: (n) => uci.sections('firewall', 'zone').filter((z) => z.name == n)[0],

	dropZone(n) {
		const z = this.ownZone(n);

		if (!z) return;
		uci.sections('firewall', 'forwarding').filter((f) => f.src == n || f.dest == n).forEach((f) => uci.remove('firewall', f['.name']));
		uci.remove('firewall', z['.name']);
	},

	leaveZones(n) {
		set.zonesOf(n).filter((z) => z.name != n).forEach((z) => set.put('firewall', z['.name'], 'network', list(z.network).filter((x) => x != n)));
	},

	/* from: networks whose zones may send into the tunnel */
	putZone(n, from, masq, v6) {
		let sid = this.ownZone(n)?.['.name'];

		this.leaveZones(n);
		if (!sid) {
			sid = uci.add('firewall', 'zone');
			uci.set('firewall', sid, 'name', n);
		}

		const put = (k, x) => set.put('firewall', sid, k, x);

		put('network', [ n ]);
		put('input', 'REJECT');
		put('output', 'ACCEPT');
		put('forward', 'REJECT');
		put('masq', masq ? '1' : null);
		put('masq6', masq && v6 ? '1' : null);
		put('mtu_fix', '1');

		const want = Array.from(new Set(from.map((x) => set.zoneOf(x)?.name).filter((x) => x && x != n)));
		const have = uci.sections('firewall', 'forwarding').filter((f) => f.dest == n);

		have.filter((f) => want.indexOf(f.src) < 0).forEach((f) => uci.remove('firewall', f['.name']));
		want.filter((x) => !have.some((f) => f.src == x)).forEach((x) => {
			const f = uci.add('firewall', 'forwarding');

			uci.set('firewall', f, 'src', x);
			uci.set('firewall', f, 'dest', n);
		});
	},

	/* the WAN rule of a tunnel that also listens */
	putPort(n, port) {
		const r = wg.rule(n);

		set.put('network', n, 'listen_port', port);
		if (!port) { if (r) uci.remove('firewall', r['.name']); return; }

		const sid = r ? r['.name'] : uci.add('firewall', 'rule');

		Object.entries({ name: wg.RULE(n), src: set.WAN_ZONE, proto: 'udp', dest_port: String(port), target: 'ACCEPT' })
			.forEach(([ k, x ]) => set.put('firewall', sid, k, x));
	},

	/*
	 * Stage tunnel n (creating: a new one). role: 'client' or 's2s'; v: the
	 * values of read(), with key and psk (empty: keep the saved one; dropPsk
	 * removes it). A new tunnel without a key gets one from the router.
	 * -> Promise of the public key the router made, or null
	 */
	async save(n, creating, role, v) {
		const made = creating && !v.key ? await wg.keys() : null;
		const put = (k, x) => set.put('network', n, k, x);
		const v6 = has6(v.addresses);
		const client = role == 'client';

		if (creating) {
			uci.add('network', 'interface', n);
			put('proto', wg.PROTO);
		}

		put('cortex_role', role);
		put('disabled', v.enabled ? null : '1');
		if (made || v.key) put('private_key', made ? made.priv : v.key);
		put('addresses', v.addresses);
		put('mtu', v.mtu);

		let p = this.peer(n)['.name'];
		if (!p) p = wg.addPeer(n);
		const pput = (k, x) => set.put('network', p, k, x);

		pput('public_key', v.pub);
		if (v.psk || v.dropPsk) pput('preshared_key', v.psk || null);
		pput('allowed_ips', v.allowed.map((a) => cidr4(a) ? wg.net(a) : a));
		pput('endpoint_host', v.host);
		pput('endpoint_port', v.host ? v.hport || String(wg.PORT) : null);
		pput('persistent_keepalive', +v.keepalive ? v.keepalive : null);
		pput('route_allowed_ips', '1');

		this.dropRules(n);

		this.putTimes(n, client ? v : {});

		if (client) {
			const table = uci.get('network', n, 'ip4table') || this.freeTable(n);

			put('ip4table', table);
			put('ip6table', table);
			put('cortex_vpn_nets', v.nets);
			put('cortex_kill', v.kill ? '1' : '0');
			this.putPort(n, null);
			this.putZone(n, v.macs?.length ? v.nets.concat(set.lans().map((x) => x['.name'])) : v.nets, true, v6);
			const macs = v.macs || [], ports = v.ports || [];
			/* a tunnel to some subnets only stops those when it is down */
			const some = !v.allowed.some((a) => ALL.indexOf(a) >= 0);

			put('cortex_vpn_macs', macs);
			this.putMarks(n, table, macs, ports, v.enabled);
			if (v.enabled)
				this.addRules(n, v.nets, macs.length || ports.length, table, { v6: v6 && has6(v.allowed), stop6: !some && (v.kill || !(v6 && has6(v.allowed))),
					kill: v.kill && some ? v.allowed.filter(cidr4).map((a) => wg.net(a)) : v.kill });
		}
		else {
			[ 'ip4table', 'ip6table', 'cortex_vpn_nets', 'cortex_vpn_macs', 'cortex_kill' ].forEach((k) => put(k, null));
			this.putPort(n, v.port);
			if (v.access == ACCESS.both) {
				const lan = set.zoneOf('lan');

				this.dropZone(n);
				if (lan && list(lan.network).indexOf(n) < 0) {
					this.leaveZones(n);
					set.put('firewall', lan['.name'], 'network', list(lan.network).concat([ n ]));
				}
			}
			else
				this.putZone(n, [ 'lan' ], v.masq, v6);
		}

		return made?.pub || null;
	},

	/* what every kind of VPN leaves behind in network and firewall */
	dropMarks(n) {
		this.marks(n).forEach((r) => uci.remove('firewall', r['.name']));
		this.putInclude();
	},

	remove(n) {
		this.dropRules(n);
		this.dropMarks(n);
		this.dropZone(n);
		/* peers, the interface, its WAN rule and zone memberships */
		wg.removeServer(n);
	},

	/* a new tunnel's name is its zone's name too */
	vName: (v) => set.vNewNet(v) || (v.length > set.ZONE_NAME_MAX ? _('Use at most %d characters.').format(set.ZONE_NAME_MAX) : null) ||
		(uci.sections('firewall', 'zone').some((z) => z.name == v) ? _('This name is already in use.') : null)
});
