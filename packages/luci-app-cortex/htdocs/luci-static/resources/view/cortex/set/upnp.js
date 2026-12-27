'use strict';
'require view';
'require dom';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.ui as cui';
'require cortex.wan as wan';
'require cortex.upnpconf as conf';
'require cortex.zwan as zwan';

/*
 * Settings > Internet > UPnP: lets devices open ports by themselves (off by
 * default), who may open which ports, and the ports open now with a Close
 * button (rpcd zentra.wan). Licensed to the public under the Apache License 2.0.
 */

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'network', 'firewall' ]), set.loadOpt([ conf.CONF ]), zwan.upnpStatus(), data.leases().catch(() => []) ]);
	},

	render([ , , , st, leases ]) {
		this.root = E('div', { 'class': 'u-set' });
		this.leases = Array.isArray(leases) ? leases : leases?.dhcp_leases || [];

		if (!st?.installed) {
			dom.content(this.root, set.box(_('UPnP'), 'globe', [ zwan.warn(st ?
				_('UPnP is not part of the firmware on this router. Install a firmware that includes it to use this page.') :
				_('The router did not answer. Reload this page to try again.')) ]));

			return this.root;
		}

		this.live = E('div');
		this.main = E('div');
		this.rules = E('div');
		dom.content(this.root, [ this.main, this.live, this.rules ]);
		this.draw();
		this.drawLive(st);
		data.poll(() => this.refresh(), 5);

		return this.root;
	},

	refresh() {
		return zwan.upnpStatus().then((st) => { if (st) this.drawLive(st); });
	},

	draw() {
		const v = conf.read();
		const f = new set.Form();
		const wans = wan.wans().map((s) => [ s['.name'], data.netLabel(s['.name']) ]);
		const lans = set.lans().map((s) => [ s['.name'], data.netLabel(s['.name']) ]);
		const on = (a) => a.enabled;

		if (!wans.some(([ n ]) => n == v.wan)) wans.push([ v.wan, data.netLabel(v.wan) ]);

		f.check('enabled', _('UPnP'), v.enabled, _('Let devices open ports by themselves'), {
			help: _('Games, consoles and calls may work better with it. Any program on an allowed network can then open a port to its own device without asking you, so leave it off when you do not need it, and never allow a guest or IoT network.') });
		if (wans.length > 1)
			f.select('wan', _('Connection'), v.wan, wans, { show: on });
		f.multi('lans', _('Allowed Networks'), v.lans, lans, { show: on, validate: (l) => l.length ? null : _('Choose at least one network.') });
		f.check('upnp', _('Protocols'), v.upnp, 'UPnP IGD', { show: on, validate: (x, a) => x || a.natpmp ? null : _('Leave at least one on.') });
		f.check('natpmp', '', v.natpmp, 'NAT-PMP, PCP', { show: on });
		f.text('', _('Open ports work together with hardware offloading. IPv4 only.'), { show: on });

		dom.content(this.main, set.box(_('UPnP'), 'globe', [ set.editor({ flat: true, form: f,
			back: () => this.draw(), saved: () => { this.draw(); this.drawRules(); },
			save: (a) => conf.save(Object.assign({ wan: v.wan }, a)) }) ]));
		this.drawRules();
	},

	/* the ports open now */
	drawLive(st) {
		const name = (a) => this.leases.filter((l) => l.ipaddr == a)[0]?.hostname;

		dom.content(this.live, set.box(_('Open Ports'), 'network', [ set.table([
			[ _('Port'), (m) => `${m.port} ${m.proto}` ],
			[ _('Device'), (m) => name(m.address) ? `${name(m.address)} (${m.address})` : m.address ],
			[ _('Device Port'), (m) => String(m.int_port), 'hide-sm' ],
			[ _('Opened By'), (m) => m.name || '-', 'hide-sm' ],
			[ _('Expires'), (m) => m.expires ? data.fmtDateTime(m.expires) : _('Never'), 'hide-sm' ],
			[ '', (m) => E('button', { 'type': 'button', 'class': 'u-link', 'aria-label': _('Close port %d').format(m.port),
				'click': () => zwan.confirm(_('Close Port'), _('Close port %d? The open connections of %s end, and the device may ask for the port again.').format(m.port, name(m.address) || m.address), _('Close'),
					() => zwan.upnpRemove(m.proto, m.port).catch((e) => zwan.fail(e)).then(() => this.refresh())) }, [ _('Close') ]) ]
		], st.mappings || [], null, st.running ? _('No device has opened a port.') : _('UPnP is off, so no device can open a port.')) ]));
	},

	drawRules() {
		dom.content(this.rules, set.box(_('Rules'), 'shield', [
			E('p', { 'class': 'u-muted' }, [ _('Checked from the top. A port that no rule allows is refused.') ]),
			set.table([
				[ _('Name'), (r) => r.comment || _('Rule') ],
				[ _('Action'), (r) => r.action == 'allow' ? _('Allow') : _('Refuse') ],
				[ _('Devices'), (r) => conf.addrOf(r) || _('All') ],
				[ _('Ports'), (r) => conf.portsOf(r) || _('All') ]
			], conf.rules(), (r) => this.edit(r), _('No rules yet, so every request is refused.'))
		], [ [ _('Create New'), () => this.edit(null) ] ]));
	},

	edit(r) {
		const f = new set.Form();

		f.input('name', _('Name'), r?.comment || '', { validate: (v) => v && v.length <= 40 && /^[A-Za-z0-9 ._-]+$/.test(v) ? null : _('Up to 40 letters, digits, spaces, dots, dashes or underscores.') });
		f.radios('action', _('Action'), r?.action || 'allow', [ [ 'allow', _('Allow') ], [ 'deny', _('Refuse') ] ]);
		f.input('addr', _('Devices'), conf.addrOf(r), { placeholder: _('All'), help: _('One address, or a subnet such as 192.168.1.0/24. Empty: every device on the allowed networks.'),
			validate: (v) => !v || (set.IP4.test(v.split('/')[0]) && (v.indexOf('/') < 0 || /^[^/]+\/([0-9]|[12][0-9]|3[0-2])$/.test(v))) ? null : _('Enter an IPv4 address or subnet.') });
		f.input('ports', _('Ports'), conf.portsOf(r) || (r ? '' : '1024-65535'), { placeholder: _('All'), help: _('One port or a range. Ports below 1024 carry services such as web and mail; allow them only for a device you trust.'),
			validate: (v) => set.vPort(v) || (v.indexOf('-') > 0 && +v.split('-')[0] > +v.split('-')[1] ? _('The first port must be the lower one.') : null) });

		const done = (close) => () => { close(); this.drawRules(); };

		cui.drawer(r ? r.comment || _('Rule') : _('Create Rule'), (close) => set.editor({ creating: !r, saveLabel: r ? null : _('Create'), form: f,
			back: done(close), saved: done(close), save: (v) => conf.saveRule(r, v),
			remove: r ? () => conf.removeRule(r) : null, removeLabel: _('Remove Rule'), removeText: _('Remove this rule?') }));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
