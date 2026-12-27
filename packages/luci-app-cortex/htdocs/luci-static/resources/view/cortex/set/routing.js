'use strict';
'require view';
'require dom';
'require rpc';
'require uci';
'require cortex.set as set';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.fw as fw';
'require cortex.zwan as zwan';

/*
 * Settings > Policy Engine > Routing Table (UniFi Network 11.1): the routes
 * the kernel holds (zentra.sec routes; without that, netifd's interface
 * dump), typed Connected, Static, Policy Based or VPN, with filters by type,
 * IP version, interface and state. Static routes configured but not
 * installed are listed too. Below: the policy-based routes (ip rules) set
 * here and, read-only, every rule the kernel holds with who made it.
 * Licensed to the public under the Apache License 2.0.
 */

const callRoutes = rpc.declare({ object: 'zentra.sec', method: 'routes', expect: { '': {} } });

/* routes through these count as VPN routes: set.VPN_PROTO. GRE and VXLAN
   are plain tunnels, not VPNs (owner, 2026-12-08). */
const VPN = set.VPN_PROTO;
const SKIP = /^(local|broadcast|anycast|multicast|nat)$/;
/* routes that drop traffic instead of passing it on */
const DROPS = [ [ 'blackhole', _('Drop Silently') ], [ 'unreachable', _('Answer Unreachable') ], [ 'prohibit', _('Answer Prohibited') ], [ 'throw', _('Skip This Table') ] ];
const isDrop = (t) => DROPS.some(([ k ]) => k == t);
const NAMED = [ 'main', 'default', 'local' ];
const u32 = (v, min) => /^\d{1,10}$/.test(v) && +v >= min && +v <= 0xffffffff;
const vTable = (v) => !v || NAMED.indexOf(v) >= 0 || u32(v, 1) ? null : _('A table number, or main.');
const vNet = (v, six) => {
	const m = /^([^/\s]+)(?:\/(\d{1,3}))?$/.exec(v || '');

	return m && (data.IP4.test(m[1]) ? !six && +(m[2] || 0) <= 32 : data.isIp6(m[1]) && six && +(m[2] || 0) <= 128);
};
const TYPES = [ [ 'all', _('All Routes') ], [ 'connected', _('Connected') ], [ 'static', _('Static') ], [ 'pbr', _('Policy Based') ], [ 'vpn', _('VPN') ] ];
const TNAME = Object.fromEntries(TYPES);

const v6 = (a) => String(a).indexOf(':') >= 0;
const norm = (d) => d == 'default' ? null : d.indexOf('/') >= 0 ? d : `${d}/${v6(d) ? 128 : 32}`;

/* "a.b.c.d" + 24 -> "a.b.c.0/24" (IPv4 only; IPv6 as given) */
function net(addr, mask) {
	if (v6(addr)) return `${addr}/${mask}`;

	const n = data.ip2n(addr);

	return n == null ? `${addr}/${mask}` : `${data.n2ip(data.netOf(n, mask))}/${mask}`;
}

