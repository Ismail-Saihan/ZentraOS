'use strict';
'require view';
'require dom';
'require uci';
'require rpc';
'require cortex.set as set';
'require cortex.data as data';
'require cortex.ui as cui';

/*
 * Settings > Networks > DHCP & DNS: fixed addresses, the leases in use,
 * local DNS names, and how the router's DNS server (dnsmasq) resolves.
 * Address ranges and options per network are in the network's own editor.
 *
 * Two others write to the same section: Encrypted DNS (/etc/init.d/cortex-doh
 * and https-dns-proxy) adds servers of its own, the content filter a list
 * file. Their entries are kept as they are and not shown as the user's, and
 * while Encrypted DNS is on it alone decides the upstream servers.
 * Licensed to the public under the Apache License 2.0.
 */

/* the router tries the servers before they are saved: { ok, error } */
const callCheck = rpc.declare({ object: 'zentra.net', method: 'check', params: [ 'options', 'servers' ], expect: { '': {} }, reject: true });

/* the entries of the encrypted DNS service: its local listeners and the names it blocks so that devices use this router */
const DOH_ENTRY = /^127\.0\.0\.1#50[5-9][0-9]$|^\/(mask\.icloud\.com|mask-h2\.icloud\.com|use-application-dns\.net)\/$/;
const CACHE_DEFAULT = 1000, CACHE_MAX = 10000;

/* a DNS name of one or more labels */
const isName = (v) => String(v || '').length <= 253 && String(v || '').split('.').every((l) => /^[a-zA-Z0-9_]([a-zA-Z0-9_-]{0,61}[a-zA-Z0-9_])?$/.test(l));
/* an address, with #port if wanted */
const isServer = (v) => { const [ ip, port, more ] = String(v).split('#'); return data.isIp(ip) && more == null && (port == null || (/^[0-9]{1,5}$/.test(port) && +port >= 1 && +port <= 65535)); };
const rows = (t) => String(t || '').split('\n').map((l) => l.trim()).filter(Boolean);
const macs = (h) => L.toArray(h?.mac).map((m) => m.toUpperCase());

/* the server list of the DNS section: { doh: [ entries ], up: [ servers ], fwd: [ "domain server" ], other: [ entries this page does not know ] } */
function readServers(list) {
	const out = { doh: [], up: [], fwd: [], other: [] };

	L.toArray(list).forEach((e) => {
		const m = /^\/([^/]+)\/([^/]*)$/.exec(e);

		if (DOH_ENTRY.test(e)) out.doh.push(e);
		else if (isServer(e)) out.up.push(e);
		else if (m && isName(m[1]) && isServer(m[2])) out.fwd.push(`${m[1]} ${m[2]}`);
		else out.other.push(e);
	});

	return out;
}

const writeServers = (s) => [].concat(s.doh, s.other, s.up, s.fwd.map((l) => { const [ d, ip ] = l.split(/\s+/); return `/${d}/${ip}`; }));

/* a "domain server" line: what is wrong with it, or null */
function fwdError(l) {
	const p = l.split(/\s+/);

	return p.length == 2 && isName(p[0]) && isServer(p[1]) ? null : _('"%s" is not a domain and a server address.').format(l);
}

const area = (f, key, label, value, o) => {
	const t = E('textarea', { 'class': 'cbi-input-textarea', 'rows': 3, 'spellcheck': 'false', 'aria-label': label, 'placeholder': o.placeholder || '', 'input': () => f.changed() }, [ value ]);

	return f.add(Object.assign({ key, ctl: t, get: () => t.value.trim() }, o), label);
};

