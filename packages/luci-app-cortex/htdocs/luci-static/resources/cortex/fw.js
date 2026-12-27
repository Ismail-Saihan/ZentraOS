'use strict';
'require baseclass';
'require dom';
'require uci';
'require ui';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.ui as cui';

/*
 * Policy Engine for the Cortex settings pages: UniFi-style zones, the zone
 * matrix and firewall policies on top of fw4, which is zone-based already.
 *
 * fw4 terms used here:
 * - zone (uci "zone"): input = policy for traffic from the zone to the
 *   router, output = router to the zone, forward = traffic within the zone.
 * - forwarding src -> dest: new connections between two zones allowed; any
 *   other pair falls through to the global default (defaults.forward).
 * - rule: src unset = from the router, dest unset = to the router (when src
 *   is set), "*" = any zone. Rules run before the zone verdicts, in order.
 * - established/related flows are always accepted, so a blocked direction
 *   whose reverse is allowed still passes replies ("Allow Return").
 *
 * Everything is read and written through LuCI's uci module; the editors
 * stage through cortex.set, switches and Reorder through commit(); nothing is
 * applied before it is confirmed under Unsaved Changes.
 * Options this code does not show are never touched. Licensed to the public under the Apache
 * License 2.0.
 */

const GW = '@gw';	/* the router itself */
const ANY = '*';

const VERDICTS = [ [ 'ACCEPT', _('Allow') ], [ 'REJECT', _('Reject') ], [ 'DROP', _('Block') ] ];
const ACTION = { ACCEPT: _('Allow'), REJECT: _('Reject'), DROP: _('Block'), DNAT: _('Forward'), SNAT: _('Translate'), MARK: _('Mark'), NOTRACK: _('No Tracking'), HELPER: _('Helper'), DSCP: _('Set Priority'), NONE: _('Count only') };
const RESULT = { allow: _('Allow All'), block: _('Block All'), ret: _('Allow Return') };
/* the protocol of a rule or port forward: PROTO's keys; fw4 matches
   PROTO_DEFAULT when proto is unset (rules and redirects alike) */
const PROTO = [ [ 'all', _('All') ], [ 'tcp udp', 'TCP/UDP' ], [ 'tcp', 'TCP' ], [ 'udp', 'UDP' ], [ 'icmp', 'ICMP' ], [ 'custom', _('Custom') ] ];
const PROTO_DEFAULT = 'tcp udp';
const DAYS = [ [ 'Mon', _('Mon') ], [ 'Tue', _('Tue') ], [ 'Wed', _('Wed') ], [ 'Thu', _('Thu') ], [ 'Fri', _('Fri') ], [ 'Sat', _('Sat') ], [ 'Sun', _('Sun') ] ];
/* what a rule can do; a stored target that is not here is kept as is */
const RULE_TARGETS = [ [ 'DROP', _('Block') ], [ 'ACCEPT', _('Allow') ], [ 'REJECT', _('Reject') ], [ 'MARK', _('Set Mark') ], [ 'DSCP', _('Set Priority Class') ], [ 'NOTRACK', _('Skip Connection Tracking') ] ];
const FAMILIES = [ [ 'any', _('Both') ], [ 'ipv4', 'IPv4' ], [ 'ipv6', 'IPv6' ] ];
const ICMP = [ [ 'echo-request', _('Ping') ], [ 'echo-reply', _('Ping Reply') ], [ 'destination-unreachable', _('Destination Unreachable') ], [ 'packet-too-big', _('Packet Too Big (IPv6)') ],
	[ 'time-exceeded', _('Time Exceeded') ], [ 'parameter-problem', _('Bad Header') ], [ 'router-solicitation', _('Router Solicitation') ], [ 'router-advertisement', _('Router Advertisement') ],
	[ 'neighbour-solicitation', _('Neighbour Solicitation (IPv6)') ], [ 'neighbour-advertisement', _('Neighbour Advertisement (IPv6)') ], [ 'redirect', _('Redirect') ] ];
/* a network device name, "+" at the end for any ending */
const DEVICE = /^[A-Za-z0-9_.@-]{1,15}\+?$/;
/* a policy that is set nowhere: fw4 drops */
const FORWARD_DEFAULT = 'DROP';
/* an fw4 zone name: a letter or _, then letters, digits or _ (set.ZONE_NAME_MAX in all) */
const ZONE_NAME = new RegExp(`^[A-Za-z_][A-Za-z0-9_]{0,${set.ZONE_NAME_MAX - 1}}$`);

/* a uci list or a typed field -> its words (space or comma separated) */
const list = data.splitList;
const on = (s) => s.enabled != '0';

/* a rule's object (fw4 ipset: "[!]name [src|dest]"); without a direction
   the set's own match decides (dest_* -> dest, else src) */
function setOf(r) {
	const m = /^(!?)(\S+)(?:\s+(src|dest))?$/.exec(String(L.toArray(r?.ipset)[0] || '').trim());

	if (!m) return null;

	const def = uci.sections('firewall', 'ipset').filter((x) => x.name == m[2])[0];

	return { neg: !!m[1], name: m[2], dir: m[3] || (/^dest_/.test(L.toArray(def?.match)[0] || '') ? 'dest' : 'src') };
}

/* protocol as stored -> one of PROTO's keys (unset: fw4's PROTO_DEFAULT) */
function protoKey(s) {
	const p = list(s?.proto).map((x) => x.toLowerCase()).sort().join(' ');

	if (!p) return PROTO_DEFAULT;
	if (p == 'all' || p == 'any' || p == '0') return 'all';
	if (p == 'tcp' || p == 'udp' || p == 'icmp' || p == 'tcp udp') return p;
	if (p == 'tcpudp') return PROTO_DEFAULT;
	return 'custom';
}

/* the proto option to store for PROTO key k (custom: the words in k) on
   section s: an unchanged choice keeps the stored spelling; PROTO_DEFAULT
   is stored as unset, which fw4 reads the same */
function protoVal(s, k) {
	if (s && protoKey(s) == k && k != 'custom')
		return s.proto ?? null;

	return k == PROTO_DEFAULT ? null : k == 'all' ? 'all' : list(k);
}

function ports(p) {
	return /tcp|udp/.test(p);
}

/* a port forward without an IP version is IPv4, unless its device has an IPv6 address */
const redirectFam = (r) => r.family || (String(r.dest_ip || '').indexOf(':') >= 0 ? 'ipv6' : 'ipv4');

/* "1.2.3.4", "1.2.3.0/24", "!1.2.3.4", "a-b" -> 4 | 6 | null (invalid) */
function family(a) {
	a = String(a).replace(/^!/, '');

	const [ ip, mask ] = a.split('/');
	const parts = ip.split('-');

	if (parts.every((x) => data.IP4.test(x)))
		return mask == null || /^(\d|[12]\d|3[0-2])$/.test(mask) || data.IP4.test(mask) ? 4 : null;

	if (parts.every(data.isIp6))
		return mask == null || /^(\d|[1-9]\d|1[01]\d|12[0-8])$/.test(mask) ? 6 : null;

	return null;
}

function vAddrs(v) {
	const bad = list(v).filter((a) => !family(a));

	return bad.length ? _('Not an IP address or subnet: %s').format(bad.join(', ')) : null;
}

function vPorts(v) {
	return !v || list(v).every((p) => /^!?\d{1,5}([-:]\d{1,5})?$/.test(p) && p.replace('!', '').split(/[-:]/).every((n) => +n >= 1 && +n <= 65535)) ? null : _('Ports or ranges, e.g. 22 80 8000-8080.');
}

function vTime(v) {
	return !v || /^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(v) ? null : _('Use hh:mm.');
}

/* one IPv4/IPv6 address, or one subnet (fw4 takes a single value here) */
const vAddr1 = (v, req) => !v ? (req ? _('Enter an address.') : null) : list(v).length > 1 ? _('Enter one address or subnet. For several, use an object.') : vAddrs(v);
/* a firewall mark: "0x1", "0x1/0xff", "!" in front inverts a match */
const MARK = /^!?(0x[0-9a-f]{1,8}|\d{1,10})(\/(0x[0-9a-f]{1,8}|\d{1,10}))?$/i;
/* the mark bits Multi-WAN steers connections with (cortex-multiwan's
   multiwan.uc; tests/zentra-sec checks that they agree) */
const MWAN_MARK = 0x00ff0000;

function vMark(v, set) {
	if (!MARK.test(v || '') || (set && v[0] == '!')) return set ? _('Enter a mark, e.g. 0x1/0xff.') : _('Enter a mark, e.g. 0x1 or 0x1/0xff; ! in front inverts it.');
	if (!set) return null;

	const [ m, mask ] = v.split('/').map(Number);

	return ((mask == null ? 0xffffffff : m | mask) & MWAN_MARK) ? _('Bits 16 to 23 belong to Multi-WAN. Add a mask that leaves them alone, e.g. 0x1/0xff.') : null;
}

