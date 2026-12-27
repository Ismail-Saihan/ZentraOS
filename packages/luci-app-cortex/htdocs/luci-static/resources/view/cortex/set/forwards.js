'use strict';
'require view';
'require dom';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.fw as fw';
'require cortex.nat as nat';

/*
 * Settings > Policy Engine > Port Forwarding: the port forwards in the
 * order the firewall checks them, each with a switch, and what they collide
 * with (each other, the router's own services). The editor is
 * cortex/nat.js's. Licensed to the public under the Apache License 2.0.
 */

return view.extend({
	load() {
		return Promise.all([ fw.load().then((m) => nat.around().then((env) => [ m, env ])) ]).then(([ r ]) => r);
	},

	render([ m, env ]) {
		this.m = m;
		this.env = env;
		this.order = null;
		this.pg = {};
		this.root = E('div', { 'class': 'u-set' });
		this.list();

		const h = /^#edit=(.+)$/.exec(location.hash);

		if (location.hash == '#new' || h) {
			history.replaceState(null, '', location.pathname);

			const s = h ? nat.forwards().filter((x) => x['.name'] == decodeURIComponent(h[1]))[0] : null;

			if (!h || s) this.edit(s || null);
		}

		return this.root;
	},

	edit(s) {
		if (s && fw.MANAGED[s['.name']])
			return location.href = L.url('admin/settings/cybersecure');

		nat.editForward(this.m, s, this.env, () => this.list());
	},

	move(sid, dir) {
		const i = this.order.indexOf(sid), to = i + dir;

		this.order.splice(i, 1);
		this.order.splice(to, 0, sid);
		this.list();

		const b = this.root.querySelectorAll(`[data-order="${CSS.escape(sid)}"] button`);

		(b[dir < 0 ? 0 : 1]?.disabled ? b[dir < 0 ? 1 : 0] : b[dir < 0 ? 0 : 1])?.focus();
	},

	list() {
		const m = this.m;
		const all = nat.forwards();
		const rows = this.order ? this.order.map((sid) => all.filter((s) => s['.name'] == sid)[0]).filter(Boolean) : all;
		const name = (s) => fw.MANAGED[s['.name']] || s.name || _('Port Forward');
		const dev = (ip) => this.env.devices.filter((d) => d.ip == ip)[0]?.name;
		const src = (s) => {
			const o = fw.setOf(s);

			return data.splitList(s.src_ip).concat(data.splitList(s.src_mac), o ? [ `${o.neg ? '!' : ''}${o.name}` ] : []).join(', ') || _('Anyone');
		};
		const step = (s, dir, icon, label) => E('button', { 'type': 'button', 'class': 'u-icon-btn', 'aria-label': `${label}: ${name(s)}`, 'disabled': rows[rows.indexOf(s) + dir] ? null : '',
			'click': (ev) => { ev.stopPropagation(); this.move(s['.name'], dir); } }, [ data.icon(icon) ]);
		const cols = [
			this.order ? [ '', (s) => E('span', { 'class': 'u-mv', 'data-order': s['.name'] }, [ step(s, -1, 'chevron-up', _('Move up')), step(s, 1, 'chevron-down', _('Move down')) ]), 'u-mvc' ]
				: [ _('On'), (s) => fw.MANAGED[s['.name']] ? data.icon('lock') : fw.toggle(m, s, name(s), () => this.list()) ],
			[ _('Name'), (s) => E('strong', { 'class': fw.on(s) ? null : 'u-muted' }, [ name(s) ]) ],
			[ _('From'), (s) => `${m.label(m.redirectEnds(s)[0])} · ${src(s)}` ],
			[ _('Protocol'), (s) => m.protoText(s) ],
			[ _('External Port'), (s) => s.src_dport || _('All') ],
			[ _('Internal Device'), (s) => { const ip = data.splitList(s.dest_ip)[0]; return !ip ? _('Gateway') : dev(ip) ? `${dev(ip)} (${ip})` : ip; } ],
			[ _('Internal Port'), (s) => s.dest_port || s.src_dport || _('Same') ],
			[ _('Notes'), (s) => {
				const t = fw.on(s) ? nat.clashText(m, s, s['.name'], this.env.open) : [];

				return t.length ? E('span', { 'data-tip': t.join(' ') }, [ set.chip(_('Conflict'), 'warn') ]) : m.schedText(s) || '-';
			} ]
		];
		const [ shown, foot ] = this.order ? [ rows, '' ] : fw.pager(rows, this.pg, () => this.list(), 25);
		const done = () => { const o = this.order; this.order = null; return fw.reorder(m, o, 'redirect').catch((e) => fw.fail(e)).then(() => this.list()); };
		/* sections that are no forwards (old source NAT) keep their place at the end */
		const start = () => { this.order = all.concat(fw.redirects().filter((s) => !nat.isPF(s))).map((s) => s['.name']); this.list(); };

		dom.content(this.root, [
			set.box(null, null, [
				set.info(_('A port forward sends connections that arrive on a port of the router to one device in your network. The first match wins.')),
				set.table(cols, shown, this.order ? null : (s) => this.edit(s), _('No port forwards yet.')),
				foot,
				set.links(this.order ? [ [ _('Save Order'), done ], [ _('Cancel'), () => { this.order = null; this.list(); } ] ] : [
					[ _('Create Port Forward'), () => this.edit(null) ],
					all.length > 1 ? [ _('Reorder'), start ] : null,
					[ _('Policy Table'), L.url('admin/settings/policy/table') ]
				])
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
