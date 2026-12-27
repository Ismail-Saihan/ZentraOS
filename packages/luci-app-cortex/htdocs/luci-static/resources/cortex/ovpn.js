'use strict';
'require baseclass';
'require rpc';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.wg as wg';
'require cortex.wgtun as tun';

/*
 * OpenVPN in Settings > VPN: the staged UCI of a client (an uploaded .ovpn
 * file) and of the server with its people. The file, sign-in, certificates
 * and keys stay on the router (rpc zentra.vpn, /etc/openvpn/zentra). They
 * are stored at once, but used only when the settings are applied; the
 * interface has netifd's protocol "openvpn" (/lib/netifd/proto/openvpn.sh).
 * Who uses a client, its routing rules, zone and open ports: cortex/wgtun.js.
 * Licensed to the public under the Apache License 2.0.
 */

const fn = (method, params, expect) => rpc.declare({ object: 'zentra.vpn', method, params, expect: expect || { '': {} }, reject: true });
const callStatus = fn('status');
const callCheck = fn('check', [ 'text', 'files' ]);
const callStore = fn('store', [ 'iface', 'rev', 'text', 'files', 'user', 'pass', 'keypass' ]);
const callServerKeys = fn('server_keys', [ 'iface', 'port', 'transport' ]);
const callPersonKeys = fn('person_keys', [ 'iface', 'person' ]);
const callPersonFile = fn('person_file', [ 'iface', 'person', 'host', 'port', 'transport' ]);
const callReconnect = fn('reconnect', [ 'iface' ]);

const callDdns = rpc.declare({ object: 'zentra.wan', method: 'ddns_status', expect: { services: [] } });

const PROTO = 'openvpn';
const SCOPE = { all: 'all', pushed: 'pushed', own: 'own' };
const DNS = { usual: 'usual', vpn: 'vpn', domains: 'domains' };
const HOME = 'home';
const RULE = (n) => `Allow-OpenVPN-${n}`;
const PERSON = 'cortex_person';
const peopleType = (n) => `${PROTO}_${n}`;
/* new servers get 10.8.<n>.1/24 */
const subnetAt = (n) => `10.8.${n}.1/24`;
const BITS = [ 16, 29 ];

/* a failed call says a plain sentence; the raw error goes to the console */
const ask = (p) => p.catch((e) => { console.warn(e); throw new Error(_('The router did not answer. Reload this page to try again.')); })
	.then((r) => { if (r?.ok === false) throw new Error(_(r.error)); return r; });

const put = (n) => (k, x) => set.put('network', n, k, x);
const fwPut = (sid, o) => Object.entries(o).forEach(([ k, x ]) => set.put('firewall', sid, k, x));