/* a UCI static route's destination as the kernel shows it */
function target(s) {
	const fam6 = s['.type'] == 'route6';
	const t = s.target || (fam6 ? '::/0' : '0.0.0.0/0');

	return t.indexOf('/') >= 0 ? t : s.netmask ? `${t}/${set.mask2bits(s.netmask)}` : `${t}/${fam6 ? 128 : 32}`;
}

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'network', 'firewall' ]), set.ifaces(), set.quiet(callRoutes(), {}), zwan.loadWaiting() ]);
	},

	render([ , , ifaces, live ]) {
		this.ifaces = ifaces || [];
		this.live = live.route4 != null || live.route6 != null ? this.parse(live.route4 || '', false).concat(this.parse(live.route6 || '', true)) : this.fromDump();
		this.mwan = live.multiwan;
		this.kernel = live.rule4 != null || live.rule6 != null ? this.parseRules(live.rule4, false).concat(this.parseRules(live.rule6, true)) : null;
		this.type = 'all';
		this.sel = { fam: new Set(), iface: new Set(), state: new Set() };
		this.pg = {};
		this.root = E('div', { 'class': 'u-set u-pt' });
		this.list();

		const h = /^#(route|rule)=(.+)$/.exec(location.hash);
		const s = h ? uci.get('network', decodeURIComponent(h[2])) : null;

		if (location.hash) {
			const what = location.hash;

			history.replaceState(null, '', location.pathname);

			if (what == '#new' || (h?.[1] == 'route' && s)) this.edit(s);
			else if (what == '#newrule' || (h?.[1] == 'rule' && s)) this.editRule(s);
		}

		return this.root;
	},

	/* `ip rule show`: "2010:\toif eth1 lookup 201" -> { prio, text, six } */
	parseRules(text, six) {
		return String(text || '').split('\n').map((l) => /^(\d+):\s+(.*?)\s*$/.exec(l)).filter(Boolean).map((m) => ({ prio: +m[1], text: m[2], six }));
	},

	/* who made a kernel rule */
	owner(r) {
		const x = this.mwan;

		if (x && r.prio >= x.prio && r.prio < x.prio + x.span) return _('Multi-WAN');
		if (this.rules().some((s) => +s.priority == r.prio && (s['.type'] == 'rule6') == r.six)) return _('This page');

		return _('System');
	},

	rules: () => uci.sections('network', 'rule').concat(uci.sections('network', 'rule6')),

	/* `ip route show table all` -> [{ dest, via, dev, table, metric, proto }] */
	parse(text, six) {
		return text.split('\n').map((l) => l.trim().split(/\s+/)).filter((t) => t[0] && !SKIP.test(t[0]) && (!isDrop(t[0]) || t[1])).map((t) => {
			const drop = isDrop(t[0]) ? t.shift() : null;
			const r = { dest: t[0], drop };

			for (let i = 1; i < t.length - 1; i++)
				if (/^(via|dev|table|metric|proto|from)$/.test(t[i])) r[t[i]] = t[++i];

			r.dest = r.dest == 'default' ? (six ? '::/0' : '0.0.0.0/0') : norm(r.dest);

			return r;
		}).filter((r) => (r.dev || r.drop) && r.table != 'local' && !/^(fe80::\/64|ff00::\/8)$/.test(r.dest));
	},

	/* netifd's view: the subnets and the routes of the interfaces that are up */
	fromDump() {
		const out = [];

		this.ifaces.filter((i) => i.up && i.interface != 'loopback').forEach((i) => {
			const dev = i.l3_device || i.device;

			(i['ipv4-address'] || []).concat(i['ipv6-address'] || []).forEach((a) => a.mask && out.push({ dest: net(a.address, a.mask), dev, proto: 'kernel' }));
			(i.route || []).forEach((r) => out.push({ dest: `${r.target}/${r.mask}`, via: /^(0\.0\.0\.0|::)$/.test(r.nexthop) ? null : r.nexthop, dev, metric: r.metric, table: r.table }));
		});

		return out;
	},

	ifOf(dev) {
		return this.ifaces.filter((i) => i.l3_device == dev || i.device == dev)[0];
	},

	/* a routing table for people: Multi-WAN keeps one per connection */
	tableName(t) {
		const x = this.mwan;

		return x && +t >= x.table && +t < x.table + x.wans ? _('Multi-WAN table %s').format(t) : _('Table %s').format(t);
	},

	rows() {
		const statics = uci.sections('network', 'route').concat(uci.sections('network', 'route6'));
		const seen = new Set();
		const rows = this.live.map((r) => {
			const ifc = this.ifOf(r.dev);
			const st = statics.filter((s) => target(s) == r.dest && s.disabled != '1' && (r.drop ? s.type == r.drop : !isDrop(s.type) && (!s.interface || s.interface == ifc?.interface)))[0];

			if (st) seen.add(st['.name']);

			/* a route in a table of its own: policy based */
			const pbr = !data.isMainTable(r.table);

			return { dest: r.dest, via: r.via || '', iface: r.drop ? '' : ifc ? data.netLabel(ifc.interface) : r.dev, metric: r.metric || '', s: st, installed: true,
				type: st ? 'static' : VPN.test(ifc?.proto || '') ? 'vpn' : pbr ? 'pbr' : 'connected',
				desc: [ r.drop ? DROPS.filter(([ k ]) => k == r.drop)[0][1] : '', pbr ? this.tableName(r.table) : '' ].filter(Boolean).join(' · ') };
		});

		statics.filter((s) => !seen.has(s['.name'])).forEach((s) => rows.push({ dest: target(s), via: s.gateway || '', iface: data.netLabel(s.interface || ''),
			metric: s.metric || '', s, installed: false, type: 'static', desc: s.disabled == '1' ? _('Disabled') : zwan.waits('network', s['.name']) ? zwan.WAITS : _('Interface down') }));

		return rows;
	},

	list() {
		const all = this.rows();
		const vals = { fam: (r) => v6(r.dest) ? 'IPv6' : 'IPv4', iface: (r) => r.iface, state: (r) => r.installed ? _('Installed') : _('Not Installed') };
		const typed = all.filter((r) => this.type == 'all' || r.type == this.type);
		const pass = (r, skip) => Object.keys(vals).every((k) => k == skip || !this.sel[k].size || this.sel[k].has(vals[k](r)));
		const rows = typed.filter((r) => pass(r));
		const redraw = () => { this.pg.page = 0; this.list(); };
		const n = (t) => all.filter((r) => t == 'all' || r.type == t).length;
		const facet = (k, title) => {
			const cnt = new Map();

			typed.filter((r) => pass(r, k)).forEach((r) => cnt.set(vals[k](r), (cnt.get(vals[k](r)) || 0) + 1));
			this.sel[k].forEach((v) => cnt.has(v) || cnt.set(v, 0));

			return cnt.size ? cui.group(`rt-${k}`, title, [ ...cnt.keys() ].sort().map((v) => cui.check(v || _('None'), cnt.get(v), this.sel[k].has(v), (c) => {
				c ? this.sel[k].add(v) : this.sel[k].delete(v);
				redraw();
			})), true) : '';
		};
		const [ shown, foot ] = fw.pager(rows.sort((a, b) => v6(a.dest) - v6(b.dest) || a.dest.localeCompare(b.dest, undefined, { numeric: true })), this.pg, () => this.list(), 25);

		dom.content(this.root, [
			E('div', { 'class': 'u-pt-side' }, [
				E('button', { 'type': 'button', 'class': 'btn u-pt-new', 'click': () => this.edit(null) }, [ _('Create New Route') ]),
				E('div', { 'class': 'u-pt-types', 'role': 'radiogroup', 'aria-label': _('Route Type') }, TYPES.map(([ k, t ]) => E('label', { 'class': `u-check${n(k) || k == 'all' ? '' : ' u-fdis'}` }, [
					E('input', { 'type': 'radio', 'name': 'u-rtype', 'checked': this.type == k ? '' : null, 'disabled': n(k) || k == 'all' ? null : '',
						'change': () => { this.type = k; redraw(); } }), E('span', {}, [ `${t} (${n(k)})` ]) ]))),
				facet('fam', _('IP Version')),
				facet('iface', _('Interface')),
				facet('state', _('Route State')),
				E('button', { 'type': 'button', 'class': 'u-link u-pt-clear', 'disabled': Object.values(this.sel).some((s) => s.size) ? null : '',
					'click': () => { Object.values(this.sel).forEach((s) => s.clear()); redraw(); } }, [ _('Clear Filters') ])
			]),
			E('div', { 'class': 'u-pt-main' }, [
				set.table([
					[ _('Destination'), (r) => E('span', { 'class': r.installed ? null : 'u-muted' }, [ r.dest ]) ],
					[ _('Next Hop'), (r) => r.via || '-' ],
					[ _('Interface'), (r) => r.iface || '-' ],
					[ _('Type'), (r) => TNAME[r.type] ],
					[ _('Metric'), (r) => String(r.metric || '-') ],
					[ _('Description'), (r) => r.desc || '-' ]
				], shown, (r) => r.s ? this.edit(r.s) : null, _('No matching routes.')),
				foot,
				set.info(_('Static routes open their editor; the others come from the networks and VPNs.')),
				...this.ruleBoxes()
			])
		]);
	},

	ruleBoxes() {
		const any = (v) => v ? String(v) : _('Any');
		const rules = this.rules();

		return [
			set.box(_('Policy-Based Routes'), 'split', [
				E('p', { 'class': 'u-muted' }, [ _('Send some traffic by a routing table of its own, chosen by where it comes from, where it goes or how it is marked.') ]),
				set.table([
					[ _('Priority'), (s) => E('span', { 'class': s.disabled == '1' ? 'u-muted' : null }, [ s.priority || _('Automatic') ]) ],
					[ _('IP Version'), (s) => s['.type'] == 'rule6' ? 'IPv6' : 'IPv4' ],
					[ _('Source'), (s) => `${s.invert == '1' ? `${_('Not')} ` : ''}${any(s.src)}` ],
					[ _('Destination'), (s) => any(s.dest) ],
					[ _('Arrives On'), (s) => s.in ? data.netLabel(s.in) : _('Any') ],
					[ _('Action'), (s) => s.lookup ? this.tableName(s.lookup) : s.goto ? _('Go to %s').format(s.goto) : DROPS.filter(([ k ]) => k == s.action)[0]?.[1] || '-' ],
					[ _('Status'), (s) => zwan.waits('network', s['.name']) ? set.status(false, zwan.WAITS) : set.status(s.disabled != '1') ]
				], rules, (s) => this.editRule(s), _('No policy-based routes yet.')),
				set.links([ [ _('Create Policy-Based Route'), () => this.editRule(null) ] ])
			]),
			this.kernel ? set.box(_('Active Rules'), 'list', [
				E('p', { 'class': 'u-muted' }, [ _('Every rule the router checks now, in this order. Rules made by the system or by Multi-WAN are managed there.') ]),
				set.table([
					[ _('Priority'), (r) => String(r.prio) ],
					[ _('IP Version'), (r) => r.six ? 'IPv6' : 'IPv4' ],
					[ _('Rule'), (r) => r.text ],
					[ _('Managed By'), (r) => this.owner(r) ]
				], this.kernel, null, _('No rules.'))
			], null, 'routing-active') : set.box(_('Active Rules'), 'list', set.info(_('The router did not answer. Reload this page to try again.')))
		];
	},

	drawer(title, s, f, save, conf) {
		cui.drawer(title, (close) => set.editor({
			title, creating: !s, saveLabel: !s ? _('Add') : null, form: f, save,
			back: () => { close(); this.list(); },
			saved: () => { close(); this.list(); },
			remove: s ? () => uci.remove('network', s['.name']) : null,
			removeLabel: conf.label, removeText: conf.text
		}));
	},

	/* a static route (network route / route6) in the drawer */
	edit(s) {
		const f = new set.Form();
		const ifs = uci.sections('network', 'interface').map((i) => i['.name']).filter((n) => n != 'loopback');
		const old = s ? target(s) : null;
		const kind = isDrop(s?.type) ? s.type : 'unicast';
		/* a type this page does not offer (local, multicast, ...) stays */
		const odd = s?.type && s.type != 'unicast' && !isDrop(s.type);
		const vDest = (v) => {
			if (v.indexOf('/') < 0 || !vNet(v, v6(v))) return _('Enter a destination with prefix length, e.g. 10.0.0.0/8.');
			if (s && v6(v) != (s['.type'] == 'route6')) return _('An existing route keeps its IP version.');

			const [ ip, n ] = v.split('/');

			return !v6(v) && data.ip2n(ip) !== data.netOf(ip, +n) ? _('The address has bits set outside the prefix; the network is %s.').format(net(ip, +n)) : null;
		};

		f.input('dest', _('Destination'), old || '', { placeholder: '10.20.0.0/16', validate: (v, a) => v == old ? null : vDest(v),
			help: _('0.0.0.0/0 or ::/0 stands for everything.') });
		if (!odd)
			f.select('type', _('Action'), kind, [ [ 'unicast', _('Pass On') ] ].concat(DROPS));
		f.input('via', _('Next Hop'), s?.gateway || '', { show: (v) => !isDrop(v.type), placeholder: _('none (directly connected)'),
			validate: (v, a) => !v || (v6(a.dest) ? data.isIp6(v) : data.IP4.test(v)) ? null : _('A gateway address of the same IP version.') });
		f.select('iface', _('Interface'), s ? s.interface || '' : 'wan', (s && !s.interface ? [ [ '', _('None') ] ] : []).concat(ifs.map((n) => [ n, data.netLabel(n) ])), { show: (v) => !isDrop(v.type) });
		f.input('metric', _('Metric'), s?.metric || '', { placeholder: '0', validate: (v) => !v || u32(v, 0) ? null : _('A number.'), help: _('Of two routes to the same place, the lower metric wins.') });
		f.check('enabled', _('Enabled'), s ? s.disabled != '1' : true);
		f.fold();
		f.input('table', _('Routing Table'), s?.table || '', { adv: true, placeholder: 'main', validate: (v) => vTable(v) || (v != (s?.table || '') ? this.vOwnTable(v) : null),
			help: _('Another number keeps the route out of normal traffic, for use with a policy-based route.') });
		f.input('source', _('Preferred Source'), s?.source || '', { adv: true, show: (v) => !isDrop(v.type), placeholder: _('automatic'),
			validate: (v, a) => !v || (v6(a.dest) ? vNet(v, true) : data.IP4.test(v)) ? null : _('An address of the same IP version.'),
			help: _('The address the router itself uses on this route. For IPv6: the source prefix the route applies to.') });
		f.input('mtu', _('MTU'), s?.mtu || '', { adv: true, show: (v) => !isDrop(v.type), placeholder: _('automatic'), validate: (v) => set.vMtu(v) });
		f.check('onlink', _('On-Link'), s?.onlink == '1', _('The next hop is reachable directly, even if no address matches it'), { adv: true, show: (v) => !isDrop(v.type) && !!v.via });

		this.drawer(s ? old : _('Create New Route'), s, f, (v) => {
			const sid = s ? s['.name'] : uci.add('network', v6(v.dest) ? 'route6' : 'route');
			const put = (k, x) => set.put('network', sid, k, x);
			const drop = isDrop(v.type);

			if (v.dest != old) {
				put('target', v.dest);
				put('netmask', null);
			}

			if (!odd && v.type != kind) put('type', drop ? v.type : null);
			put('gateway', drop ? null : v.via);
			/* netifd ties every route to a network; one that drops traffic goes with the loopback */
			put('interface', drop ? (s?.interface || 'loopback') : v.iface);
			[ 'metric', 'table' ].forEach((k) => put(k, v[k]));
			[ 'source', 'mtu' ].forEach((k) => put(k, drop ? null : v[k]));
			put('onlink', !drop && v.onlink && v.via ? '1' : null);
			put('disabled', v.enabled ? null : '1');
		}, { label: _('Remove Route'), text: _('Remove the route to %s?').format(old) });
	},

	vOwnTable(t) {
		const x = this.mwan;

		return x && +t >= x.table && +t < x.table + x.wans ? _('Tables %d to %d belong to Multi-WAN.').format(x.table, x.table + x.wans - 1) : null;
	},

	/*
	 * Would the rule take the router's own answers to this browser? They come
	 * from the router's address and arrive on no network, so a rule for "the
	 * LAN's subnet" catches them too, and the table it names rarely knows the
	 * way back. v: the form's values.
	 */
	cutsOff(v, at) {
		const net = uci.get('network', at || this.uiNet()) || {};
		const own = set.cidr(net)?.split('/')[0], lan = set.subnet(net);

		if (v.in || v.mark || v.uidrange || v.family == '6' || !own) return false;
		if (v.act == 'lookup' && (data.isMainTable(v.lookup) || v.suppress !== '')) return false;
		if (v.act == 'throw' || (v.proto && v.proto != 'tcp')) return false;

		const hit = (!v.src || fw.covers(v.src, own) == 'all') && (!v.dest || fw.covers(v.dest, lan) != 'none');

		return v.invert ? !hit : hit;
	},

	uiNet() { return new fw.Model(this.ifaces).uiNet(); },

	/* a policy-based route (network rule / rule6) in the drawer */
	editRule(s) {
		const f = new set.Form();
		const x = this.mwan;
		const ifs = uci.sections('network', 'interface').map((i) => i['.name']);
		const nets = (cur) => [ [ '', _('Any') ] ].concat(ifs.concat(cur && ifs.indexOf(cur) < 0 ? [ cur ] : []).map((n) => [ n, n == 'loopback' ? _('The router itself') : data.netLabel(n) ]));
		const act = s?.goto ? 'goto' : isDrop(s?.action) ? s.action : 'lookup';
		const pk = !s?.ipproto ? '' : [ 'tcp', 'udp', 'icmp' ].indexOf(s.ipproto) >= 0 ? s.ipproto : 'custom';
		const six = (a) => a.family == '6';
		const vAddr = (v, a) => !v || vNet(v, six(a)) ? null : six(a) ? _('An IPv6 address or subnet.') : _('An IPv4 address or subnet.');
		const l4 = (v) => v.proto == 'tcp' || v.proto == 'udp';
		const vPort = (v) => set.vPort((v || '').replace(':', '-'));

		if (s)
			f.add({ key: 'family', ctl: E('div', { 'class': 'u-fstatic' }, [ s['.type'] == 'rule6' ? 'IPv6' : 'IPv4' ]), get: () => s['.type'] == 'rule6' ? '6' : '4' }, _('IP Version'));
		else
			f.radios('family', _('IP Version'), '4', [ [ '4', 'IPv4' ], [ '6', 'IPv6' ] ]);

		f.check('enabled', _('Enabled'), s ? s.disabled != '1' : true);
		f.input('priority', _('Priority'), s?.priority || '', { placeholder: _('automatic'),
			validate: (v) => !v || v == s?.priority ? null : !u32(v, 1) || +v > 32765 ? _('A number from 1 to 32765.')
				: x && +v >= x.prio && +v < x.prio + x.span ? _('Priorities %d to %d belong to Multi-WAN.').format(x.prio, x.prio + x.span - 1) : null,
			help: x ? _('Lower numbers are checked first. Use one below %d to go before Multi-WAN.').format(x.prio) : _('Lower numbers are checked first.') });

		f.head(_('Traffic'));
		f.input('src', _('Source'), s?.src || '', { placeholder: _('any'), validate: vAddr });
		f.input('dest', _('Destination'), s?.dest || '', { placeholder: _('any'), validate: vAddr });
		f.select('in', _('Arrives On'), s?.in || '', nets(s?.in));
		f.select('proto', _('Protocol'), pk, [ [ '', _('Any') ], [ 'tcp', 'TCP' ], [ 'udp', 'UDP' ], [ 'icmp', 'ICMP' ], [ 'custom', _('Custom') ] ]);
		f.input('proto_custom', '', pk == 'custom' ? s.ipproto : '', { show: (v) => v.proto == 'custom', placeholder: '47', validate: (v) => /^\d{1,3}$/.test(v) && +v <= 255 || (s && v == s.ipproto) ? null : _('A protocol number from 0 to 255.') });
		f.input('sport', _('Source Port'), s?.sport || '', { show: l4, placeholder: _('any'), validate: vPort });
		f.input('dport', _('Destination Port'), s?.dport || '', { show: l4, placeholder: _('any'), validate: vPort });

		f.head(_('Action'));
		f.select('act', '', act, [ [ 'lookup', _('Use Routing Table') ] ].concat(DROPS, [ [ 'goto', _('Go to Another Rule') ] ]));
		f.input('lookup', _('Routing Table'), s?.lookup || '', { show: (v) => v.act == 'lookup', placeholder: '100', validate: (v) => v ? vTable(v) : _('Enter a table number.'),
			help: _('Fill the table with static routes that name the same number.') });
		f.input('goto', _('Rule Priority'), s?.goto || '', { show: (v) => v.act == 'goto', placeholder: '32766', validate: (v, a) => u32(v, 1) && (!a.priority || +v > +a.priority) ? null : _('The priority of a later rule.') });

		f.fold();
		f.select('out', _('Leaves Through'), s?.out || '', nets(s?.out), { adv: true, help: _('Only for programs on the router that are tied to a network.') });
		f.input('mark', _('Mark'), s?.mark || '', { adv: true, placeholder: '0x1/0xff', validate: (v) => !v || v == s?.mark ? null : v[0] == '!' ? _('Enter a mark, e.g. 0x1/0xff.') : fw.vMark(v), help: _('Traffic a firewall policy has marked.') });
		f.input('tos', _('TOS'), s?.tos || '', { adv: true, placeholder: _('any'), validate: (v) => !v || /^\d{1,3}$/.test(v) && +v <= 255 || /^0x[0-9a-f]{1,2}$/i.test(v) ? null : _('A number from 0 to 255.') });
		f.input('uidrange', _('User IDs'), s?.uidrange || '', { adv: true, placeholder: _('any'), validate: (v) => !v || /^\d{1,9}(-\d{1,9})?$/.test(v) ? null : _('A number or range, e.g. 1000-1005.'), help: _('Only traffic of programs on the router that run as these users.') });
		f.input('suppress', _('Ignore Short Prefixes'), s?.suppress_prefixlength || '', { adv: true, show: (v) => v.act == 'lookup', placeholder: _('off'), validate: (v, a) => !v || /^\d{1,3}$/.test(v) && +v <= (six(a) ? 128 : 32) ? null : _('A prefix length.'),
			help: _('Skip routes in the table with a prefix this short or shorter; 0 skips only the default route.') });
		f.check('invert', _('Invert'), s?.invert == '1', _('Apply to everything that does not match'), { adv: true });

		this.drawer(s ? _('Policy-Based Route') : _('Create Policy-Based Route'), s, f, (v) => {
			const ask = v.enabled && this.cutsOff(v) ? fw.confirmRisk(_('This rule also catches the router\'s answers to this device, so this page and SSH stop working. Set Arrives On to a network to cover only traffic passing through.')) : Promise.resolve();

			return ask.then(() => {
				const sid = s ? s['.name'] : uci.add('network', v.family == '6' ? 'rule6' : 'rule');
				const put = (k, x) => set.put('network', sid, k, x);

				[ 'priority', 'src', 'dest', 'in', 'out', 'mark', 'tos', 'uidrange' ].forEach((k) => put(k, v[k]));
				put('ipproto', v.proto == 'custom' ? v.proto_custom : v.proto);
				[ 'sport', 'dport' ].forEach((k) => put(k, l4(v) ? v[k].replace(':', '-') : null));
				put('lookup', v.act == 'lookup' ? v.lookup : null);
				put('goto', v.act == 'goto' ? v.goto : null);
				put('action', isDrop(v.act) ? v.act : null);
				put('suppress_prefixlength', v.act == 'lookup' ? v.suppress : null);
				put('invert', v.invert ? '1' : null);
				put('disabled', v.enabled ? null : '1');
			});
		}, { label: _('Remove Rule'), text: _('Remove this policy-based route?') });
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