return view.extend({
	/* pure, for the host tests */
	readServers, writeServers, fwdError, isName, isServer,

	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'dhcp', 'network', 'firewall' ]), set.loadOpt([ 'cortex', 'https-dns-proxy' ]), set.leases(), data.hints() ]);
	},

	render([ , , , leases, hints ]) {
		this.leases = leases || {};
		this.hints = hints || {};
		this.root = E('div', { 'class': 'u-set' });
		this.draw();
		/* the leases change by themselves; a table being read is redrawn only when they did */
		data.poll(() => set.leases().then((l) => {
			const key = (x) => JSON.stringify([ x.dhcp_leases, x.dhcp6_leases ].map((a) => (a || []).map((e) => [ e.macaddr, e.duid, e.ipaddr, e.ip6addrs, e.hostname ])));

			if (!l?.dhcp_leases || key(l) == key(this.leases)) return;
			this.leases = l;
			dom.content(this.leaseBox, this.drawLeases());
		}), 10);

		return this.root;
	},

	draw() {
		this.leaseBox = E('div', {}, this.drawLeases());
		dom.content(this.root, [ this.drawFixed(), this.leaseBox, this.drawRecords(), this.drawServer(),
			set.links([ [ _('Address ranges and DHCP options of each network'), L.url('admin/settings/networks') ] ]) ]);
	},

	/* ---- fixed addresses ---- */

	fixed: () => uci.sections('dhcp', 'host').filter((h) => h.mac || h.duid || h.name),

	/* the network an address is in, as a label */
	netOf(ip) {
		const s = set.lans().filter((n) => { const c = set.subnet(n); return c && data.inCidr(ip, c); })[0];

		return s ? data.netLabel(s['.name']) : null;
	},

	drawFixed() {
		return set.box(_('Fixed Addresses'), 'network', set.table([
			[ _('Name'), (h) => h.name || macs(h)[0] || '-' ],
			[ _('MAC Address'), (h) => macs(h).join(', ') ],
			[ _('IP Address'), (h) => h.ip || _('Any') ],
			[ _('Network'), (h) => h.ip ? this.netOf(h.ip) || E('span', { 'class': 'u-warn' }, [ _('No network has this address') ]) : null ],
			[ _('Lease Time'), (h) => h.leasetime || _('As the network') ]
		], this.fixed(), (h) => this.editFixed(h), _('No device has a fixed address.')), [ [ _('Create New'), () => this.editFixed(null) ] ], 'dns.fixed');
	},

	/* devices without a fixed address: [ [ mac, text, ip, name ] ] */
	known() {
		const out = {};
		const have = new Set(this.fixed().flatMap(macs));
		const add = (mac, ip, name) => {
			mac = String(mac || '').toUpperCase();
			if (!data.MAC_RE.test(mac) || have.has(mac)) return;
			const o = out[mac] ??= {};
			o.ip ??= ip; o.name ??= name;
		};

		(this.leases.dhcp_leases || []).forEach((l) => add(l.macaddr, l.ipaddr, l.hostname));
		Object.keys(this.hints).forEach((m) => add(m, L.toArray(this.hints[m].ipaddrs)[0], this.hints[m].name));

		return Object.keys(out).filter((m) => out[m].ip && this.netOf(out[m].ip)).map((m) => [ m, `${out[m].name || m} (${out[m].ip})`, out[m].ip, String(out[m].name || '').split('.')[0] ])
			.sort((a, b) => a[1].localeCompare(b[1]));
	},

	/* h: a host section, or null for a new one; from: values to start with { mac, ip, name } */
	editFixed(h, from) {
		const f = new set.Form();
		const start = from || {};
		const known = h || from ? [] : this.known();
		const others = this.fixed().filter((x) => x['.name'] != h?.['.name']);
		let pick = null;

		if (known.length)
			pick = f.select('pick', _('Device'), '', [ [ '', _('Enter it by hand') ] ].concat(known.map((k) => [ k[0], k[1] ])));

		const name = f.input('name', _('Name'), h?.name || start.name || '', { placeholder: 'printer', help: _('Other devices can reach it by this name.'),
			validate: (v) => v == h?.name && v ? null : set.vHost(v, true) || (v && others.some((x) => String(x.name || '').toLowerCase() == v.toLowerCase()) ? _('This name is already in use.') : null) });
		const mac = f.input('mac', _('MAC Address'), macs(h).join(' ') || start.mac || '', { placeholder: '02:00:00:00:00:01',
			help: _('A device with several adapters can have more than one, separated by spaces.'),
			validate: (v) => {
				const l = data.splitList(v.toUpperCase());
				const dup = others.filter((x) => macs(x).some((m) => l.indexOf(m) >= 0))[0];

				return !l.length && h?.duid ? null : !l.length || !l.every((m) => data.MAC_RE.test(m)) ? _('Enter a MAC address, e.g. 02:00:00:00:00:01.') : dup ? _('%s already has a fixed address.').format(dup.name || macs(dup)[0]) : null;
			} });
		const ip = f.input('ip', _('IP Address'), h?.ip || start.ip || '', { placeholder: '192.0.2.20', validate: (v, all) => {
			if (!v) return all.hostid ? null : _('Enter an address.');
			if (h?.ip == v) return null;
			if (!set.IP4.test(v)) return _('Enter a valid IPv4 address.');

			const net = set.lans().filter((n) => { const c = set.subnet(n); return c && data.inCidr(v, c); })[0];

			if (!net) return _('No network of this router has this address.');

			const [ base, bits ] = set.subnet(net).split('/'), at = set.ip2n(v) - set.ip2n(base);
			const dup = others.filter((x) => x.ip == v)[0];

			return at == 0 || at == 2 ** (32 - bits) - 1 ? _('This address stands for the network itself. Use another one.')
				: set.cidr(net).split('/')[0] == v ? _('This is the router\'s own address.')
				: dup ? _('%s already has this address.').format(dup.name || macs(dup)[0]) : null;
		} });

		f.fold();
		f.input('hostid', _('IPv6 Address Ending'), h?.hostid || '', { adv: true, placeholder: _('automatic'), help: _('The last part of its address given by DHCPv6, in hex, for example 20.'),
			validate: (v) => !v || v == h?.hostid || /^[0-9a-fA-F]{1,8}$/.test(v) ? null : _('Enter 1 to 8 hex digits.') });
		f.input('lease', _('Lease Time'), h?.leasetime || '', { adv: true, placeholder: _('As the network'),
			validate: (v) => !v || /^([0-9]+[mhdw]|infinite)$/.test(v) ? null : _('E.g. 12h, 30m, 7d or infinite.') });

		pick?.ctl.addEventListener('change', () => {
			const k = known.filter((x) => x[0] == pick.ctl.value)[0];

			if (!k) return;
			mac.set(k[0]); ip.set(k[2]);
			name.set(set.vHost(k[3], true) ? '' : k[3]);
			f.changed();
		});

		this.drawer(h ? h.name || macs(h)[0] || _('Fixed Address') : _('New Fixed Address'), f, h, (v) => {
			const sid = h?.['.name'] || uci.add('dhcp', 'host');
			const m = data.splitList(v.mac.toUpperCase());

			set.put('dhcp', sid, 'name', v.name);
			set.put('dhcp', sid, 'mac', m.length > 1 || Array.isArray(h?.mac) ? m : m[0]);
			set.put('dhcp', sid, 'ip', v.ip);
			set.put('dhcp', sid, 'hostid', v.hostid);
			set.put('dhcp', sid, 'leasetime', v.lease);
			if (!h) set.put('dhcp', sid, 'dns', '1');
		}, _('Remove the fixed address? The device then gets any free address.'));
	},

	/* the editor drawer all lists here share */
	drawer(title, f, s, save, removeText) {
		let gone = false;

		cui.drawer(title, (close) => set.editor({
			creating: !s, form: f, save,
			back: () => { close(); if (gone) this.draw(); },
			saved: () => { close(); this.draw(); },
			saveLabel: s ? null : _('Create'),
			remove: s ? () => { gone = true; uci.remove('dhcp', s['.name']); } : null,
			removeText
		}));
	},

	/* ---- leases ---- */

	drawLeases() {
		const v4 = (this.leases.dhcp_leases || []).slice().sort((a, b) => (set.ip2n(a.ipaddr) || 0) - (set.ip2n(b.ipaddr) || 0));
		const v6 = this.leases.dhcp6_leases || [];
		const have = new Set(this.fixed().flatMap(macs));
		const left = (l) => !(l.expires > 0) ? (l.expires === false ? _('Never') : _('Expired')) : '%t'.format(l.expires);

		return [
			set.box(_('Addresses in Use'), 'clock', set.table([
				[ _('Name'), (l) => l.hostname || _('Unnamed Device') ],
				[ _('IP Address'), (l) => l.ipaddr ],
				[ _('MAC Address'), (l) => String(l.macaddr || '').toUpperCase() ],
				[ _('Network'), (l) => this.netOf(l.ipaddr) ],
				[ _('Expires In'), left ],
				[ '', (l) => have.has(String(l.macaddr || '').toUpperCase()) ? E('span', { 'class': 'u-muted' }, [ _('Fixed') ]) :
					E('button', { 'type': 'button', 'class': 'u-link', 'click': () => this.editFixed(null, { mac: String(l.macaddr || '').toUpperCase(), ip: l.ipaddr, name: set.vHost(l.hostname, true) ? '' : l.hostname }) }, [ _('Make Fixed') ]) ]
			], v4, null, _('No device has an address from this router right now.')), null, 'dns.leases'),
			v6.length ? set.box(_('IPv6 Addresses in Use'), 'clock', set.table([
				[ _('Name'), (l) => l.hostname || _('Unnamed Device') ],
				[ _('IP Address'), (l) => L.toArray(l.ip6addrs || l.ip6addr).map((a) => a.split('/')[0]).join(', ') ],
				[ _('Device ID'), (l) => l.duid ],
				[ _('Expires In'), left ]
			], v6), null, 'dns.leases6') : ''
		];
	},

	/* ---- local names ---- */

	drawRecords() {
		const list = uci.sections('dhcp', 'domain').map((s) => ({ s, name: L.toArray(s.name).join(', '), type: data.isIp6(s.ip) ? _('IPv6 address') : _('IPv4 address'), to: s.ip }))
			.concat(uci.sections('dhcp', 'cname').map((s) => ({ s, name: s.cname, type: _('Alias'), to: s.target })));

		return set.box(_('Local DNS Names'), 'globe', set.table([
			[ _('Name'), (r) => r.name ], [ _('Type'), (r) => r.type ], [ _('Points To'), (r) => r.to ]
		], list, (r) => this.editRecord(r.s), _('No names of your own.')), [ [ _('Create New'), () => this.editRecord(null) ] ], 'dns.names');
	},

	editRecord(s) {
		const f = new set.Form();
		const alias = s?.['.type'] == 'cname';
		const cur = s ? (alias ? s.cname : L.toArray(s.name).join(' ')) : '';

		if (!s)
			f.radios('type', _('Type'), 'addr', [ [ 'addr', _('Address') ], [ 'alias', _('Alias of another name') ] ]);
		const isAlias = (v) => s ? alias : v.type == 'alias';

		f.input('name', _('Name'), cur, { placeholder: 'nas.lan', validate: (v) => v && v.split(/\s+/).every(isName) && (!alias || !/\s/.test(v)) ? null : _('Enter a name such as nas.lan.') });
		f.input('ip', _('IP Address'), alias ? '' : s?.ip || '', { placeholder: '192.0.2.20', show: (v) => !isAlias(v), help: _('IPv4 or IPv6. For both, create the name twice.'),
			validate: (v) => data.isIp(v) ? null : _('Enter an IPv4 or IPv6 address.') });
		f.input('target', _('Points To'), alias ? s.target : '', { placeholder: 'server.lan', show: isAlias, help: _('A name this router knows itself: a fixed address, a device with a lease, or a name from this list.'),
			validate: (v, all) => !isName(v) ? _('Enter a name such as server.lan.') : v.toLowerCase() == all.name.toLowerCase() ? _('A name cannot point to itself.') : /\s/.test(all.name) ? _('An alias has one name.') : null });

		this.drawer(s ? cur : _('New DNS Name'), f, s, (v) => {
			const a = isAlias(v);
			const sid = s?.['.name'] || uci.add('dhcp', a ? 'cname' : 'domain');
			const n = v.name.split(/\s+/);

			set.put('dhcp', sid, a ? 'cname' : 'name', a ? v.name : n.length > 1 || Array.isArray(s?.name) ? n : n[0]);
			set.put('dhcp', sid, a ? 'target' : 'ip', a ? v.target : v.ip);
		}, _('Remove this name?'));
	},

	/* ---- the DNS server ---- */

	/* Encrypted DNS is installed and on (Security page) */
	encrypted: () => !!uci.get('https-dns-proxy', 'config') && uci.get('cortex', 'doh', 'enabled') != '0',

	drawServer() {
		const d = uci.sections('dhcp', 'dnsmasq')[0];

		if (!d)
			return set.box(_('DNS Server'), 'server-cog', set.info(_('The router\'s DNS server has no settings. Restore a backup or reset the router to get them back.')));

		const f = new set.Form();
		const srv = readServers(d.server);
		const doh = this.encrypted();
		const words = (l) => L.toArray(l).join(' ');
		const domain = d.domain || '';

		if (doh)
			f.text(_('Upstream Servers'), E('span', {}, [ _('Encrypted DNS is on and chooses the servers.'), ' ', E('a', { 'href': L.url('admin/settings/cybersecure') }, [ _('Change') ]) ]));
		else {
			f.radios('mode', _('Upstream Servers'), srv.up.length ? 'manual' : 'auto', [ [ 'auto', _('From the Internet provider') ], [ 'manual', _('Manual') ] ]);
			f.input('up', '', srv.up.join(' '), { show: (v) => v.mode == 'manual', placeholder: '192.0.2.53 2001:db8::53', help: _('Separated by spaces. Add #port for a port other than 53.'),
				validate: (v) => data.splitList(v).length && data.splitList(v).every(isServer) ? null : _('Enter one or more IP addresses.') });
		}
		area(f, 'fwd', _('Forwarding by Domain'), srv.fwd.join('\n'), { placeholder: 'corp.example.net 192.0.2.53',
			help: _('One per line: a domain and the server that answers for it and everything below it.'),
			validate: (v) => rows(v).map(fwdError).filter(Boolean)[0] || null });
		f.input('domain', _('Local Domain'), domain, { placeholder: 'lan', help: _('Added to the names of your devices, for example printer.lan.'),
			validate: (v) => !v || isName(v) ? null : _('Enter a domain such as lan or home.example.net.') });
		f.check('rebind', _('Rebind Protection'), d.rebind_protection != '0', _('Drop answers from the Internet that point into your own networks'), { helpPopover: true,
			help: _('Stops web sites from reaching your devices through a DNS trick.') });
		f.input('rebindok', _('Allowed Domains'), words(d.rebind_domain), { show: (v) => v.rebind, placeholder: _('none'), help: _('Domains that may point into your networks, such as a company or home server name.'),
			validate: (v) => data.splitList(v).every((x) => isName(x.replace(/^\/|\/$/g, '')) || L.toArray(d.rebind_domain).indexOf(x) >= 0) ? null : _('Enter domains separated by spaces.') });
		f.input('cache', _('Cached Names'), d.cachesize || String(CACHE_DEFAULT), { type: 'number', help: _('How many answers the router remembers. 0 turns the cache off.'),
			validate: (v) => v == d.cachesize || (/^[0-9]{1,5}$/.test(v) && +v <= CACHE_MAX) ? null : _('Enter %d-%d.').format(0, CACHE_MAX) });
		f.check('log', _('Query Logging'), d.logqueries == '1', _('Write every DNS query to the system log'), { helpPopover: true,
			help: _('For finding a problem. It fills the log quickly and shows which sites your devices look up.') });

		return set.box(_('DNS Server'), 'server-cog', set.editor({
			flat: true, form: f, back: () => this.draw(), saved: () => this.draw(),
			save: (v) => this.saveServer(d, srv, doh, v)
		}), null, 'dns.server');
	},

	async saveServer(d, srv, doh, v) {
		const sid = d['.name'];
		const next = Object.assign({}, srv, { fwd: rows(v.fwd) }, doh ? {} : { up: v.mode == 'manual' ? data.splitList(v.up) : [] });
		const list = writeServers(next);
		const changed = [ 'up', 'fwd' ].some((k) => next[k].join('\n') != srv[k].join('\n'));

		if (changed && list.length) {
			const c = await callCheck([], list);

			if (!c.ok)
				throw new Error(_('The DNS server does not accept these servers. Check their addresses and domains.'));
		}
		if (changed)
			set.put('dhcp', sid, 'server', list);

		/* with servers of one's own, the provider's are not asked; Encrypted DNS sets this itself */
		if (!doh && next.up.join('\n') != srv.up.join('\n'))
			set.put('dhcp', sid, 'noresolv', next.up.length ? '1' : null);

		if (v.domain != (d.domain || '')) {
			set.put('dhcp', sid, 'domain', v.domain);
			set.put('dhcp', sid, 'local', v.domain ? `/${v.domain}/` : null);
		}
		if (v.rebind != (d.rebind_protection != '0'))
			set.put('dhcp', sid, 'rebind_protection', v.rebind ? '1' : '0');
		set.put('dhcp', sid, 'rebind_domain', data.splitList(v.rebindok));
		if (v.cache != (d.cachesize || String(CACHE_DEFAULT)))
			set.put('dhcp', sid, 'cachesize', v.cache);
		set.put('dhcp', sid, 'logqueries', v.log ? '1' : null);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
