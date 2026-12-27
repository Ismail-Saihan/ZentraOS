'use strict';
'require view';
'require dom';
'require poll';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.ui as cui';
'require cortex.wan as wan';
'require cortex.zwan as zwan';

/*
 * Settings > Internet > Dynamic DNS: host names that follow the address of
 * an Internet connection. The router keeps the entries and their sign-ins
 * (rpcd zentra.wan); a password or token is only ever sent to it, never
 * read back, so an empty field means "keep the saved one". A saved entry
 * waits under Unsaved Changes like every setting; Update Now and Clear
 * Error act at once. Licensed to the public under the Apache License 2.0.
 */

const CF = 'cloudflare.com-v4';
const LABEL = { 'cloudflare.com-v4': 'Cloudflare', 'no-ip.com': 'No-IP', 'duckdns.org': 'DuckDNS', 'dynv6.com': 'dynv6', 'dyn.com': 'Dyn', 'dynu.com': 'Dynu',
	'desec.io': 'deSEC', 'namecheap.com': 'Namecheap', 'he.net': 'Hurricane Electric', 'ydns.io': 'YDNS', 'ovh.com': 'OVH' };
/* offered first */
const COMMON = [ CF, 'no-ip.com', 'duckdns.org', 'dynv6.com', 'dynu.com', 'dyn.com', 'desec.io', 'namecheap.com' ];
const label = (p) => p ? LABEL[p] || p : _('Custom');

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'network', 'firewall' ]), zwan.ddnsStatus(), set.ifaces() ]);
	},

	render([ , , st, ifaces ]) {
		this.st = st;
		this.ifaces = ifaces || [];
		this.root = E('div', { 'class': 'u-set' });
		this.draw();
		if (st?.installed)
			poll.add(() => this.refresh(), 10);

		return this.root;
	},

	refresh() {
		return zwan.ddnsStatus().then((st) => {
			if (st) { this.st = st; this.draw(); }
		});
	},

	state(s) {
		if (s.waiting) return set.status(false, zwan.WAITS);
		if (!s.enabled) return set.status(false, _('Off'));
		if (s.problem) return E('span', { 'class': 'u-stat u-bad', 'data-tip': s.problem }, [ data.icon('triangle-alert'), ' ', _('Error') ]);
		if (s.updated) return set.status(true, _('Up to date'));

		return set.status(false, s.running ? _('Checking…') : _('Not running'));
	},

	draw() {
		const st = this.st;

		if (!st?.installed)
			return dom.content(this.root, set.box(_('Dynamic DNS'), 'globe', [
				st ? zwan.warn(_('Dynamic DNS is not part of the firmware on this router. Install a firmware that includes it to use this page.')) :
					zwan.warn(_('The router did not answer. Reload this page to try again.')) ]));

		dom.content(this.root, set.box(_('Dynamic DNS'), 'globe', [
			E('p', { 'class': 'u-muted' }, [ _('Keeps a host name pointed at this router when its Internet address changes.') ]),
			set.table([
				[ _('Hostname'), (s) => s.host || '-' ],
				[ _('Provider'), (s) => label(s.provider) ],
				[ _('Connection'), (s) => `${data.netLabel(s.iface)} · IPv${s.family}` ],
				[ _('Status'), (s) => this.state(s) ],
				[ _('Address at Provider'), (s) => s.ip, 'hide-sm' ],
				[ _('Last Update'), (s) => s.waiting ? null : s.updated ? data.ago(s.updated) : _('Never'), 'hide-sm' ]
			], st.services, (s) => this.edit(s), _('No host names yet.'))
		], [ [ _('Create New'), () => this.edit(null) ] ]));
	},

	/* the connections an entry of this IP version can follow */
	conns(family) {
		return wan.wans().map((s) => s['.name']).flatMap((n) => {
			if (family == '4') return [ n ];
			/* IPv6 lives on the companion, or on the connection itself */
			const six = [ `${n}6`, `${n}_6` ].filter((x) => uci.get('network', x) || this.ifaces.some((i) => i.interface == x))[0];

			return [ six || n ];
		});
	},

	edit(s) {
		const st = this.st;
		const f = new set.Form();
		const names = st.providers.map((p) => p.name);
		const order = COMMON.filter((p) => names.indexOf(p) >= 0);
		const rest = names.filter((p) => order.indexOf(p) < 0).sort((a, b) => label(a).localeCompare(label(b)));
		const own = s && s.provider && names.indexOf(s.provider) < 0 ? [ s.provider ] : [];
		const prov = (v) => st.providers.filter((p) => p.name == v.provider)[0];
		const cf = (v) => v.provider == CF;
		const cust = (v) => v.provider == '';
		const kept = (v) => !!s && s.has_pass && v.provider == s.provider;
		const priv = (n) => { const a = this.ifaces.filter((i) => i.interface == n)[0]?.['ipv4-address']?.[0]?.address; return !!a && data.isPrivate4(a); };
		const c4 = this.conns('4'), c6 = this.conns('6');
		const pick = (l, fam) => l.concat(s && s.family == fam && s.iface && l.indexOf(s.iface) < 0 ? [ s.iface ] : []).map((n) => [ n, data.netLabel(n) ]);

		f.check('enabled', _('Status'), s ? s.enabled : true, _('Enabled'));
		f.select('provider', _('Provider'), s ? s.provider : order[0] ?? '', order.concat(rest, own).map((p) => [ p, label(p) ]).concat([ [ '', _('Custom') ] ]));
		f.input('host', _('Hostname'), s?.host || '', { placeholder: 'home.example.com',
			validate: (v) => /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/.test(v) && v.length <= 253 ? null : _('Enter a full host name, such as home.example.com.') });
		f.input('zone', _('Zone Name'), s?.zone || '', { show: cf, placeholder: 'example.com', help: _('The domain as it is listed at Cloudflare.'),
			validate: (v, a) => v && (a.host == v || a.host.endsWith(`.${v}`)) ? null : _('Enter the zone the host name belongs to, such as example.com.') });
		f.input('url', _('Update Address'), '', { show: cust, placeholder: s?.url || 'https://dyn.example.com/update?host=[DOMAIN]&ip=[IP]',
			help: [ _('The router fills in [DOMAIN], [IP], [USERNAME] and [PASSWORD].'), ' ', s?.url ? _('Leave empty to keep the saved address.') : '' ],
			validate: (v) => !v ? (s?.url ? null : _('Enter the update address of your provider.')) :
				/^https?:\/\/[^@/]*:[^@/[]+@/.test(v) ? _('Write [USERNAME]:[PASSWORD]@ and use the fields below, so the password stays hidden.') :
				/^https?:\/\/[A-Za-z0-9._~:/?#@!&+,=%[\]-]+$/.test(v) ? null : _('Enter an address that starts with https:// and has no spaces or quotes.') });
		f.input('user', _('Username'), s?.user || '', { show: (v) => !cf(v) && (cust(v) || !!prov(v)?.user),
			validate: (v, a) => v || cust(a) ? null : _('Enter the user name.') });
		const pw = f.input('pass', _('Password or Token'), '', { password: true, trim: false,
			show: (v) => { pw.ctl.querySelector('input').placeholder = kept(v) ? _('Saved. Leave empty to keep it.') : ''; return cust(v) || !!prov(v)?.pass; },
			help: _('Stored on the router and never shown again.'),
			validate: (v, a) => v || cust(a) || kept(a) ? null : _('Enter the password or token.') });
		f.radios('family', _('Address Type'), s?.family || '4', [ [ '4', 'IPv4' ], [ '6', 'IPv6' ] ], {
			validate: (v, a) => cust(a) || !prov(a) || prov(a)[v == '6' ? 'v6' : 'v4'] ? null : _('This provider does not take this kind of address.') });
		f.select('if4', _('Connection'), s?.iface || c4[0], pick(c4, '4'), { show: (v) => v.family == '4' });
		f.select('if6', _('Connection'), s?.iface || c6[0], pick(c6, '6'), { show: (v) => v.family == '6' });
		f.radios('source', _('Address Source'), s?.source || (priv(c4[0]) ? 'web' : 'network'), [ [ 'network', _('The connection') ], [ 'web', _('Ask a web service') ] ], {
			help: _('Ask a web service when this router is behind another router and its own address is a private one. The host name then points at the outer router, which must forward the ports.') });

		if (s?.waiting)
			f.text('', set.info(_('This entry is saved but not in use yet. Confirm it under Unsaved Changes.')));
		else if (s) {
			f.head(_('Status'));
			f.text(_('Now'), this.state(s));
			if (s.problem) f.text(_('Last Error'), E('span', { 'class': 'u-bad' }, [ `${_(s.problem)} (${data.ago(s.problem_time)})` ]));
			f.text(_('Address at Provider'), s.ip || '-');
			f.text(_('Last Update'), s.updated ? data.fmtDateTime(s.updated) : _('Never'));
			f.text(_('Next Check'), s.enabled && s.next ? data.fmtDateTime(s.next) : '-');
		}

		cui.drawer(s ? s.host || label(s.provider) : _('Create Dynamic DNS'), (close) => {
			const msg = E('span', { 'class': 'u-ebar-msg u-bad', 'role': 'status' });
			const again = () => this.refresh().then(() => { close(); });
			const saved = () => set.staged().then(again);
			const save = zwan.button(s ? _('Save') : _('Create'), () => {
				dom.content(msg, '');
				if (!f.validate()) return;

				const v = f.values();

				return zwan.ddnsSave(Object.assign({}, v, { id: s?.id, iface: v.family == '6' ? v.if6 : v.if4 })).then(saved, (e) => {
					const row = f.rows.filter((r) => r.key == (e.field == 'iface' ? (v.family == '6' ? 'if6' : 'if4') : e.field))[0];

					row?.err ? dom.content(row.err, [ e.message ]) : dom.content(msg, [ e.message ]);
					row?.row.classList.add('u-invalid');
				});
			}, 'btn cbi-button-positive important');
			const bar = E('div', { 'class': 'u-ebar', 'hidden': s ? '' : null }, [ msg, E('button', { 'type': 'button', 'class': 'btn', 'click': close }, [ _('Cancel') ]), save ]);

			f.refresh();
			f.node.addEventListener('cortex-form-change', () => { bar.hidden = !!s && !f.dirty(); });

			return E('div', { 'class': 'u-editor' }, [
				f.node,
				s ? E('div', { 'class': 'u-slinks' }, [
					s.enabled && !s.waiting ? zwan.button(_('Update Now'), () => zwan.ddnsUpdate(s.id).then(again), 'u-link') : '',
					s.problem ? zwan.button(_('Clear Error'), () => zwan.ddnsClear(s.id).then(again), 'u-link') : '',
					E('button', { 'type': 'button', 'class': 'u-link u-bad', 'click': () => zwan.confirm(_('Remove Dynamic DNS'),
						_('Remove %s? The name keeps its last address at the provider.').format(s.host), _('Remove'),
						() => zwan.ddnsRemove(s.id).then(saved, (e) => zwan.fail(e))) }, [ _('Remove') ])
				]) : '',
				bar
			]);
		});
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