const vNum = (v) => !v || /^[1-9]\d{0,6}$/.test(v) ? null : _('Enter a whole number above 0.');
const vDate = (v) => !v || (/^\d{4}-\d\d-\d\d$/.test(v) && !isNaN(Date.parse(v))) ? null : _('Use year-month-day, e.g. 2030-01-31.');

const UNITS = [ [ 'second', _('per second') ], [ 'minute', _('per minute') ], [ 'hour', _('per hour') ], [ 'day', _('per day') ] ];

/* "10/min" -> { n: '10', unit: 'minute' }; fw4 reads the unit's first letters, second when missing */
function parseLimit(v) {
	const m = /^(\d+)(?:\/([a-z]+))?$/i.exec(String(v || '').trim());

	return m ? { n: m[1], unit: (UNITS.filter(([ u ]) => m[2] && u.startsWith(m[2].toLowerCase()))[0] || UNITS[0])[0] } : { n: '', unit: 'second' };
}

/* what to store for a limit; the stored spelling stays when nothing changed */
function limitVal(old, n, unit) {
	const o = parseLimit(old);

	return !n ? null : o.n == n && o.unit == unit ? old : `${n}/${unit}`;
}

/* "80", "80-90" or "80:90" -> [ 80, 90 ]; empty: every port; null: not a plain range */
function portRange(p) {
	const m = /^(\d+)(?:[-:](\d+))?$/.exec(String(p ?? '').trim());

	return !p ? [ 0, 65535 ] : m ? [ +m[1], +(m[2] || m[1]) ] : null;
}

const portsMeet = (a, b) => !a || !b || (a[0] <= b[1] && b[0] <= a[1]);

/* a section's protocols as names; [ '*' ] for all */
function protoNames(s) {
	const k = protoKey(s);

	return k == 'all' ? [ '*' ] : k == 'custom' ? list(s.proto).map((x) => ({ 6: 'tcp', 17: 'udp' }[x] || x.toLowerCase())) : k.split(' ');
}

const protosMeet = (a, b) => a.indexOf('*') >= 0 || b.indexOf('*') >= 0 || a.some((x) => b.indexOf(x) >= 0);

/* IPv4 subnets x and y ("a.b.c.d[/n]"): does x hold all of y ('all'), some of it or none? */
function covers(x, y) {
	const cut = (c) => { const [ ip, n ] = String(c).split('/'); return [ ip, n == null ? 32 : data.IP4.test(n) ? set.mask2bits(n) : +n ]; };
	const [ a, an ] = cut(x), [ b, bn ] = cut(y);

	if (!data.IP4.test(a) || !data.IP4.test(b)) return 'some';
	if (data.netOf(a, Math.min(an, bn)) !== data.netOf(b, Math.min(an, bn))) return 'none';

	return an <= bn ? 'all' : 'some';
}

/* sections CyberSecure's Redirect DNS switch owns: shown, not edited here */
const MANAGED = { cortex_dns_redirect: _('Redirect DNS'), cortex_dot_block: _('Block DNS over TLS') };

/* Ask before something that can cut off this browser's access. */
function confirmRisk(text) {
	return new Promise((resolve, reject) => {
		ui.showModal(_('You may lose access'), [
			E('p', {}, [ text ]),
			E('p', {}, [ _('If the router cannot be reached after applying, the change is undone by itself. A connection that is already open can hide the problem, so go on only if you know another way in.') ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'type': 'button', 'class': 'btn', 'click': () => { ui.hideModal(); reject(new Error(_('Not saved.'))); } }, [ _('Cancel') ]), ' ',
				E('button', { 'type': 'button', 'class': 'btn cbi-button-negative important', 'click': () => { ui.hideModal(); resolve(); } }, [ _('Save Anyway') ])
			])
		]);
	});
}

/* the last commit(): the next one waits for it */
let saving = Promise.resolve();