return baseclass.extend({
	PROTO, SCOPE, DNS, HOME, RULE, subnetAt,

	status: () => set.quiet(callStatus(), {}),

	/* what a connected VPN reaches, from its "a.b.c.d/n" routes, in order of
	   address: { all, nets: [ { net, from, to } ], hosts: [ single addresses ] } */
	reach(routes) {
		const r = (routes || []).map((net) => { const [ ip, bits ] = net.split('/'); return { net, ip, bits: +(bits ?? 32), n: data.netOf(ip, +(bits ?? 32)) }; })
			.filter((x) => x.n != null).sort((a, b) => a.n - b.n);

		return { all: r.some((x) => x.bits == 0), hosts: r.filter((x) => x.bits == 32).map((x) => x.ip),
			nets: r.filter((x) => x.bits < 32).map((x) => ({ net: x.net, from: data.n2ip(x.n), to: data.n2ip(x.n + 2 ** (32 - x.bits) - 1) })) };
	},
	/* this router's Dynamic DNS names */
	ddns: () => set.quiet(callDdns(), []).then((l) => l.filter((x) => x.enabled && x.host).map((x) => x.host)),
	check: (text, files) => ask(callCheck(text, files || {})),
	/* keeps what o leaves out from the revision the page shows, applied or not */
	store: (n, o) => ask(callStore(n, uci.get('network', n, 'cortex_rev') || '', o.text || '', o.files || {}, o.user || '', o.pass || '', o.keypass || '')).then((r) => r.rev),
	reconnect: (n) => ask(callReconnect(n)),
	/* with the server's saved port and protocol, which may not be applied yet */
	personFile: (n, person, host) => ask(callPersonFile(n, person, host, String(uci.get('network', n, 'cortex_port') || ''), uci.get('network', n, 'cortex_transport') || '')).then((r) => r.text),

	/* what status() tells about interface n; its file and sign-in are those of
	   the saved settings, also when these are not applied yet */
	state(st, n) {
		return Object.assign({}, st?.vpns?.[n], st?.waiting?.[n]?.[uci.get('network', n, 'cortex_rev')]);
	},

	all: () => uci.sections('network', 'interface').filter((s) => s.proto == PROTO),
	servers() { return this.all().filter((s) => s.cortex_role == 'server'); },
	clients() { return this.all().filter((s) => s.cortex_role != 'server'); },
	people: (n) => uci.sections('network', peopleType(n)),

	/* ------------------------------------------------------- client */

	read(s) {
		const n = s['.name'];

		return {
			enabled: tun.enabled(s), scope: s.cortex_scope || SCOPE.pushed, subnets: L.toArray(s.cortex_subnets),
			nets: L.toArray(s.cortex_vpn_nets), macs: L.toArray(s.cortex_vpn_macs), ports: tun.ports(n), /* does not apply to announced networks: on again when that changes */ kill: s.cortex_kill == '1' || s.cortex_scope == SCOPE.pushed,
			keep: s.cortex_keep == '1', dns: s.cortex_dns_mode || DNS.usual, dns_server: L.toArray(s.cortex_dns_server), dns_domains: L.toArray(s.cortex_dns_domains), times: tun.times(s)
		};
	},

	/* the other OpenVPN client that is on: one at a time keeps the router fast */
	other(n) { return this.clients().filter((s) => s['.name'] != n && tun.enabled(s))[0]; },

	turnOff(n) {
		put(n)('disabled', '1');
		put(n)('cortex_vpn_off', null);
		tun.dropRules(n);
		tun.marks(n).forEach((r) => set.put('firewall', r['.name'], 'enabled', '0'));
	},

	/* stage client n; rev: store()'s answer when its file or sign-in changed */
	saveClient(n, creating, v, rev) {
		const p = put(n), all = v.scope == SCOPE.all, own = v.scope == SCOPE.own;

		if (creating) {
			uci.add('network', 'interface', n);
			p('proto', PROTO);
			p('cortex_role', 'client');
		}
		if (v.enabled && this.other(n)) this.turnOff(this.other(n)['.name']);

		const table = uci.get('network', n, 'ip4table') || tun.freeTable(n);

		if (rev) p('cortex_rev', rev);
		p('disabled', v.enabled ? null : '1');
		p('ip4table', table);
		p('ip6table', table);
		p('cortex_scope', v.scope);
		p('cortex_subnets', own ? v.subnets : null);
		p('cortex_dns_mode', v.dns);
		p('cortex_dns_server', v.dns == DNS.usual ? null : v.dns_server);
		p('cortex_dns_domains', v.dns == DNS.domains ? v.dns_domains : null);
		p('cortex_vpn_nets', v.nets);
		p('cortex_vpn_macs', v.macs);
		p('cortex_keep', v.keep ? '1' : null);
		p('cortex_kill', v.kill && v.scope != SCOPE.pushed ? '1' : '0');
		tun.putTimes(n, v);

		tun.putZone(n, v.macs.length ? v.nets.concat(set.lans().map((x) => x['.name'])) : v.nets, true, true);
		tun.putMarks(n, table, v.macs, v.ports, v.enabled);
		tun.dropRules(n);
		if (v.enabled)
			tun.addRules(n, v.nets, v.macs.length || v.ports.length, table, { v6: true, stop6: all, kill: !v.kill ? false : all ? true : own ? v.subnets : false });
	},

	removeClient(n) {
		tun.dropRules(n);
		tun.dropMarks(n);
		tun.dropZone(n);
		uci.remove('network', n);
	},

	/* ------------------------------------------------------- server */

	readServer(s) {
		return { enabled: s.disabled != '1', transport: s.cortex_transport || 'udp', port: s.cortex_port || '', subnet: s.cortex_subnet || '', scope: s.cortex_scope || HOME,
			dns: L.toArray(s.cortex_dns), endpoint: s.cortex_endpoint || '', upnp: s.cortex_upnp != '0' };
	},

	/* error text for a server's subnet; taken: subnets known from elsewhere */
	vSubnet(v, n, taken) {
		const e = set.vCidr(v);

		if (e) return e;

		const bits = +v.split('/')[1], r = wg.range(v);

		if (bits < BITS[0] || bits > BITS[1]) return _('Choose a size from /%d to /%d.').format(BITS[0], BITS[1]);
		if (data.ip2n(v.split('/')[0]) == r[0]) return _('This is the subnet\'s own address. Use the next one, such as %s.').format(`${data.n2ip(r[0] + 1)}/${bits}`);

		return wg.clash(v, n) || ((taken || []).some((x) => { const o = wg.range(x); return o && o[1] < 2 ** 31 && r[0] < o[0] + o[1] && o[0] < r[0] + r[1]; })
			? _('This subnet is already in use by another connection.') : null);
	},

	freeSubnet(taken) {
		for (let i = 0; i < 255; i++)
			if (!this.vSubnet(subnetAt(i), null, taken)) return subnetAt(i);

		return '';
	},

	vPort(v, n, transport) {
		return set.vPort(v, true) || (/^\d+$/.test(v) ? null : _('Enter one port.')) ||
			(this.servers().some((s) => s['.name'] != n && s.cortex_port == v) || (transport != 'tcp' && wg.portUsed(v, n)) ? _('Another VPN server uses this port.') : null);
	},

	freeName: (p) => set.nextIfName(p),

	/* the firewall of a server: people reach the router and the LAN, with
	   "all" also the Internet; its port is open while it is on */
	putServerZone(n, v) {
		let z = tun.ownZone(n)?.['.name'];

		if (!z) z = uci.add('firewall', 'zone');
		fwPut(z, { name: n, network: [ n ], input: 'ACCEPT', output: 'ACCEPT', forward: 'REJECT', mtu_fix: '1' });

		const want = [ [ n, 'lan' ], [ 'lan', n ] ].concat(v.scope == SCOPE.all ? [ [ n, set.WAN_ZONE ] ] : []);
		const have = uci.sections('firewall', 'forwarding').filter((f) => f.src == n || f.dest == n);
		const is = (f, w) => f.src == w[0] && f.dest == w[1];

		have.filter((f) => !want.some((w) => is(f, w))).forEach((f) => uci.remove('firewall', f['.name']));
		want.filter((w) => !have.some((f) => is(f, w))).forEach(([ src, dest ]) => fwPut(uci.add('firewall', 'forwarding'), { src, dest }));

		const r = this.rule(n)?.['.name'] || uci.add('firewall', 'rule');

		fwPut(r, { name: RULE(n), src: set.WAN_ZONE, proto: v.transport, dest_port: String(v.port), target: 'ACCEPT', enabled: v.enabled ? null : '0' });
	},

	rule: (n) => uci.sections('firewall', 'rule').filter((r) => r.name == RULE(n))[0],

	async saveServer(n, creating, v) {
		await ask(callServerKeys(n, v.enabled ? String(v.port) : '', v.transport));

		const p = put(n);
		const old = creating ? null : this.readServer(uci.get('network', n));

		if (creating) {
			uci.add('network', 'interface', n);
			p('proto', PROTO);
			p('cortex_role', 'server');
		}
		p('disabled', v.enabled ? null : '1');
		p('cortex_transport', v.transport);
		p('cortex_port', String(v.port));
		p('cortex_subnet', v.subnet);
		p('cortex_scope', v.scope);
		p('cortex_dns', v.dns);
		p('cortex_endpoint', v.endpoint);
		p('cortex_upnp', v.upnp ? null : '0');

		/* another subnet: people keep their place in it, as far as it fits */
		if (old && old.subnet != v.subnet)
			this.people(n).forEach((x) => { set.put('network', x['.name'], 'cortex_ip', null); });
		if (old && old.subnet != v.subnet)
			this.people(n).forEach((x) => { const ip = this.nextIp(n); set.put('network', x['.name'], 'cortex_ip', ip); this.putPersonPorts(n, x['.name'], ip, this.personPorts(x['.name']), x.disabled != '1'); });

		this.putServerZone(n, v);
	},

	removeServer(n) {
		this.people(n).forEach((p) => this.removePerson(p['.name']));
		if (this.rule(n)) uci.remove('firewall', this.rule(n)['.name']);
		tun.dropZone(n);
		uci.remove('network', n);
	},

	/* ------------------------------------------------------- people */

	/* a free address of server n for a person, or null */
	nextIp(n) {
		const cidr = uci.get('network', n, 'cortex_subnet') || '', r = wg.range(cidr);
		const used = this.people(n).map((p) => p.cortex_ip).concat(cidr.split('/')[0]);

		for (let i = r ? r[0] + 1 : 0; r && i < r[0] + r[1] - 1; i++)
			if (used.indexOf(data.n2ip(i)) < 0) return data.n2ip(i);

		return null;
	},

	vPersonIp(v, n, sid) {
		const cidr = uci.get('network', n, 'cortex_subnet') || '', r = wg.range(cidr), i = data.IP4.test(v) ? data.ip2n(v) : null;

		if (i == null || !r || i <= r[0] || i >= r[0] + r[1] - 1) return _('Enter a free address in the server\'s subnet.');

		return v == cidr.split('/')[0] || this.people(n).some((p) => p['.name'] != sid && p.cortex_ip == v) ? _('This address is already in use.') : null;
	},

	personPorts: (sid) => uci.sections('firewall', 'redirect').filter((r) => r[PERSON] == sid)
		.map((r) => ({ port: r.src_dport, proto: L.toArray(r.proto).join(' '), ip: r.dest_ip, to: r.dest_port || r.src_dport })),

	/* ports of the Internet connection that go to a person of server n */
	putPersonPorts(n, sid, ip, ports, enabled) {
		uci.sections('firewall', 'redirect').filter((r) => r[PERSON] == sid).forEach((r) => uci.remove('firewall', r['.name']));
		ports.forEach((p) => fwPut(uci.add('firewall', 'redirect'), { [PERSON]: sid, name: `VPN ${n}: ${p.port}`, src: set.WAN_ZONE, src_dport: p.port, proto: p.proto.split(' '),
			dest: n, dest_ip: ip, dest_port: p.to != p.port ? p.to : null, family: 'ipv4', target: 'DNAT', reflection: '0', enabled: enabled ? null : '0' }));
	},

	/* -> the person's id; its certificate is made on the router, once */
	async savePerson(n, p, v) {
		const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
		const sid = p?.['.name'] || `p_${hex()}`;
		const ip = v.ip || this.nextIp(n);

		if (!ip) throw new Error(_('The server\'s subnet has no free address.'));
		await ask(callPersonKeys(n, sid));
		if (!p) uci.add('network', peopleType(n), sid);
		set.put('network', sid, 'description', v.name);
		set.put('network', sid, 'cortex_ip', ip);
		set.put('network', sid, 'disabled', v.enabled ? null : '1');
		this.putPersonPorts(n, sid, ip, v.ports, v.enabled);

		return sid;
	},

	removePerson(sid) {
		uci.sections('firewall', 'redirect').filter((r) => r[PERSON] == sid).forEach((r) => uci.remove('firewall', r['.name']));
		uci.remove('network', sid);
	}
});
