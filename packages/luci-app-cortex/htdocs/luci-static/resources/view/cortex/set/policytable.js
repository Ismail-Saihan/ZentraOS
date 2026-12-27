'use strict';
'require view';
'require dom';
'require uci';
'require ui';
'require cortex.set as set';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.fw as fw';
'require cortex.nat as nat';

/*
 * Settings > Policy Engine > Policy Table (UniFi Network 11.1): every
 * policy in one table: firewall rules (and, with View Default Policies,
 * the zone verdicts and masquerading), port forwards, NAT rules, DNS
 * records, policy-based routes and static routes, with 11.1's filter
 * column (Policy Type, Action, Protocols, Source, Destination, Interface).
 * Firewall rules, port forwards and NAT rules open their editors in the
 * drawer; routes and DNS records open on their own pages. Replaces
 * Firewall & Security (admin/settings/security). Licensed to the public under the Apache
 * License 2.0.
 */

/* the fw4 rule helpers are cortex/fw.js's (enabled, protocol), the list
   splitter data.js's */
const on = fw.on;
const list = data.splitList;
const TYPES = [ [ 'all', _('All Policies') ], [ 'dns', _('DNS Records') ], [ 'rule', _('Firewall') ], [ 'nat', _('NAT Rules') ],
	[ 'pbr', _('Policy-Based Routes') ], [ 'redirect', _('Port Forwarding') ], [ 'route', _('Static Routes') ] ];
const TNAME = Object.fromEntries(TYPES);
const FACETS = [ [ 'action', _('Action') ], [ 'proto', _('Protocols') ], [ 'src', _('Source') ], [ 'dst', _('Destination') ], [ 'iface', _('Interface') ] ];