const Model = baseclass.extend({
	__init__(ifaces) {
		this.ifaces = ifaces || [];
	},

	zones() {
		return uci.sections('firewall', 'zone').filter((z) => z.name);
	},

	zone(n) {
		return this.zones().filter((z) => z.name == n)[0];
	},

	defaults() {
		return uci.sections('firewall', 'defaults')[0] || {};
	},

	/* the global forward policy: what new connections between two zones
	   without a forwarding get */
	defaultForward() {
		return (this.defaults().forward || FORWARD_DEFAULT).toUpperCase();
	},

	/* zone z's input, output or forward policy, else the global one (z null:
	   the global one; fresh: what a new zone starts with) */
	policy(z, k, fresh) {
		return (z?.[k] || (!z && fresh) || this.defaults()[k] || FORWARD_DEFAULT).toUpperCase();
	},

	nets(z) {
		return list(z?.network);
	},

	isVpn(z) {
		const n = this.nets(z);

		return n.length > 0 && n.every((x) => set.VPN_PROTO.test(uci.get('network', x, 'proto') || ''));
	},

	/* UniFi-style name: lan -> Internal, wan -> External, VPN zones -> VPN */
	label(n) {
		if (n == GW) return _('Gateway');
		if (n == ANY) return _('Any');

		const base = (z) => z.name == 'lan' ? _('Internal') : z.name == 'wan' ? _('External') : this.isVpn(z) ? _('VPN') : data.netLabel(z.name);
		const z = this.zone(n);

		if (!z) return n;

		const l = base(z);

		return this.zones().filter((x) => base(x) == l).length > 1 && z.name != 'lan' && z.name != 'wan' ? `${l} (${z.name})` : l;
	},

	builtin: (n) => n == 'lan' || n == 'wan',

	/* matrix order: Internal, External, Gateway, then the rest */
	order() {
		const zs = this.zones().map((z) => z.name);
		const rest = zs.filter((n) => n != 'lan' && n != 'wan').sort();

		return [].concat(zs.indexOf('lan') >= 0 ? [ 'lan' ] : [], zs.indexOf('wan') >= 0 ? [ 'wan' ] : [], [ GW ], rest);
	},

	forwardings(s, d) {
		return uci.sections('firewall', 'forwarding').filter((f) => f.src == s && f.dest == d && on(f));
	},

	/* the verdict fw4 applies to new connections s -> d when no rule matches */
	base(s, d) {
		if (s == GW && d == GW) return null;
		if (s == GW) return this.policy(this.zone(d), 'output');
		if (d == GW) return this.policy(this.zone(s), 'input');
		if (s == d) return this.policy(this.zone(s), 'forward');
		if (this.forwardings(s, d).length) return 'ACCEPT';

		return this.defaultForward();
	},

	result(s, d) {
		const b = this.base(s, d);

		if (!b) return null;
		if (b == 'ACCEPT') return 'allow';

		return this.base(d, s) == 'ACCEPT' ? 'ret' : 'block';
	},

	/* fw4 rule -> [src, dest] in this model */
	ends(r) {
		const src = r.src ? r.src : GW;
		const dest = r.dest ? r.dest : (r.src ? GW : ANY);

		return [ src, dest ];
	},

	/* the zone an address lives in, from the interfaces' subnets */
	zoneOfIp(ip) {
		const n = data.ip2n(String(ip || '').split('/')[0]);

		if (n == null) return null;

		for (const i of this.ifaces)
			for (const a of i['ipv4-address'] || [])
				if (a.mask && data.netOf(a.address, a.mask) === data.netOf(n, a.mask))
					return set.zoneOf(i.interface)?.name || null;

		return null;
	},

	redirectEnds(r) {
		const ip = list(r.dest_ip)[0];

		return [ r.src || 'wan', r.dest || (ip ? (this.zoneOfIp(ip) || 'lan') : GW) ];
	},

	hit(e, s, d) {
		return (e[0] == s || (e[0] == ANY && s != GW)) && (e[1] == d || (e[1] == ANY && d != GW));
	},

	/* the network the browser reached the router through: the one owning
	   the address in the URL (a host name: the LAN) */
	uiNet() {
		const h = location.hostname.replace(/^\[|\]$/g, '');

		for (const i of this.ifaces)
			if ((i['ipv4-address'] || []).concat(i['ipv6-address'] || []).some((a) => a.address == h))
				return i.interface;

		return uci.get('network', 'lan') ? 'lan' : null;
	},

	/* the zone this browser reaches the router through */
	uiZone() {
		const n = this.uiNet();

		return n ? set.zoneOf(n)?.name || null : null;
	},

	/* All policies as table rows: custom rules in fw4 order, port forwards,
	   then the built-in zone verdicts and forwardings. */
	policies() {
		const out = [];
		const rules = uci.sections('firewall', 'rule');

		rules.forEach((r, i) => {
			const [ src, dest ] = this.ends(r);
			const o = setOf(r);
			const obj = (d) => o?.dir == d ? [ `${o.neg ? '!' : ''}${o.name}` ] : [];

			out.push({ kind: 'rule', s: r, sid: r['.name'], id: i + 1, name: MANAGED[r['.name']] || r.name || _('Unnamed policy'), managed: !!MANAGED[r['.name']], action: (r.target || 'NONE').toUpperCase(),
				fam: r.family || 'any', proto: protoKey(r), protoText: this.protoText(r), src, dest,
				srcAddr: list(r.src_ip).concat(list(r.src_mac), obj('src')), srcPort: list(r.src_port), destAddr: list(r.dest_ip).concat(obj('dest')), destPort: list(r.dest_port),
				sched: this.schedText(r), enabled: on(r) });
		});

		uci.sections('firewall', 'redirect').filter((r) => (r.target || 'DNAT').toUpperCase() == 'DNAT').forEach((r) => {
			const [ src, dest ] = this.redirectEnds(r);

			out.push({ kind: 'redirect', s: r, sid: r['.name'], name: MANAGED[r['.name']] || r.name || _('Port Forward'), managed: !!MANAGED[r['.name']], action: 'DNAT', fam: redirectFam(r),
				proto: protoKey(r), protoText: this.protoText(r), src, dest, srcAddr: list(r.src_ip).concat(list(r.src_mac), setOf(r) ? [ `${setOf(r).neg ? '!' : ''}${setOf(r).name}` ] : []), srcPort: list(r.src_port),
				destAddr: list(r.dest_ip), destPort: list(r.src_dport).map((p) => r.dest_port && r.dest_port != p ? `${p} → ${r.dest_port}` : p),
				sched: this.schedText(r), enabled: on(r) });
		});

		const bi = (src, dest, verdict, name, why) => out.push({ kind: 'builtin', name, action: verdict, fam: 'any', proto: 'all', protoText: _('All'),
			src, dest, srcAddr: [], srcPort: [], destAddr: [], destPort: [], enabled: true, why });

		this.order().forEach((s) => this.order().forEach((d) => {
			const b = this.base(s, d);

			if (!b) return;

			const verb = (ACTION[b] || b);
			const name = s == d ? _('%s within %s').format(verb, this.label(s)) : _('%s %s to %s').format(verb, this.label(s), this.label(d));
			const why = s == GW || d == GW || s == d ? _('Default policy of zone %s').format(this.label(s == GW ? d : s))
				: this.forwardings(s, d).length ? _('Zone permission') : _('Global default policy');

			bi(s, d, b, name, why);
		}));

		return out;
	},

	protoText(r) {
		const k = protoKey(r);

		return k == 'custom' ? list(r.proto).join(' ').toUpperCase() : PROTO.filter((p) => p[0] == k)[0][1];
	},

	schedText(r) {
		const t = [ r.start_time, r.stop_time ].some(Boolean) ? `${r.start_time || '00:00'}–${r.stop_time || '24:00'}` : '';
		const d = list(r.weekdays).join(' ');
		const dt = [ r.start_date, r.stop_date ].some(Boolean) ? `${r.start_date || '…'} – ${r.stop_date || '…'}` : '';

		return [ d, t, dt ].filter(Boolean).join(' · ') || null;
	},

	/*
	 * Would a new connection from this browser reach the router's web page?
	 * Walks the firewall as fw4 does: port forwards, then the rules for
	 * traffic to the router in order, then the zone's own policy.
	 * -> 'ok', 'maybe' (a blocking rule may match this device) or 'lost'.
	 * at: { net, host, port } (default: from the address bar).
	 */
	reach(at) {
		at = at || { net: this.uiNet(), host: location.hostname.replace(/^\[|\]$/g, ''), port: +location.port || (location.protocol == 'https:' ? 443 : 80) };

		const zone = at.net ? this.zones().filter((z) => this.nets(z).indexOf(at.net) >= 0)[0] : null;
		const zn = zone?.name;
		const fam = data.isIp6(at.host) ? 'ipv6' : 'ipv4';
		const lan = set.subnet(uci.get('network', at.net) || {});
		const port = [ at.port, at.port ];
		const isOn = (n) => uci.sections('firewall', 'ipset').some((x) => x.name == n && on(x));
		let maybe = false;

		/* does section s match? 'all', 'some' or 'none' of this browser's connections */
		const match = (s, dport, daddr) => {
			let r = 'all';
			const less = (x) => { r = x == 'none' || r == 'none' ? 'none' : x == 'some' ? 'some' : r; };
			const many = (l, fn) => {
				const pos = l.filter((x) => x[0] != '!').map(fn), neg = l.filter((x) => x[0] == '!').map((x) => fn(x.slice(1)));

				if (pos.length) less(pos.indexOf('all') >= 0 ? 'all' : pos.indexOf('some') >= 0 ? 'some' : 'none');
				if (neg.length) less(neg.indexOf('all') >= 0 ? 'none' : neg.indexOf('some') >= 0 ? 'some' : 'all');
			};

			if (!on(s) || !(s.src == ANY || (zn && s.src == zn))) return 'none';
			if (s.family && s.family != 'any' && s.family != fam) return 'none';
			if (!protosMeet(protoNames(s), [ 'tcp' ])) return 'none';

			many(list(dport), (p) => { const x = portRange(p); return !x ? 'some' : portsMeet(x, port) ? 'all' : 'none'; });
			many(list(daddr), (a) => a.indexOf(':') >= 0 != (fam == 'ipv6') ? 'none' : !data.isIp(at.host) || fam == 'ipv6' ? 'some' : covers(a, at.host));
			many(list(s.src_ip), (a) => a.indexOf(':') >= 0 != (fam == 'ipv6') ? 'none' : fam == 'ipv6' || !lan ? 'some' : covers(a, lan));

			if (s.ipset) less(isOn(setOf(s)?.name) ? 'some' : 'none');
			if ([ 'src_mac', 'src_port', 'mark', 'limit', 'dscp', 'device', 'weekdays', 'start_time', 'stop_time', 'start_date', 'stop_date', 'helper' ].some((k) => list(s[k]).length)) less('some');

			return r;
		};

		for (const s of uci.sections('firewall', 'redirect')) {
			const to = list(s.dest_ip)[0];

			if ((s.target || 'DNAT').toUpperCase() != 'DNAT') continue;
			if (!to && (!s.dest_port || portsMeet(portRange(s.dest_port), port))) continue;

			const m = match(s, s.src_dport, s.src_dip);

			if (m == 'all') return 'lost';
			maybe = maybe || m == 'some';
		}

		for (const s of uci.sections('firewall', 'rule')) {
			const t = (s.target || '').toUpperCase();

			if (s.dest || [ 'ACCEPT', 'DROP', 'REJECT' ].indexOf(t) < 0) continue;

			const m = match(s, s.dest_port, s.dest_ip);

			if (m == 'all') return t != 'ACCEPT' ? 'lost' : maybe ? 'maybe' : 'ok';
			if (m == 'some' && t != 'ACCEPT') maybe = true;
		}

		const end = ((zone ? zone.input : null) || this.defaults().input || 'REJECT').toUpperCase();

		return end != 'ACCEPT' ? 'lost' : maybe ? 'maybe' : 'ok';
	},

	/* The other port forwards and the router's own services a forward
	 * collides with. f: the forward's options; sid: its section, if any;
	 * open: [ { proto, port, name } ] ports the router listens on.
	 * -> [ { kind: 'forward', name, first } | { kind: 'router', name, port } ] */
	clashes(f, sid, open) {
		const all = uci.sections('firewall', 'redirect').filter((r) => (r.target || 'DNAT').toUpperCase() == 'DNAT');
		const me = all.findIndex((r) => r['.name'] == sid);
		const names = protoNames(f), range = portRange(f.src_dport);
		const six = (x) => redirectFam(x) == 'ipv6';
		const src = f.src || set.WAN_ZONE;
		const only = (a, b) => !a || !b || covers(a, b) != 'none' || covers(b, a) != 'none';
		const out = [];

		all.forEach((r, i) => {
			if (i == me || !on(r) || six(r) != six(f) || (r.src || set.WAN_ZONE) != src) return;
			if (!protosMeet(names, protoNames(r)) || !portsMeet(range, portRange(r.src_dport))) return;
			if (!only(f.src_dip, r.src_dip) || !only(f.src_ip, r.src_ip)) return;

			out.push({ kind: 'forward', name: MANAGED[r['.name']] || r.name || r['.name'], first: me < 0 || i < me });
		});

		/* the router's own service is reachable from the zone by its input
		   policy or by an allow rule for the port */
		(open || []).forEach((o) => {
			const p = [ o.port, o.port ];

			if (!protosMeet(names, [ o.proto ]) || !portsMeet(range, p)) return;

			const rule = uci.sections('firewall', 'rule').filter((r) => on(r) && !r.dest && (r.src == src || r.src == ANY) && (r.target || '').toUpperCase() == 'ACCEPT' &&
				protosMeet(protoNames(r), [ o.proto ]) && list(r.dest_port).some((x) => portsMeet(portRange(x), p)))[0];

			if ((rule || this.base(src, GW) == 'ACCEPT') && !out.some((x) => x.kind == 'router' && x.port == o.port && x.name == o.name))
				out.push({ kind: 'router', name: o.name || '', port: o.port });
		});

		return out;
	}
});

return baseclass.extend({
	GW: GW,
	ANY: ANY,
	RESULT: RESULT,
	ACTION: ACTION,
	Model: Model,
	MANAGED: MANAGED,
	MWAN_MARK,
	confirmRisk,
	FAMILIES: FAMILIES,
	UNITS, parseLimit, limitVal, portRange, vAddr1, vAddrs, vPorts, vMark, vNum, family, setOf, covers,
	PROTO: PROTO,
	PROTO_DEFAULT: PROTO_DEFAULT,
	protoKey: protoKey,
	protoVal: protoVal,
	on: on,

	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'firewall', 'network' ]), set.ifaces() ]).then(([ , , ifaces ]) => new Model(ifaces));
	},

	zoneChip(m, n) {
		return cui.chip(m.label(n), 'u-zchip');
	},

	redirects: () => uci.sections('firewall', 'redirect'),

	pairHash(src, dest) {
		const pair = new URLSearchParams();
		if (src) pair.set('src', src);
		if (dest) pair.set('dest', dest);
		return pair.size ? `#${pair}` : '';
	},

	readPair(m, hash) {
		const pair = new URLSearchParams(hash.replace(/^#/, ''));
		const zones = new Set(m.order());
		return [ 'src', 'dest' ].map((key) => zones.has(pair.get(key)) ? pair.get(key) : '');
	},

	/*
	 * Matrix of source (rows) x destination (columns). o: { sel: [s, d],
	 * pick(s, d) }. Each cell shows the result for new connections and the
	 * number of policies between the pair.
	 */
	matrix(m, o) {
		const names = m.order();
		const all = m.policies().filter((p) => p.kind != 'builtin');
		const count = (s, d) => all.filter((p) => m.hit([ p.src, p.dest ], s, d)).length;
		const sel = o.sel || [];

		return E('div', { 'class': 'u-zm-wrap' }, [
			E('div', { 'class': 'u-zm-dst' }, [ _('Destination') ]),
			E('div', { 'class': 'u-zm-body' }, [
				E('div', { 'class': 'u-zm-src' }, [ E('span', {}, [ _('Source') ]) ]),
				E('div', { 'class': 'u-zm-scroll' }, E('table', { 'class': 'u-zm' }, [
					E('thead', {}, E('tr', {}, [
						E('th', {}, E('button', { 'type': 'button', 'class': `u-zc u-zc-all${sel.length ? '' : ' sel'}`,
							'aria-pressed': String(!sel.length), 'click': () => o.pick(null, null) },
							[ _('All Policies (%d)').format(all.length) ]))
					].concat(names.map((d) => E('th', { 'scope': 'col' }, E('div', { 'class': 'u-zc u-zc-h' }, [ m.label(d) ])))))),
					E('tbody', {}, names.map((s) => E('tr', {}, [
						E('th', { 'scope': 'row' }, E('div', { 'class': 'u-zc u-zc-h' }, [ m.label(s) ]))
					].concat(names.map((d) => {
						const r = m.result(s, d);
						const n = count(s, d);

						if (!r)
							return E('td', {}, E('div', { 'class': 'u-zc u-zc-none' }, [ '-' ]));

						return E('td', {}, E('button', {
							'type': 'button',
							'class': `u-zc ${r}${sel[0] == s && sel[1] == d ? ' sel' : ''}`,
							'aria-pressed': String(sel[0] == s && sel[1] == d),
							'aria-label': `${m.label(s)} → ${m.label(d)}: ${RESULT[r]}${n ? `, ${n} ${_('policies')}` : ''}`,
							'click': () => o.pick(s, d)
						}, [ E('span', {}, [ RESULT[r] ]), n ? E('span', { 'class': 'u-zc-n' }, [ `(${n})` ]) : '' ]));
					})))))
				]))
			])
		]);
	},

	/*
	 * Policy table. o: { pair: [s, d] | null, match(row), f: { v4, v6, builtin, custom },
	 * order: [rule sid...] while reordering, pg: { size, page }, edit(row), redraw() }.
	 * B24: moves only change o.order; reorder() stages it on Done, so Cancel
	 * drops them. G05: past 25 rows a pager with Rows per page follows.
	 */
	table(m, o) {
		const f = o.f || {};
		const pos = (p) => o.order.indexOf(p.sid);
		let rows = m.policies().filter((p) =>
			(o.match ? o.match(p) : !o.pair || m.hit([ p.src, p.dest ], o.pair[0], o.pair[1])) &&
			(p.kind == 'builtin' ? f.builtin !== false : f.custom !== false) &&
			((p.fam == 'any') || (p.fam == 'ipv4' ? f.v4 !== false : f.v6 !== false)));

		if (o.order)
			rows = rows.filter((p) => p.kind == 'rule').sort((a, b) => pos(a) - pos(b)).concat(rows.filter((p) => p.kind != 'rule'));

		const ruleRows = rows.filter((p) => p.kind == 'rule');
		const addr = (a) => a.length ? a.join(', ') : _('Any');
		/* swap with the next visible rule: the move stays within the shown pair */
		const move = (p, dir) => {
			const q = ruleRows[ruleRows.indexOf(p) + dir];

			if (!q) return;

			o.order.splice(pos(p), 1);
			o.order.splice(pos(q) + (dir > 0 ? 1 : 0), 0, p.sid);
			o.redraw();

			const row = document.querySelector(`[data-rule-order="${CSS.escape(p.sid)}"]`);
			const next = row?.querySelectorAll('button')[dir < 0 ? 0 : 1];
			(next?.disabled ? row?.querySelector('button:not([disabled])') : next)?.focus();
		};
		const mv = (p, dir, icon, label) => E('button', { 'type': 'button', 'class': 'u-icon-btn', 'aria-label': label,
			'disabled': ruleRows[ruleRows.indexOf(p) + dir] ? null : '', 'click': (ev) => { ev.stopPropagation(); move(p, dir); } }, [ data.icon(icon) ]);

		const cols = [
			o.order ? [ '', (p) => p.kind == 'rule' ? E('span', { 'class': 'u-mv', 'data-rule-order': p.sid }, [
				mv(p, -1, 'chevron-up', _('Move up')), mv(p, 1, 'chevron-down', _('Move down'))
			]) : '', 'u-mvc' ] : null,
			[ _('Name'), (p) => E('span', { 'class': 'u-pname' }, [
				p.kind == 'builtin' ? E('span', { 'data-tip': p.why }, [ data.icon('lock') ]) : p.kind == 'redirect' ? E('span', { 'data-tip': _('Port forward') }, [ data.icon('external-link') ]) : data.icon('list-checks'),
				E('strong', {}, [ p.name ]),
				p.enabled === false ? set.chip(_('Disabled'), 'off') : '',
				p.sched ? E('span', { 'class': 'u-muted' }, [ p.sched ]) : ''
			]) ],
			[ _('Action'), (p) => ACTION[p.action] || p.action ],
			[ _('IP Version'), (p) => p.fam == 'ipv4' ? 'IPv4' : p.fam == 'ipv6' ? 'IPv6' : _('Both') ],
			[ _('Protocol'), (p) => p.protoText ],
			[ _('Src. Zone'), (p) => this.zoneChip(m, p.src) ],
			[ _('Src.'), (p) => addr(p.srcAddr) ],
			[ _('Src. Port'), (p) => addr(p.srcPort) ],
			[ _('Dst. Zone'), (p) => this.zoneChip(m, p.dest) ],
			[ _('Dst.'), (p) => addr(p.destAddr) ],
			[ _('Dst. Port'), (p) => addr(p.destPort) ],
			[ _('ID'), (p) => p.id ? String(p.id) : '' ]
		].filter(Boolean);

		const [ shown, foot ] = this.pager(rows, o.pg, o.redraw, 100);
		const tbl = set.table(cols, shown, o.order ? null : (p) => o.edit(p), o.pair ? _('No policies between %s and %s.').format(m.label(o.pair[0]), m.label(o.pair[1])) : _('No matching policies.'));

		return foot ? E('div', {}, [ tbl, foot ]) : tbl;
	},

	/*
	 * G05: past 25 rows only one page of rows is shown, with a pager and
	 * Rows per page. pg: { size, page } kept by the caller; def: default size.
	 * Returns [ rows to show, pager node or '' ].
	 */
	pager(rows, pg, redraw, def) {
		if (!pg || rows.length <= 25)
			return [ rows, '' ];

		const size = pg.size || def;
		const last = Math.ceil(rows.length / size) - 1;

		pg.page = Math.max(0, Math.min(pg.page || 0, last));

		const start = pg.page * size;
		const end = Math.min(start + size, rows.length);
		const step = (icon, label, d, on) => E('button', { 'type': 'button', 'class': 'btn', 'aria-label': label, 'disabled': on ? null : '',
			'click': () => { pg.page += d; redraw(); } }, [ data.icon(icon) ]);

		return [ rows.slice(start, end), E('div', { 'class': 'u-tbl-bar' }, E('div', { 'class': 'u-tbl-pager' }, [
			step('chevron-left', _('Previous'), -1, pg.page > 0),
			E('span', {}, [ _('%d–%d of %d').format(start + 1, end, rows.length) ]),
			step('chevron-right', _('Next'), 1, pg.page < last),
			E('label', { 'class': 'u-tbl-pagesize' }, [ _('Rows per page'), E('select', { 'change': (ev) => { pg.size = +ev.target.value; pg.page = 0; redraw(); } },
				[ 25, 50, 100 ].map((n) => E('option', { 'value': n, 'selected': n == size ? '' : null }, [ String(n) ]))) ])
		])) ];
	},

	/*
	 * Stages a new order of every section of one type (sids; default: the
	 * rules). They take the places that type holds now, so sections of other
	 * types keep their positions; only sections out of place are moved.
	 */
	reorder(m, order, type) {
		const cur = uci.sections('firewall').map((s) => s['.name']);
		const rules = new Set(uci.sections('firewall', type || 'rule').map((r) => r['.name']));
		let i = 0;
		const want = cur.map((sid) => rules.has(sid) ? order[i++] : sid);

		if (want.join(' ') == cur.join(' '))
			return Promise.resolve();

		return this.commit(m, () => want.forEach((sid, n) => {
			if (cur[n] == sid)
				return;

			uci.move('firewall', sid, cur[n], false);
			cur.splice(cur.indexOf(sid), 1);
			cur.splice(n, 0, sid);
		}));
	},

	/* IPv4 / IPv6 / Built-In / Custom checkboxes */
	filters(f, redraw) {
		const box = (k, t) => E('label', { 'class': 'u-fcheck' }, [
			E('input', { 'type': 'checkbox', 'checked': f[k] !== false ? '' : null, 'change': (ev) => { f[k] = ev.target.checked; redraw(); } }), E('span', {}, [ t ]) ]);

		return E('div', { 'class': 'u-pfilt' }, [ box('v4', 'IPv4'), box('v6', 'IPv6'), box('builtin', _('Built-In')), box('custom', _('Custom')) ]);
	},

	/*
	 * Default for new connections between a pair, as fw4 stores it: the
	 * zone's input/output/forward policy, or a forwarding between two zones.
	 */
	pairForm(m, s, d, done) {
		const f = new set.Form();
		const b = m.base(s, d);
		const two = s != d && s != GW && d != GW;
		const gdef = m.defaultForward();
		const where = !two ? '' : _('Without permission the global default applies (%s).').format(ACTION[gdef] || gdef);

		f.radios('v', _('New Connections'), b, two ? [ [ 'ACCEPT', _('Allow All') ] ].concat(gdef == 'ACCEPT' ? [] : [ [ gdef, _('Block All') ] ])
			: VERDICTS.map(([ v ]) => [ v, v == 'ACCEPT' ? _('Allow All') : v == 'DROP' ? _('Block All') : _('Reject All') ]),
			{ help: `${where} ${_('Replies to allowed connections in the other direction always pass. The policies below are checked first.')}`.trim() });

		return E('div', { 'class': 'u-zpair' }, [ set.editor({ flat: true, form: f, back: done, saved: done, save: ({ v }) => v == b ? null : this.guard(m, () => {
			if (s == GW) set.put('firewall', m.zone(d)['.name'], 'output', v);
			else if (d == GW) set.put('firewall', m.zone(s)['.name'], 'input', v);
			else if (s == d) set.put('firewall', m.zone(s)['.name'], 'forward', v);
			else this.allow(s, d, v == 'ACCEPT');
		}) }) ]);
	},

	/* let zone s open connections to zone d, or stop it */
	allow(s, d, yes) {
		const cur = uci.sections('firewall', 'forwarding').filter((x) => x.src == s && x.dest == d);

		if (!yes)
			return cur.forEach((x) => uci.remove('firewall', x['.name']));

		if (cur.length)
			return cur.some(on) ? null : uci.unset('firewall', cur[0]['.name'], 'enabled');

		const sid = uci.add('firewall', 'forwarding');

		uci.set('firewall', sid, 'src', s);
		uci.set('firewall', sid, 'dest', d);
	},

	/* ---- staging ---- */

	/*
	 * Stage a change with fn(), then compare: when this browser could reach
	 * the router before and may not afterwards, ask first. Declined or
	 * failed, the change is dropped again.
	 */
	guard(m, fn) {
		const before = m.reach();

		return Promise.resolve().then(fn).then(() => {
			const after = m.reach();

			if (after == 'ok' || before == 'lost' || after == before)
				return;

			return confirmRisk(after == 'lost' ? _('After this change the firewall blocks new connections from this device to the router, including this page and SSH.')
				: _('This change blocks some connections to the router. If this device is one of them, this page and SSH stop working.'));
		}).catch((e) => {
			uci.unload('firewall');

			return uci.load('firewall').then(() => { throw e; });
		});
	},

	/* stage with fn() and save, as the editors do (switches in a table, a new
	   order). One after the other: a second switch must not get lost while the
	   first is being saved */
	commit(m, fn) {
		const run = () => this.guard(m, fn).then(() => uci.save()).then(() => set.staged());

		return saving = saving.then(run, run);
	},

	/* a failed action, in plain words */
	fail(e) {
		console.warn(e);
		ui.addNotification(null, E('p', {}, [ e?.message || _('The change was not saved.') ]), 'warning');
	},

	/* an on/off switch for section s in a table row; done() redraws */
	toggle(m, s, name, done) {
		const stop = (ev) => ev.stopPropagation();

		/* a label, so the whole tap area around the switch works on a phone */
		return E('label', { 'class': 'u-tap', 'click': stop, 'keydown': stop }, [ E('input', { 'type': 'checkbox', 'class': 'u-toggle', 'role': 'switch', 'checked': on(s) ? '' : null,
			'aria-label': _('%s enabled').format(name), 'change': (ev) => this.commit(m, () => set.put('firewall', s['.name'], 'enabled', ev.target.checked ? null : '0'))
				.catch((e) => this.fail(e)).then(done) }) ]);
	},

	/* the editors open in the right-hand drawer over the page. o is
	   set.editor's options; back() redraws the page after a save or
	   removal, and closing the drawer leaves the page as it was */
	host(m, title, o, back) {
		return cui.drawer(title, (close) => set.editor(Object.assign({ title }, o, {
			save: (v) => this.guard(m, () => o.save(v)),
			remove: o.remove ? () => this.guard(m, o.remove) : null,
			back: () => { close(); back(); },
			saved: () => { close(); back(); }
		})));
	},

	/* ---- rows several editors share ---- */

	/* The conditions fw4 matches the same way for rules, port forwards and
	 * NAT rules: a schedule, a rate limit, a mark and logging. s: the section
	 * or null; o.limit (default on), o.log (default on). */
	extraRows(f, s, o) {
		const days = list(s?.weekdays);
		const not = days[0]?.[0] == '!';
		const names = days.map((d) => d.replace(/^!/, '').slice(0, 3).toLowerCase());
		const picked = DAYS.map(([ d ]) => d).filter((d) => days.length && (names.indexOf(d.toLowerCase()) >= 0) != not);
		const timed = !!(days.length || s?.start_time || s?.stop_time || s?.start_date || s?.stop_date);
		const show = (v) => v.sched == 'on';
		const lim = parseLimit(s?.limit);

		f.radios('sched', _('Schedule'), timed ? 'on' : 'always', [ [ 'always', _('Always') ], [ 'on', _('Scheduled') ] ]);
		f.multi('weekdays', _('Days'), picked, DAYS, { show, help: _('None picked: every day.') });
		f.input('start_time', _('From'), s?.start_time || '', { show, placeholder: '08:00', validate: vTime });
		f.input('stop_time', _('To'), s?.stop_time || '', { show, placeholder: '17:00',
			validate: (v, a) => vTime(v) || (v || a.start_time || a.weekdays.length || a.start_date || a.stop_date ? null : _('Pick days, times or dates.')) });
		f.input('start_date', _('First Day'), s?.start_date || '', { show, placeholder: '2030-01-01', validate: vDate });
		f.input('stop_date', _('Last Day'), s?.stop_date || '', { show, placeholder: '2030-01-31',
			validate: (v, a) => vDate(v) || (v && a.start_date && v < a.start_date ? _('The last day is before the first day.') : null) });
		f.check('utc_time', _('Time Zone'), s?.utc_time == '1', _('Times are in UTC'), { show, help: _('Off: the router\'s own time zone.') });

		f.fold();

		if (o?.limit !== false) {
			f.input('limit_n', _('Rate Limit'), lim.n, { adv: true, placeholder: _('no limit'), validate: vNum,
				help: _('Matches only up to this rate; anything faster goes on to the next policy.') });
			f.select('limit_unit', '', lim.unit, UNITS, { adv: true, show: (v) => !!v.limit_n });
			f.input('limit_burst', _('Burst'), s?.limit_burst || '', { adv: true, show: (v) => !!v.limit_n, placeholder: '5', validate: vNum, help: _('Packets let through before the limit starts to count.') });
		}

		f.input('mark', _('Match Mark'), s?.mark || '', { adv: true, placeholder: '0x1/0xff', validate: (v) => v && v != s?.mark ? vMark(v) : null,
			help: _('Only traffic another policy has marked with this value.') });

		if (o?.log !== false)
			f.check('log', _('Logging'), !!s?.log && s.log != '0', _('Write matching connections to the log'), { adv: true });
	},

	saveExtra(sid, s, v) {
		const put = (k, x) => set.put('firewall', sid, k, x);
		const sched = v.sched == 'on';
		const all = v.weekdays.length == DAYS.length;
		const was = list(s?.weekdays);

		/* fw4 reads the days as one option, not a list; an unchanged choice keeps its spelling */
		if (!(sched && was.length && this.dayKey(was) == this.dayKey(v.weekdays)))
			put('weekdays', sched && !all ? v.weekdays.join(' ') : null);

		[ 'start_time', 'stop_time', 'start_date', 'stop_date' ].forEach((k) => put(k, sched ? v[k] : null));
		put('utc_time', sched && v.utc_time ? '1' : null);

		if ('limit_n' in v) {
			put('limit', limitVal(s?.limit, v.limit_n, v.limit_unit));
			put('limit_burst', v.limit_n ? v.limit_burst : null);
		}

		put('mark', v.mark);

		if ('log' in v && v.log != (!!s?.log && s.log != '0'))
			put('log', v.log ? '1' : null);
	},

	/* the days a stored or picked list stands for, in one spelling */
	dayKey(l) {
		const not = l[0]?.[0] == '!';
		const names = l.map((d) => d.replace(/^!/, '').slice(0, 3).toLowerCase());

		return DAYS.map(([ d ]) => d).filter((d) => (names.indexOf(d.toLowerCase()) >= 0) != not).join(' ');
	},

	/* the objects a policy can match, as select choices */
	objects(extra) {
		const n = uci.sections('firewall', 'ipset').filter((x) => x.name).map((x) => [ x.name, on(x) ? x.name : `${x.name} (${_('disabled')})` ]);

		return extra && !n.some(([ k ]) => k == extra) ? n.concat([ [ extra, `${extra} (${_('missing')})` ] ]) : n;
	},

	/* a policy that uses a disabled or missing object is skipped by the firewall */
	vObject: (n) => uci.sections('firewall', 'ipset').some((x) => x.name == n && on(x)) ? null : _('This object is disabled or missing, so the policy would do nothing. Enable it under Objects.'),

	/* ---- editors ---- */

	/* the settings that apply to every zone */
	defaultsForm(m, back) {
		const f = new set.Form();
		const d = m.defaults();
		const synKey = d.synflood_protect != null ? 'synflood_protect' : 'syn_flood';
		const pol = (k) => m.policy(null, k);

		f.check('syn', _('SYN Flood Protection'), d[synKey] == '1', _('Limit how fast new connections to the router may arrive'), { toggle: true });
		f.check('invalid', _('Drop Invalid Packets'), d.drop_invalid == '1', _('Discard packets that belong to no known connection'), { toggle: true,
			help: _('Can break traffic that takes a different way back, e.g. with a second router in the network.') });
		f.fold(_('Default Policies'));
		f.radios('input', _('To Gateway'), pol('input'), VERDICTS, { adv: true, help: _('For traffic to the router from networks in no zone.') });
		f.radios('output', _('From Gateway'), pol('output'), VERDICTS, { adv: true, help: _('For traffic from the router to networks in no zone. Anything but Allow can cut the router off from the Internet.') });
		f.radios('forward', _('Between Zones'), pol('forward'), VERDICTS, { adv: true, help: _('For traffic between zones that no policy and no zone permission covers. Allow opens every zone to every other, the Internet included.') });

		return set.editor({ flat: true, form: f, back, saved: back, save: (v) => this.guard(m, () => {
			const sid = d['.name'] || uci.add('firewall', 'defaults');
			const put = (k, x) => set.put('firewall', sid, k, x);

			if (v.syn != (d[synKey] == '1')) put(synKey, v.syn ? '1' : '0');
			if (v.invalid != (d.drop_invalid == '1')) put('drop_invalid', v.invalid ? '1' : '0');

			[ 'input', 'output', 'forward' ].forEach((k) => { if (v[k] != pol(k)) put(k, v[k]); });
		}) });
	},

	/* fw4 zone; z: section or null; back() */
	editZone(m, z, back) {
		const f = new set.Form();
		const name = z?.name;
		const fixed = z && m.builtin(name);
		const ifs = uci.sections('network', 'interface').filter((s) => s['.name'] != 'loopback');
		const mine = m.nets(z);
		const taken = m.zones().map((x) => x.name).filter((x) => x != name);
		const refs = (n) => [ 'forwarding', 'rule', 'redirect', 'nat' ].reduce((a, t) => a.concat(uci.sections('firewall', t).filter((x) => x.src == n || x.dest == n)), []);
		const others = m.zones().filter((x) => x.name != name).map((x) => [ x.name, m.label(x.name) ]);
		const outTo = others.map(([ n ]) => n).filter((n) => z ? m.forwardings(name, n).length : n == set.WAN_ZONE);
		const inFrom = others.map(([ n ]) => n).filter((n) => z && m.forwardings(n, name).length);
		const vSubnets = (v) => v ? vAddrs(v) : null;

		if (fixed)
			f.text(_('Zone Name'), E('span', {}, [ m.label(name) ]), { help: _('Built-in zone: it can be edited but not renamed or removed.') });
		else
			f.input('name', _('Zone Name'), name || '', { placeholder: 'iot', help: _('Letters, digits and _, at most %d characters.').format(set.ZONE_NAME_MAX),
				validate: (v) => !ZONE_NAME.test(v) ? _('Use 1-%d letters, digits or _, not starting with a digit.').format(set.ZONE_NAME_MAX) : taken.indexOf(v) >= 0 ? _('This name is already used.') : null });

		f.multi('network', _('Networks'), mine, ifs.map((s) => {
			const other = set.zoneOf(s['.name']);

			return [ s['.name'], `${data.netLabel(s['.name'])}${other && other.name != name ? ` (${_('in %s').format(m.label(other.name))})` : ''}` ];
		}), { help: _('A network belongs to one zone; picking it here moves it out of its current zone.') });

		if (others.length) {
			f.multi('to', _('May Connect To'), outTo, others, { help: _('Zones that devices in this zone may open connections to. Replies always pass.') });
			f.multi('from', _('Reachable From'), inFrom, others, { help: _('Zones whose devices may open connections into this zone.') });
		}

		f.fold();
		f.head(_('Default Policies'), { adv: true });
		f.radios('input', _('To Gateway'), m.policy(z, 'input', 'ACCEPT'), VERDICTS, { adv: true, help: _('New connections from this zone to the router itself, such as DNS and this page.') });
		f.radios('output', _('From Gateway'), m.policy(z, 'output', 'ACCEPT'), VERDICTS, { adv: true, help: _('New connections from the router into this zone.') });
		f.radios('forward', _('Within Zone'), m.policy(z, 'forward', 'REJECT'), VERDICTS, { adv: true, help: _('Traffic between the networks of this zone.') });

		f.head(_('NAT'), { adv: true });
		f.check('masq', _('Masquerading'), z?.masq == '1', _('Give traffic leaving through this zone the router\'s IPv4 address'), { adv: true, help: _('Needed for zones that lead to the Internet.') });
		f.input('masq_src', _('Only From'), list(z?.masq_src).join(' '), { adv: true, show: (v) => v.masq, placeholder: _('any source'), validate: vSubnets, help: _('Masquerade only these source subnets; ! in front leaves one out.') });
		f.input('masq_dest', _('Only To'), list(z?.masq_dest).join(' '), { adv: true, show: (v) => v.masq, placeholder: _('any destination'), validate: vSubnets });
		f.check('masq6', _('IPv6 Masquerading'), z?.masq6 == '1', _('Do the same for IPv6'), { adv: true, help: _('Rarely needed: IPv6 devices normally have their own public addresses.') });
		f.check('masq_allow_invalid', _('Asymmetric Routes'), z?.masq_allow_invalid == '1', _('Let packets of unknown connections leave untranslated'), { adv: true, show: (v) => v.masq || v.masq6 });
		f.check('mtu_fix', _('MSS Clamping'), z?.mtu_fix == '1', _('Fit TCP packets to the connection\'s size limit'), { adv: true, help: _('Keeps websites loading over PPPoE, VPNs and mobile connections.') });

		f.head(_('Matching'), { adv: true });
		f.select('family', _('IP Version'), z?.family && z.family != 'any' ? z.family : 'any', FAMILIES, { adv: true });
		f.input('device', _('Extra Devices'), list(z?.device).join(' '), { adv: true, placeholder: 'tun0 ppp+', validate: (v) => list(v).every((x) => DEVICE.test(x)) ? null : _('Device names such as tun0; a + at the end stands for any ending.'),
			help: _('Network devices that belong to no network, e.g. of a VPN started by hand.') });
		f.input('subnet', _('Extra Subnets'), list(z?.subnet).join(' '), { adv: true, placeholder: '10.20.0.0/16', validate: vSubnets, help: _('Counts only traffic from or to these addresses as part of the zone.') });
		f.check('log', _('Logging'), !!(+z?.log & 1), _('Write rejected and dropped connections to the log'), { adv: true });
		f.input('log_limit', _('Log Limit'), parseLimit(z?.log_limit).n, { adv: true, show: (v) => v.log, placeholder: _('no limit'), validate: vNum, help: _('Entries per minute.') });

		const n = name ? refs(name).length : 0;

		return this.host(m, z ? m.label(name) : _('Create Zone'), {
			creating: !z,
			saveLabel: !z ? _('Create') : null,
			untilDirty: true,
			note: !z ? _('A new zone is closed to every zone except the ones you allow here.') : null,
			form: f,
			save: (v) => {
				const zn = fixed ? name : v.name;
				const sid = z ? z['.name'] : uci.add('firewall', 'zone');
				const put = (k, x) => set.put('firewall', sid, k, x);
				/* a switch: stored only when it changed */
				const flag = (k) => { if (v[k] != (z?.[k] == '1')) put(k, v[k] ? '1' : z?.[k] != null ? '0' : null); };
				const words = (k, val) => { if (list(val).join(' ') != list(z?.[k]).join(' ')) put(k, list(val)); };

				if (!fixed && zn != name) {
					put('name', zn);

					if (name) {
						refs(name).forEach((x) => [ 'src', 'dest' ].forEach((k) => { if (x[k] == name) uci.set('firewall', x['.name'], k, zn); }));
						uci.sections('firewall', 'redirect').filter((x) => list(x.reflection_zone).indexOf(name) >= 0)
							.forEach((x) => uci.set('firewall', x['.name'], 'reflection_zone', list(x.reflection_zone).map((k) => k == name ? zn : k)));
					}
				}

				/* networks: move picked ones out of other zones */
				v.network.forEach((net) => m.zones().forEach((o) => {
					if (o['.name'] != sid && m.nets(o).indexOf(net) >= 0)
						set.put('firewall', o['.name'], 'network', m.nets(o).filter((x) => x != net));
				}));

				if (v.network.slice().sort().join(' ') != mine.slice().sort().join(' '))
					put('network', v.network);

				[ [ 'input', 'ACCEPT' ], [ 'output', 'ACCEPT' ], [ 'forward', 'REJECT' ] ].forEach(([ k, def ]) => { if (!z || v[k] != m.policy(z, k, def)) put(k, v[k]); });
				[ 'masq', 'masq6', 'masq_allow_invalid', 'mtu_fix' ].forEach(flag);
				[ 'masq_src', 'masq_dest', 'device', 'subnet' ].forEach((k) => words(k, v[k]));
				if (v.family != (z?.family || 'any')) put('family', v.family == 'any' ? null : v.family);
				/* bit 1: the filter table; keep the others */
				if (v.log != !!(+z?.log & 1)) put('log', String((+z?.log || 0) ^ 1) == '0' ? null : String((+z?.log || 0) ^ 1));
				put('log_limit', v.log ? limitVal(z?.log_limit, v.log_limit, v.log_limit == parseLimit(z?.log_limit).n ? parseLimit(z?.log_limit).unit : 'minute') : null);

				others.forEach(([ o ]) => {
					if ((v.to.indexOf(o) >= 0) != (!!z && outTo.indexOf(o) >= 0)) this.allow(zn, o, v.to.indexOf(o) >= 0);
					if ((v.from.indexOf(o) >= 0) != (inFrom.indexOf(o) >= 0)) this.allow(o, zn, v.from.indexOf(o) >= 0);
				});
			},
			remove: z && !fixed ? () => {
				refs(name).forEach((x) => uci.remove('firewall', x['.name']));
				uci.remove('firewall', z['.name']);
			} : null,
			removeLabel: _('Remove Zone'),
			removeText: n ? _('Remove zone %s and the %d permissions, policies and port forwards that use it?').format(m.label(name), n) : _('Remove zone %s?').format(m.label(name))
		}, back);
	},

	/* fw4 rule; r: section or null; pre: { src, dest } for a new one */
	editRule(m, r, pre, back) {
		const f = new set.Form();
		const zones = m.order().map((n) => [ n, m.label(n) ]).concat([ [ ANY, _('Any Zone') ] ]);
		const [ src0, dest0 ] = r ? m.ends(r) : [ pre?.src || 'lan', pre?.dest || 'wan' ];
		/* fw4 renders a rule without target as a bare match (counter only) */
		const tgt = (r ? (r.target || 'NONE') : 'DROP').toUpperCase();
		const known = RULE_TARGETS.some(([ k ]) => k == tgt);
		/* Objects (Policy Engine › Objects, fw4 ipsets): one per rule */
		const so = setOf(r);
		const objs = this.objects(so?.name);
		const ob = (d) => so && so.dir == d;
		const sk = ob('src') ? 'object' : list(r?.src_ip).length && list(r?.src_mac).length ? 'both' : list(r?.src_mac).length ? 'mac' : list(r?.src_ip).length ? 'ip' : 'any';
		/* a new policy matches every protocol, as UniFi's; fw4's own default for a rule without proto is TCP/UDP */
		const pk = r ? protoKey(r) : 'all';
		const pv = (v) => v.proto == 'custom' ? v.proto_custom : v.proto;
		const tcpudp = (v) => ports(pv(v));
		const icmp = (v) => /icmp/.test(pv(v));
		const types = list(r?.icmp_type);
		const setMark = r?.set_mark || r?.set_xmark || '';

		f.input('name', _('Name'), r?.name || '', { validate: (v) => v ? null : _('Enter a name.') });
		f.check('enabled', _('Enabled'), r ? on(r) : true);

		f.head(_('Source Zone'));
		f.select('src', '', src0, zones);
		f.radios('src_kind', '', sk, [ [ 'any', _('Any') ], [ 'ip', _('IP') ], [ 'mac', _('MAC') ], [ 'both', _('IP and MAC') ], [ 'object', _('Object'), !objs.length ] ]);
		f.select('src_obj', '', ob('src') ? so.name : objs[0]?.[0] || '', objs, { show: (v) => v.src_kind == 'object', validate: this.vObject });
		f.check('src_not', '', ob('src') && so.neg, _('Everything except this object'), { show: (v) => v.src_kind == 'object' });
		f.input('src_ip', '', list(r?.src_ip).join(' '), { show: (v) => v.src_kind == 'ip' || v.src_kind == 'both', placeholder: '192.168.1.20 192.168.1.0/24',
			help: _('Addresses or subnets, separated by spaces; ! in front leaves one out.'), validate: (v) => v ? vAddrs(v) : _('Enter one or more addresses.') });
		f.input('src_mac', '', list(r?.src_mac).join(' '), { show: (v) => v.src_kind == 'mac' || v.src_kind == 'both', placeholder: '02:00:00:00:00:01',
			validate: (v) => v && list(v).every((x) => data.MAC.test(x.replace(/^!/, ''))) ? null : _('MAC addresses like 02:00:00:00:00:01.') });
		f.input('src_port', _('Source Port'), list(r?.src_port).join(' '), { show: tcpudp, placeholder: _('any'), validate: vPorts });

		f.head(_('Action'));

		if (known)
			f.select('target', '', tgt, RULE_TARGETS, { help: _('Block drops packets silently; Reject answers with an error so the sender knows at once.'),
				validate: (v, a) => v == 'NOTRACK' && (a.src == GW || a.src == ANY) ? _('Pick one source zone for this action.') : null });
		else
			f.text('', _('%s (kept as is)').format(ACTION[tgt] || tgt));

		f.input('set_mark', _('Mark'), setMark, { show: (v) => v.target == 'MARK', placeholder: '0x1/0xff', validate: (v) => v == setMark && v ? null : vMark(v, true),
			help: _('A number other policies and policy-based routes can match.') });
		f.select('set_dscp', _('Priority Class'), r?.set_dscp || 'EF', this.dscpChoices(r?.set_dscp), { show: (v) => v.target == 'DSCP' });

		f.head(_('Destination Zone'));
		f.select('dest', '', dest0, zones, { validate: (v, all) => v == GW && all.src == GW ? _('Source and destination cannot both be the gateway.') : null });
		f.radios('dest_kind', '', ob('dest') ? 'object' : list(r?.dest_ip).length ? 'ip' : 'any', [ [ 'any', _('Any') ], [ 'ip', _('IP') ], [ 'object', _('Object'), !objs.length ] ],
			{ validate: (v, a) => v == 'object' && a.src_kind == 'object' ? _('A policy can use one object: pick it for the source or the destination.') : null });
		f.select('dest_obj', '', ob('dest') ? so.name : objs[0]?.[0] || '', objs, { show: (v) => v.dest_kind == 'object',
			validate: (n) => this.vObject(n) || (list(uci.sections('firewall', 'ipset').filter((x) => x.name == n)[0]?.match).some((x) => /mac$/.test(x)) ? _('A device object can only be a source.') : null) });
		f.check('dest_not', '', ob('dest') && so.neg, _('Everything except this object'), { show: (v) => v.dest_kind == 'object' });
		f.input('dest_ip', '', list(r?.dest_ip).join(' '), { show: (v) => v.dest_kind == 'ip', placeholder: '192.168.1.20', validate: (v) => v ? vAddrs(v) : _('Enter one or more addresses.') });
		f.input('dest_port', _('Destination Port'), list(r?.dest_port).join(' '), { show: tcpudp, placeholder: _('any'), validate: vPorts, help: _('Ports or ranges, e.g. 443 8000-8080.') });

		f.head('');
		f.radios('family', _('IP Version'), r?.family || 'any', FAMILIES, {
			validate: (v, all) => {
				const fams = (k, on) => on ? list(all[k]).map(family) : [];
				const s = fams('src_ip', all.src_kind == 'ip' || all.src_kind == 'both');
				const d = fams('dest_ip', all.dest_kind == 'ip');
				const both = s.concat(d);

				if (v == 'ipv4' && both.indexOf(6) >= 0) return _('IPv6 addresses in an IPv4 policy.');
				if (v == 'ipv6' && both.indexOf(4) >= 0) return _('IPv4 addresses in an IPv6 policy.');
				if (s.length && d.length && !s.some((x) => d.indexOf(x) >= 0)) return _('Source and destination addresses are of different IP versions.');
				if (all.proto == 'custom' && /\b(icmpv6|ipv6-icmp)\b/i.test(all.proto_custom) && v == 'ipv4') return _('ICMPv6 needs IPv6.');

				return null;
			} });
		f.select('proto', _('Protocol'), pk, PROTO, { validate: (v, a) => {
			const o = uci.sections('firewall', 'ipset').filter((x) => x.name == (a.src_kind == 'object' ? a.src_obj : a.dest_kind == 'object' ? a.dest_obj : null))[0];

			return o && list(o.match).some((x) => /port$/.test(x)) && !(v == 'tcp' || v == 'udp' || v == PROTO_DEFAULT) ? _('This object holds ports: pick TCP, UDP or both.') : null;
		} });
		f.input('proto_custom', '', pk == 'custom' ? list(r.proto).join(' ') : '', { show: (v) => v.proto == 'custom', placeholder: 'esp gre',
			validate: (v) => v && list(v).every((x) => /^!?[a-z][a-z0-9-]*$|^!?\d{1,3}$/i.test(x)) ? null : _('Protocol names or numbers, e.g. esp 47.') });
		f.multi('icmp', _('ICMP Types'), types.filter((t) => ICMP.some(([ k ]) => k == t)), ICMP, { show: icmp, help: _('None picked: every type.') });
		f.input('icmp_more', _('Other Types'), types.filter((t) => !ICMP.some(([ k ]) => k == t)).join(' '), { show: icmp, placeholder: '3/4',
			validate: (v) => list(v).every((x) => /^\d{1,3}(\/\d{1,3})?$/.test(x) || types.indexOf(x) >= 0) ? null : _('Type numbers, with a code if needed, e.g. 3 or 3/4.') });

		this.extraRows(f, r);
		f.input('log_limit', _('Log Limit'), parseLimit(r?.log_limit).n, { adv: true, show: (v) => v.log, placeholder: _('no limit'), validate: vNum, help: _('Entries per minute.') });
		f.select('dscp', _('Match Priority Class'), r?.dscp || '', [ [ '', _('Any') ] ].concat(this.dscpChoices(r?.dscp)), { adv: true });
		f.input('device', _('Network Device'), list(r?.device).join(' '), { adv: true, placeholder: _('any'), validate: (v) => !v || DEVICE.test(v) ? null : _('One device name such as eth1 or tun0.'),
			help: _('Narrows the policy to one device of the zone.') });
		f.radios('direction', '', /^(1|out)$/.test(r?.direction || '') ? 'out' : 'in', [ [ 'in', _('Arriving on it') ], [ 'out', _('Leaving through it') ] ], { adv: true, show: (v) => !!v.device });

		return this.host(m, r ? (r.name || _('Firewall Policy')) : _('Create Policy'), {
			creating: !r,
			saveLabel: !r ? _('Add Policy') : null,
			note: !r ? _('Policies are checked from top to bottom and a new one goes last. Use Reorder to move it up.') : null,
			form: f,
			save: (v) => {
				const sid = r ? r['.name'] : uci.add('firewall', 'rule');
				const put = (k, x) => set.put('firewall', sid, k, x);
				const p = pv(v);

				put('name', v.name);
				put('enabled', v.enabled ? (r?.enabled == '1' ? '1' : null) : '0');

				if (known) {
					put('target', v.target);
					if (v.target != 'MARK' || v.set_mark != setMark) {
						put('set_xmark', null);
						put('set_mark', v.target == 'MARK' ? v.set_mark : null);
					}
					put('set_dscp', v.target == 'DSCP' ? v.set_dscp : null);
				}

				/* src unset = router; dest unset = router when src is set, else any */
				put('src', v.src == GW ? null : v.src);
				put('dest', v.dest == GW || (v.dest == ANY && v.src == GW && r && !r.src && !r.dest) ? null : v.dest);
				put('src_ip', v.src_kind == 'ip' || v.src_kind == 'both' ? list(v.src_ip) : null);
				put('src_mac', v.src_kind == 'mac' || v.src_kind == 'both' ? list(v.src_mac) : null);
				put('src_port', tcpudp(v) ? list(v.src_port) : null);
				put('dest_ip', v.dest_kind == 'ip' ? list(v.dest_ip) : null);
				put('dest_port', tcpudp(v) ? list(v.dest_port) : null);
				put('family', v.family == 'any' ? null : v.family);
				put('proto', protoVal(r, p));
				put('icmp_type', icmp(v) ? v.icmp.concat(list(v.icmp_more)) : null);
				this.putObject(sid, so, v.src_kind == 'object' ? { name: v.src_obj, dir: 'src', neg: v.src_not } : v.dest_kind == 'object' ? { name: v.dest_obj, dir: 'dest', neg: v.dest_not } : null);

				this.saveExtra(sid, r, v);
				put('log_limit', v.log ? limitVal(r?.log_limit, v.log_limit, v.log_limit == parseLimit(r?.log_limit).n ? parseLimit(r?.log_limit).unit : 'minute') : null);
				put('dscp', v.dscp);
				put('device', v.device);
				if (!v.device || v.direction != (/^(1|out)$/.test(r?.direction || '') ? 'out' : 'in')) put('direction', v.device && v.direction == 'out' ? 'out' : null);
			},
			remove: r ? () => uci.remove('firewall', r['.name']) : null,
			removeLabel: _('Remove Policy'),
			removeText: r ? _('Remove the policy %s?').format(r.name || '') : null
		}, back);
	},

	/* store a policy's object ("[!]name src|dest"); an unchanged one keeps its spelling */
	putObject(sid, was, want) {
		if (want && was && want.name == was.name && want.dir == was.dir && !!want.neg == was.neg)
			return;

		set.put('firewall', sid, 'ipset', want ? `${want.neg ? '!' : ''}${want.name} ${want.dir}` : null);
	},

	dscpChoices(cur) {
		const c = [ [ 'EF', _('EF (voice)') ], [ 'CS6', _('CS6 (network control)') ], [ 'CS5', 'CS5' ], [ 'AF41', _('AF41 (video calls)') ], [ 'CS4', 'CS4' ], [ 'AF31', 'AF31' ], [ 'CS3', 'CS3' ],
			[ 'AF21', 'AF21' ], [ 'CS2', 'CS2' ], [ 'CS0', _('CS0 (normal)') ], [ 'CS1', _('CS1 (background)') ], [ 'LE', _('LE (lowest)') ] ];

		return cur && !c.some(([ k ]) => k == cur) ? c.concat([ [ cur, cur ] ]) : c;
	}
});