return view.extend({
	load() {
		return Promise.all([ fw.load(), set.quiet(uci.load('dhcp'), null) ]).then(([ m ]) => m);
	},

	render(m) {
		this.m = m;
		this.type = 'all';
		this.defs = true;
		this.sel = {};
		this.pg = {};
		this.root = E('div', { 'class': 'u-set u-pt' });
		this.list();

		return this.root;
	},

	/* Every policy as a row: { type, sub, name, enabled, builtin, action, proto, srcZone, src[], dstZone, dst[], dport[], iface, open() } */
	rows() {
		const m = this.m;
		const back = () => this.list();
		const nets = (z) => m.nets(m.zone(z)).map(data.netLabel).join(', ');
		const go = (path) => () => location.href = L.url(path);
		const out = m.policies().map((p) => ({
			type: p.kind == 'redirect' ? 'redirect' : 'rule', sub: p.kind == 'redirect' ? _('Port Forwarding') : _('Firewall'), builtin: p.kind == 'builtin',
			name: p.name, enabled: p.enabled !== false, action: fw.ACTION[p.action] || p.action, proto: p.protoText,
			srcZone: m.label(p.src), src: p.srcAddr, dstZone: m.label(p.dest), dst: p.destAddr, dport: p.destPort,
			iface: p.kind == 'redirect' ? nets(p.src) : p.s?.device || '', s: p.managed ? null : p.s, locked: p.managed,
			open: p.managed ? go('admin/settings/cybersecure') : p.kind == 'rule' ? () => fw.editRule(m, p.s, null, back) : p.kind == 'redirect' ? () => this.editFwd(p.s)
				: () => location.href = L.url('admin/settings/policy/zones') + fw.pairHash(p.src, p.dest)
		}));

		m.zones().filter((z) => z.masq == '1').forEach((z) => out.push({ type: 'nat', sub: _('Masquerade NAT'), builtin: true, enabled: true,
			name: _('Masquerade to %s').format(m.label(z.name)), action: fw.ACTION.SNAT, proto: _('All'), srcZone: '', src: list(z.masq_src),
			dstZone: m.label(z.name), dst: list(z.masq_dest), dport: [], iface: nets(z.name), open: go('admin/settings/policy/zones') }));

		uci.sections('firewall', 'nat').concat(uci.sections('firewall', 'redirect').filter((s) => !nat.isPF(s))).forEach((s) => {
			const own = s['.type'] == 'nat';
			const t = (s.target || 'MASQUERADE').toUpperCase();
			const zone = own ? s.src : s.dest;

			out.push({ type: 'nat', sub: t == 'MASQUERADE' ? _('Masquerade NAT') : t == 'ACCEPT' ? _('NAT Exception') : _('Source NAT'), name: s.name || _('NAT Rule'), enabled: on(s),
				action: t == 'ACCEPT' ? _('Keep Source') : fw.ACTION.SNAT, proto: s.proto ? m.protoText(s) : _('All'), srcZone: own || !s.src ? '' : m.label(s.src),
				src: list(s.src_ip), dstZone: zone ? m.label(zone) : '', dst: list(s.dest_ip), dport: list(s.dest_port),
				iface: s.device || (zone && zone != fw.ANY ? nets(zone) : ''), s, open: own ? () => nat.editNat(m, s, back) : () => this.oldNat(s) });
		});

		uci.sections('dhcp', 'domain').concat(uci.sections('dhcp', 'cname')).forEach((s) => {
			const cname = s['.type'] == 'cname';
			const to = cname ? s.target : s.ip;

			out.push({ type: 'dns', sub: cname ? _('DNS Alias (CNAME)') : String(to || '').indexOf(':') >= 0 ? _('DNS Host (AAAA)') : _('DNS Host (A)'),
				name: (cname ? s.cname : s.name) || s['.name'], enabled: true, action: _('Resolve'), proto: '', srcZone: '', src: [], dstZone: '',
				dst: list(to), dport: [], iface: '', open: go('admin/settings/network/dns') });
		});

		uci.sections('network', 'rule').concat(uci.sections('network', 'rule6')).forEach((s) => out.push({ type: 'pbr', sub: _('Policy-Based Route'),
			name: s.name || (s.lookup ? _('Use table %s').format(s.lookup) : _('Policy-Based Route')), enabled: s.disabled != '1', action: _('Route'), proto: s.ipproto || _('All'),
			srcZone: '', src: list(s.src), dstZone: '', dst: list(s.dest), dport: list(s.dport), iface: data.netLabel(s.in || s.out || ''),
			open: () => location.href = `${L.url('admin/settings/policy/routing')}#rule=${encodeURIComponent(s['.name'])}` }));

		uci.sections('network', 'route').concat(uci.sections('network', 'route6')).forEach((s) => {
			const dst = s.target ? (s.netmask && s.target.indexOf('/') < 0 ? `${s.target}/${set.mask2bits(s.netmask)}` : s.target) : _('Any');

			out.push({ type: 'route', sub: _('Static Route'), name: dst, enabled: s.disabled != '1', action: s.gateway ? _('Route via %s').format(s.gateway) : _('Route'),
				proto: _('All'), srcZone: '', src: [], dstZone: '', dst: [ dst ], dport: [], iface: data.netLabel(s.interface || ''),
				open: () => location.href = `${L.url('admin/settings/policy/routing')}#route=${encodeURIComponent(s['.name'])}` });
		});

		return out;
	},

	/* the values a row offers to a filter; Source/Destination: zone, then addresses or Any */
	vals(r, k) {
		const ends = (z, a) => (z && z != _('Any') ? [ `z:${z}` ] : []).concat(a.length ? a.map((x) => `a:${x}`) : [ '*' ]);

		return k == 'src' ? ends(r.srcZone, r.src) : k == 'dst' ? ends(r.dstZone, r.dst) : k == 'iface' ? list(r.iface) : r[k] ? [ r[k] ] : [];
	},

	list() {
		const all = this.rows().filter((r) => this.defs || !r.builtin);
		const n = (t) => all.filter((r) => t == 'all' || r.type == t).length;

		if (!n(this.type)) this.type = 'all';

		const typed = all.filter((r) => this.type == 'all' || r.type == this.type);
		const pass = (r, skip) => FACETS.every(([ k ]) => k == skip || !this.sel[k]?.size || this.vals(r, k).some((v) => this.sel[k].has(v)));
		const rows = typed.filter((r) => pass(r));
		const redraw = () => { this.pg.page = 0; this.list(); };
		const defs = this.rows().filter((r) => r.builtin).length;
		const radio = ([ k, t ]) => E('label', { 'class': `u-check${n(k) || k == 'all' ? '' : ' u-fdis'}` }, [
			E('input', { 'type': 'radio', 'name': 'u-ptype', 'checked': this.type == k ? '' : null, 'disabled': n(k) || k == 'all' ? null : '',
				'change': () => { this.type = k; redraw(); } }),
			E('span', {}, [ k == 'all' ? t : `${t} (${n(k)})` ]) ]);
		/* one facet: its values with counts (over the rows the other filters leave) */
		const facet = ([ k, title ]) => {
			const cnt = new Map();
			const sel = this.sel[k] || new Set();

			typed.filter((r) => pass(r, k)).forEach((r) => new Set(this.vals(r, k)).forEach((v) => cnt.set(v, (cnt.get(v) || 0) + 1)));
			sel.forEach((v) => cnt.has(v) || cnt.set(v, 0));

			if (!cnt.size)
				return '';

			const kinds = k == 'src' || k == 'dst' ? [ [ '*', _('Any') ], [ 'z:', _('Zones') ], [ 'a:', _('IP Addresses') ] ] : [ [ '', '' ] ];
			const body = [];

			kinds.forEach(([ pre, cap ]) => {
				const vs = [ ...cnt.keys() ].filter((v) => pre == '*' ? v == '*' : v != '*' && v.startsWith(pre)).sort((a, b) => cnt.get(b) - cnt.get(a) || a.localeCompare(b));

				if (!vs.length) return;
				if (cap) body.push(E('div', { 'class': 'u-pt-cap' }, [ cap ]));

				vs.forEach((v) => body.push(cui.check(v == '*' ? _('Any') : v.replace(/^[za]:/, ''), cnt.get(v), sel.has(v), (c) => {
					c ? sel.add(v) : sel.delete(v);
					this.sel[k] = sel;
					redraw();
				})));
			});

			return cui.group(`pt-${k}`, title, body, true);
		};
		const [ shown, foot ] = fw.pager(rows, this.pg, () => this.list(), 25);
		const many = (a) => a.length ? a.join(', ') : _('Any');

		dom.content(this.root, [
			E('div', { 'class': 'u-pt-side' }, [
				E('button', { 'type': 'button', 'class': 'btn u-pt-new', 'click': () => this.create() }, [ _('Create New Policy') ]),
				E('label', { 'class': 'u-check u-pt-defs' }, [ E('input', { 'type': 'checkbox', 'checked': this.defs ? '' : null,
					'change': (ev) => { this.defs = ev.target.checked; redraw(); } }), E('span', {}, [ _('View Default Policies (%d)').format(defs) ]) ]),
				cui.group('pt-type', _('Policy Type'), E('div', { 'role': 'radiogroup', 'aria-label': _('Policy Type') }, TYPES.map(radio)), true),
				...FACETS.map(facet),
				E('button', { 'type': 'button', 'class': 'u-link u-pt-clear', 'disabled': Object.values(this.sel).some((s) => s.size) ? null : '',
					'click': () => { this.sel = {}; redraw(); } }, [ _('Clear Filters') ])
			]),
			E('div', { 'class': 'u-pt-main' }, [
				set.table([
					[ _('On'), (r) => r.s ? fw.toggle(this.m, r.s, r.name, () => this.list()) : r.builtin || r.locked ? data.icon('lock') : r.enabled ? _('Yes') : _('No') ],
					[ _('Name'), (r) => E('span', { 'class': `u-sc-name${r.enabled ? '' : ' u-muted'}` }, [ r.name ]) ],
					[ _('Policy Type'), (r) => r.sub ],
					[ _('Action'), (r) => r.action ],
					[ _('Protocol'), (r) => r.proto || '-' ],
					[ _('Src. Zone'), (r) => r.srcZone || '-' ],
					[ _('Source'), (r) => r.type == 'dns' ? '-' : many(r.src) ],
					[ _('Dst. Zone'), (r) => r.dstZone || '-' ],
					[ _('Destination'), (r) => many(r.dst) ],
					[ _('Dst. Port'), (r) => r.type == 'dns' ? '-' : many(r.dport) ],
					[ _('Interface'), (r) => r.iface || '-' ]
				], shown, (r) => r.open(), _('No matching policies.')),
				foot,
				set.links([ [ _('Zones'), L.url('admin/settings/policy/zones') ], [ _('Port Forwarding'), L.url('admin/settings/policy/forwards') ], [ _('Objects'), L.url('admin/settings/policy/objects') ] ])
			])
		]);
	},

	/* 11.1's Create New Policy: pick the kind first */
	create() {
		const back = () => this.list();
		const pick = (icon, label, fn) => E('button', { 'type': 'button', 'class': 'btn', 'click': () => { ui.hideModal(); fn(); } }, [ cui.icon(icon), label ]);

		ui.showModal(_('Create New Policy'), [
			E('div', { 'class': 'u-pt-kinds' }, [
				pick('shield', _('Firewall Policy'), () => fw.editRule(this.m, null, null, back)),
				pick('external-link', _('Port Forward'), () => this.editFwd(null)),
				pick('arrow-down-up', _('NAT Rule'), () => nat.editNat(this.m, null, back)),
				pick('globe', _('DNS Record'), () => location.href = L.url('admin/settings/network/dns')),
				pick('route', _('Static Route'), () => location.href = `${L.url('admin/settings/policy/routing')}#new`),
				pick('split', _('Policy-Based Route'), () => location.href = `${L.url('admin/settings/policy/routing')}#newrule`)
			]),
			E('div', { 'class': 'right' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]) ])
		]);
	},

	/* the devices and the router's ports are asked for when an editor needs them */
	editFwd(s) {
		return nat.around().then((env) => nat.editForward(this.m, s, env, () => this.list()));
	},

	/* source NAT kept as a port forward by an older version: it works, but
	   only the switch and Remove are offered */
	oldNat(s) {
		const f = new set.Form();

		f.text('', set.info(_('This source NAT rule uses an older format. It keeps working. To change it, remove it and create a NAT rule.')));

		fw.host(this.m, s.name || _('NAT Rule'), { form: f, save: () => null, remove: () => uci.remove('firewall', s['.name']), removeLabel: _('Remove NAT Rule') }, () => this.list());
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
