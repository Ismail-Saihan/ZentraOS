'use strict';
'require view';
'require dom';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.vlanui as vui';
'require cortex.wan as wan';
'require cortex.wanform as wanform';
'require cortex.hw as hw';
'require cortex.speedtest as speedtest';
'require cortex.latency as latency';
'require cortex.chart as chart';
'require cortex.multiwan as multiwan';
'require cortex.wifiwan as wifiwan';
'require cortex.wifiwanui as wwui';
'require cortex.repeater as repeater';
'require cortex.repeaterui as rpui';
'require cortex.chanai as chanai';
'require cortex.ui as cui';
'require cortex.zwan as zwan';
'require rpc';

/*
 * Settings > Internet: WAN connections (DHCP, static, PPPoE) on a port of
 * this router, optionally VLAN-tagged, in the "wan" firewall zone, with
 * their live details and renew, release and reconnect; flow offloading
 * (fw4 flow_offloading and flow_offloading_hw), the speed test schedule and
 * history (cortex/speedtest.js), the WAN Mode (failover / load balance,
 * cortex/multiwan.js), WiFi as the Internet connection
 * (cortex/wifiwan.js, wifiwanui.js) with the notice for a WAN whose
 * addresses clash with a local network, and the WiFi repeater
 * (cortex/repeater.js, repeaterui.js), which is no WAN. Edits are staged as
 * UCI changes; every box offers Save only while something in it differs.
 * Licensed to the public under the Apache License 2.0.
 */

/* the protocols the editor manages and their short names: cortex/set.js */
const TYPE = set.PROTO_LABEL;
const EDITABLE = set.EDITABLE_PROTO;
const callIspWans = rpc.declare({ object: 'cortex.isp', method: 'wans', params: [ 'interfaces' ], expect: { wans: {} } });

/* lets Internet IPv6 through a router in front, to this one only */
const callUpstream6 = rpc.declare({ object: 'cortex.wan', method: 'upstream6', params: [ 'action', 'host', 'user', 'password' ] });

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'network', 'firewall', 'system', 'dhcp' ]).then(() => set.quiet(uci.load('cortex-multiwan'), null))
			/* no wireless config on a router without radios */
			.then(() => set.quiet(uci.load('wireless'), null)).then(() => wanform.load()), set.ifaces(), set.ports(), data.load(),
			speedtest.schedule(), speedtest.history(20), hw.offload(), latency.status(), set.loadOpt([ 'sqm' ]),
			data.isp(null), multiwan.status(), zwan.loadWaiting() ]);
	},

	render([ , , ifaces, ports, snap, sched, hist, off, lat, , isp, mwan ]) {
		this.isp = isp;
		this.mwan = mwan;
		const speed = location.hash == '#speedtest';
		const accel = location.hash == '#offload';
		const latHash = location.hash == '#latency';

		this.off = off;
		this.lat = lat;
		this.sched = sched;
		this.hist = hist || [];
		this.live = {};
		ifaces.forEach((i) => this.live[i.interface] = i);
		this.ports = ports.map((p) => p.device).filter(Boolean);
		this.snap = snap;
		this.root = E('div', { 'class': 'u-set' });
		if (location.hash == '#new') this.edit(null);
		else if (location.hash == '#wifi') { this.list(); repeater.find() ? this.editWifi(repeater.find(), true) : this.editWifi(wifiwan.uplink()); }
		else this.list();

		if (speed || accel || latHash)
			requestAnimationFrame(() => document.getElementById(speed ? 'u-speedtest' : latHash ? 'u-latency' : 'u-offload')?.scrollIntoView());

		return this.root;
	},

	/* the list again after something was saved: WAN Mode shows its members
	   and choices as saved, too */
	again() {
		uci.unload('cortex-multiwan');

		return Promise.all([ multiwan.status(), set.quiet(uci.load('cortex-multiwan'), null) ]).then(([ m ]) => {
			this.mwan = m || this.mwan;
			this.list();
		});
	},

	/* WAN staging lives in cortex/wan.js (shared with the setup wizard) */
	wanZone: () => wan.wanZone(),
	wans: () => wan.wans(),
	bridge: () => wan.bridge(),

	/*
	 * UniFi's Peak Util.: the highest 5-minute throughput of the last day
	 * (collectd's MAX archive of the WAN's device) against the line's
	 * capacity, download / upload. Capacity: the Smart Queues rates when a
	 * queue is on for this WAN, else the newest speed test that went out
	 * through it (older results without an interface count for the
	 * uplink); without either the cell shows the peak rate itself and says
	 * why. Filled in once the RRD is read.
	 */
	peakUtil(s) {
		const i = this.live[s['.name']];
		const host = this.snap?.board?.hostname;
		const dev = i && data.wanDevice(i, Object.values(this.live).filter((x) => x.up));

		if (!i?.up || !dev || !host)
			return null;

		const q = uci.sections('sqm', 'queue').filter((x) => x.enabled == '1' && [ dev, i.device, i.l3_device, s['.name'] ].indexOf(x.interface) >= 0)[0];
		const mine = (r) => r.iface ? [ dev, i.device, i.l3_device ].indexOf(r.iface) >= 0 : this.isUplink(s['.name']);
		const t = (this.hist || []).filter((r) => r.down > 0 && r.up > 0 && mine(r)).sort((a, b) => b.time - a.time)[0];
		/* Mbit/s */
		const cap = q && +q.download && +q.upload ? { down: +q.download / 1000, up: +q.upload / 1000, src: _('Smart Queues rates') }
			: t ? { down: +t.down, up: +t.up, src: _('speed test of %s').format(new Date(t.time * 1000).toLocaleString()) } : null;
		const cell = E('span', {}, [ '-' ]);

		chart.rrd(data.rrdPath(host, dev), '1d', 'MAX').then((r) => {
			/* if_octets: rx, tx bytes/s; the WAN's rx is the download */
			const peak = (k) => Math.max(0, ...((r?.cols?.[k] || []).filter((v) => v != null))) * 8 / 1e6;
			const d = peak(0), u = peak(1);

			if (!r || (!d && !u))
				return cell.dataset.tip = _('No peak-rate history yet; it starts after a few minutes.');
			if (!cap) {
				cell.dataset.tip = _('Peak in the last day: ↓ %s, ↑ %s Mbit/s. Run a speed test through this WAN (or set Smart Queues rates) to see it against the line capacity.').format(d.toFixed(1), u.toFixed(1));
				return dom.content(cell, [ `${data.fmtMbit(d)} / ${data.fmtMbit(u)}` ]);
			}

			const pct = (v, c) => `${Math.round(v / c * 100)}%`;
			const hi = Math.max(d / cap.down, u / cap.up) >= 1;

			cell.className = hi ? 'u-dwarn' : '';
			cell.dataset.tip = _('Peak in the last day: ↓ %s, ↑ %s Mbit/s, against ↓ %s, ↑ %s Mbit/s (%s)').format(d.toFixed(1), u.toFixed(1), cap.down.toFixed(0), cap.up.toFixed(0), cap.src);
			dom.content(cell, [ `${pct(d, cap.down)} / ${pct(u, cap.up)}` ]);
		});

		return cell;
	},

	/* is interface n (or its DHCPv6 child) the router's default route */
	isUplink(n) {
		const cur = this.snap?.uplink?.iface?.interface;

		return !!cur && (n == cur || `${n}_6` == cur);
	},

	/*
	 * The ISP of a WAN row: the uplink's from cortex.isp status (the
	 * dashboard's), another WAN's looked up through its own device
	 * (cortex.isp wans, filled in when it answers), else that of a WAN on
	 * the same port (a provider's voice or IPTV VLAN next to its Internet
	 * one, which may not reach the Internet itself).
	 */
	ispOf(s, sibling) {
		const n = s['.name'];

		if (!this.live[n]?.up || !this.isp?.enabled)
			return null;
		if (this.isUplink(n) && this.isp.name)
			return this.isp;

		const w = [ n, `${n}_6`, `${n}6` ].map((x) => this.ispW?.[x]).filter((x) => x?.name)[0];

		if (w || sibling)
			return w || null;

		const port = wan.baseDev(s.device).split('.')[0];

		return port ? this.wans().filter((x) => x['.name'] != n && wan.baseDev(x.device).split('.')[0] == port)
			.map((x) => this.ispOf(x, true)).filter(Boolean)[0] || null : null;
	},

	ispCell(s) {
		if (!this.live[s['.name']]?.up || !this.isp?.enabled)
			return null;

		const cell = E('span', { 'class': 'u-isp' });
		const fill = () => {
			const isp = this.ispOf(s);

			if (!isp)
				return dom.content(cell, '-');

			const img = E('img', { 'class': 'u-isp-logo', 'alt': '', 'referrerpolicy': 'no-referrer', 'loading': 'lazy', 'width': 16, 'height': 16,
				'src': data.ispLogo(isp.asn) });

			img.addEventListener('error', () => img.remove());
			cell.dataset.tip = `AS${+isp.asn}`;
			dom.content(cell, [ isp.asn ? img : '', isp.name ]);
		};

		fill();
		/* the other WANs: asked once per page (every cell is filled at each
		 * answer); a lookup still running is asked again a little later */
		if (!this.isUplink(s['.name'])) {
			(this.ispFills ??= []).push(fill);
			if (!this.ispP) {
				const names = this.wans().map((x) => x['.name']).flatMap((x) => [ x, `${x}_6`, `${x}6` ]);
				const ask = () => L.resolveDefault(callIspWans(names), null).then((w) => {
					if (w) this.ispW = w;
					this.ispFills.forEach((f) => f());
					return w;
				});

				this.ispP = ask().then((w) => Object.values(w || {}).some((x) => x.pending) ? new Promise((ok) => setTimeout(ok, 12000)).then(ask) : null);
			}
		}

		return cell;
	},

	portName(dev) {
		return dev ? `${wanform.portLabel(dev)} (${dev})` : '-';
	},

	/*
	 * IT01/IT02, the 10.6 page: the WAN table (its header and Create New
	 * stay when nothing is configured; the LAN-gateway disclosure sits
	 * below it), the port table with each port's WAN assignment, then Flow
	 * Control. Offloading, speed
	 * test history and latency targets are under Advanced.
	 */
	list() {
		history.replaceState(null, '', location.pathname);
		const wans = this.wans();
		const gw = this.snap?.uplink;
		/* the uplink: the Internet Latency targets; another WAN: the
		 * failover probe's round trip through it (WAN Mode) */
		const lat = (s) => {
			const n = s['.name'];

			if (!this.live[n]?.up)
				return null;
			if (this.isUplink(n)) {
				const t = this.lat?.targets?.filter((x) => x.enabled !== false && x.current != null)[0];

				return t ? `${Math.round(t.current)} ms` : null;
			}

			const m = (this.mwan?.wans || []).filter((w) => w.name == n && w.up && w.rtt != null)[0];

			return m ? `${Math.round(m.rtt)} ms` : null;
		};
		const cols = [
			[ _('ISP'), (s) => this.ispCell(s) ],
			[ _('Name'), (s) => {
				const st = this.live[s['.name']];
				const el = set.status(st?.up, data.netLabel(s['.name']));
				const why = wan.downWhy(st);

				if (zwan.isNew('network', s['.name'])) el.append(E('span', { 'class': 'u-muted' }, [ ` · ${zwan.WAITS}` ]));
				else if (why) { el.append(E('span', { 'class': 'u-muted' }, [ ` · ${why[0]}` ])); el.dataset.tip = why[1]; }
				return el;
			} ],
			[ _('Interface'), (s) => TYPE[s.proto] || s.proto ],
			[ _('IPv4 Address'), (s) => (this.live[s['.name']]?.['ipv4-address'] || []).map((a) => a.address)[0] ],
			[ _('IPv6 Address'), (s) => {
				const n = s['.name'], ifs = [ this.live[`${n}6`], this.live[`${n}_6`], this.live[n] ].filter(Boolean);
				const a = ifs.flatMap((i) => i['ipv6-address'] || []).filter((x) => !data.isLinkLocal(x.address))[0];
				const p = ifs.flatMap((i) => i['ipv6-prefix'] || [])[0];

				return a ? a.address : p ? `${p.address}/${p.mask}` : (ifs.flatMap((i) => i['ipv6-address'] || [])[0] || {}).address;
			} ],
			[ _('Port'), (s) => {
				const [ dev, vid ] = wan.baseDev(s.device).split('.');
				const u = wifiwan.uplink(s['.name']);

				return u ? `${_('WiFi')} · ${data.BAND[data.bandOf(uci.get('wireless', u.radio))] || u.radio}` :
					dev ? `${wanform.portLabel(dev)}${vid ? ` · VLAN ${vid}` : ''}` : null;
			} ],
			[ _('Uptime'), (s) => this.live[s['.name']]?.uptime ? data.fmtDuration(this.live[s['.name']].uptime) : null ],
			[ _('Peak Util.'), (s) => this.peakUtil(s) ],
			[ _('Latency'), lat ]
		];
		const wanOf = (dev) => wans.filter((s) => wan.baseDev(s.device).split('.')[0] == dev).map((s) => data.netLabel(s['.name']));
		const portRows = (this.snap?.ports || []);
		const advanced = this.advanced ??= !!location.hash;
		const adv = E('div', { 'class': 'u-it-adv', 'hidden': advanced ? null : '' }, [
			E('div', { 'id': 'u-offload' }, set.box(_('Flow Offloading'), 'cpu', this.offload(), null, 'internet-offload')),
			set.box(_('WAN Access'), 'globe', this.wanAccess(), null, 'internet-wan-access'),
			set.box(_('IPv6 Through the Router in Front'), 'shield', this.upstream6(), null, 'internet-upstream6'),
			/* speed test (package cortex-speedtest): only when it is installed */
			this.sched ? E('div', { 'id': 'u-speedtest' }, set.box(_('Speed Test'), 'gauge',
				this.speedBox(), null, 'internet-speedtest')) : '',
			/* internet latency targets (package cortex-latency) */
			this.lat ? E('div', { 'id': 'u-latency' }, set.box(_('Internet Latency'), 'activity',
				this.latBox(), [ [ _('Dashboard'), L.url('admin/dashboard') ] ], 'internet-latency')) : '',
			set.links([ [ _('Diagnostics'), L.url('admin/settings/system/diagnostics') ] ])
		]);
		const fold = E('button', { 'type': 'button', 'class': 'u-fold', 'aria-expanded': String(advanced), 'click': (ev) => {
			this.advanced = adv.hidden;
			adv.hidden = !adv.hidden;
			ev.currentTarget.setAttribute('aria-expanded', String(!adv.hidden));
		} }, [ _('Advanced'), data.icon('chevron-down') ]);
		const fc = E('span', { 'class': 'u-it-fc' }, [ '…' ]);

		/* Flow Control: Ethernet pause-frame negotiation, read from the WAN-capable ports */
		Promise.all(portRows.map((p) => data.devStatus(p.device))).then((all) => {
			const known = all.filter((d) => d?.['flow-control']);
			const on = known.filter((d) => d['flow-control'].autoneg).length;

			dom.content(fc, [ !known.length ? _('Not reported by the ports.') : on == known.length ? _('On') : on ? _('On for %d of %d ports').format(on, known.length) : _('Off') ]);
		});

		const rp = repeater.find();

		dom.content(this.root, [
			/* the WiFi repeater: not a WAN, so above the WAN list */
			rp ? rpui.box(rp, Object.values(this.live), () => this.editWifi(rp, true), () => this.again()) :
				rpui.pending(wifiwan.uplink(), Object.values(this.live), () => this.again()),
			...wwui.clashBoxes(Object.values(this.live), () => this.again()),
			set.box(null, null, set.table(cols, wans, (s) => this.edit(s)), [ [ _('Create New'), () => this.edit(null) ] ]),
			/* failover / load balance (package cortex-multiwan) */
			this.mwan ? E('div', { 'id': 'u-multiwan' }, set.box(_('WAN Mode'), 'split', multiwan.settings(set, this.mwan,
				() => set.staged().then(() => this.again())), null, 'internet-multiwan')) : '',
			E('div', { 'class': 'u-it-ports' }, [
				set.table([
					[ _('Port'), (p) => p.label ],
					[ _('WAN Assignment'), (p) => wanOf(p.device).join(', ') || null ],
					[ _('Speed'), (p) => p.up ? data.linkSpeed(p.speed) : null ],
					[ _('Connection'), (p) => p.up ? _('Connected') : _('Not Connected') ]
				], portRows),
				E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }, [ _('Flow Control') ]), fc ])
			]),
			wans.length || rp ? '' : set.info([ _('No Internet connection is configured on this router.'),
				gw ? _('It reaches the Internet through %s on %s.').format(gw.gateway, data.netLabel(gw.iface.interface)) : '' ].filter(Boolean).join(' ')),
			fold,
			adv
		]);
	},

	/* the boxes with a Save button of their own: shown only while something differs */
	speedBox() {
		const node = E('div', {}, speedtest.settings(set, this.sched, this.hist, () => set.staged().then(() => speedtest.schedule()).then((s) => {
			this.sched = s || this.sched;
			this.list();
		})));

		return zwan.saveOnDiff(node, node.querySelector('.u-sacts button'));
	},

	latBox() {
		const node = latency.settings(set, this.lat);

		return zwan.saveOnDiff(node, node.querySelector('.u-lat-sacts button'));
	},

	/*
	 * Connection n (or its IPv6 companion) now, with renew, release and
	 * reconnect (rpcd zentra.wan connection), above its settings.
	 */
	details(n) {
		/* saved, but the router does not know it yet: nothing to show or to connect */
		if (zwan.isNew('network', n))
			return set.info(_('This connection is saved but not in use yet. Confirm it under Unsaved Changes.'));

		const box = E('div', {});
		const ifs = () => [ n, `${n}6`, `${n}_6` ].map((x) => this.live[x]).filter(Boolean);
		const all = (k) => ifs().flatMap((i) => i[k] || []);
		const reload = () => set.ifaces().then((l) => {
			l.forEach((i) => this.live[i.interface] = i);
			draw();
		});
		const act = (action) => zwan.connection(n, action).then(() => {
			const six = [ `${n}6`, `${n}_6` ].filter((x) => this.live[x] && !this.live[x].dynamic);

			return action == 'release' ? null : Promise.all(six.map((x) => zwan.connection(x, action).catch((e) => console.warn(e))));
		}).then(() => new Promise((ok) => window.setTimeout(ok, 4000))).then(() => reload());
		const row = (label, val) => val ? E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }, [ label ]), E('div', { 'class': 'u-fctl' }, [ E('div', { 'class': 'u-fstatic' }, [ val ]) ]) ]) : '';
		const draw = () => {
			const i = this.live[n];
			const why = wan.downWhy(i);
			const gw = all('route').filter((r) => r.mask == 0 && r.nexthop && r.nexthop != '::').map((r) => r.nexthop);
			const uniq = (l) => Array.from(new Set(l)).join(', ');
			const ask = (action, title, text, word) => () => zwan.confirm(title, text, word, () => {
				dom.content(box, E('p', { 'class': 'spinning' }, [ _('Working…') ]));
				return act(action).catch((e) => { zwan.fail(e); draw(); });
			});
			const cutText = _('This router and its devices are offline until the connection is back.');

			dom.content(box, [
				E('div', { 'class': 'u-form' }, [
					row(_('Status'), set.status(i?.up, i?.up ? _('Connected') : why ? `${_('Not Connected')} · ${why[0]}` : _('Not Connected'))),
					row(_('Uptime'), i?.up && i.uptime ? data.fmtDuration(i.uptime) : null),
					row(_('IPv4 Address'), uniq(all('ipv4-address').map((a) => `${a.address}/${a.mask}`))),
					row(_('IPv6 Address'), uniq(all('ipv6-address').map((a) => `${a.address}/${a.mask}`))),
					row(_('Delegated Prefix'), uniq(all('ipv6-prefix').map((a) => `${a.address}/${a.mask}`))),
					row(_('Gateway'), uniq(gw)),
					row(_('DNS Servers'), uniq(all('dns-server'))),
					row(_('Lease Time'), i?.up && +i.data?.leasetime ? data.fmtDuration(+i.data.leasetime) : null)
				]),
				E('div', { 'class': 'u-slinks' }, [
					i?.up && i.proto == 'dhcp' ? E('button', { 'type': 'button', 'class': 'u-link', 'click': ask('renew', _('Renew Address'),
						_('Ask the provider to renew the address? The connection normally stays up.'), _('Renew')) }, [ _('Renew') ]) : '',
					i?.up ? E('button', { 'type': 'button', 'class': 'u-link', 'click': ask('reconnect', _('Reconnect'), cutText, _('Reconnect')) }, [ _('Reconnect') ]) :
						E('button', { 'type': 'button', 'class': 'u-link', 'click': ask('connect', _('Connect'), _('Start this connection now?'), _('Connect')) }, [ _('Connect') ]),
					i?.up ? E('button', { 'type': 'button', 'class': 'u-link', 'click': ask('release', i.proto == 'dhcp' ? _('Release Address') : _('Disconnect'),
						_('The connection stays down until you select Connect or restart the router.'), i.proto == 'dhcp' ? _('Release') : _('Disconnect')) }, [ i.proto == 'dhcp' ? _('Release') : _('Disconnect') ]) : ''
				])
			]);
		};

		draw();

		return box;
	},

	/*
	 * A 4G/5G modem or router in front with its own firewall drops Internet
	 * IPv6 to this router, so the Dynamic DNS name does not answer even with
	 * WAN Access on. For one with fw4 and SSH, this signs in once and
	 * adds a rule there that lets IPv6 through to this router only (found
	 * by its MAC address, so it follows a new address). The password is
	 * used for that one call and never stored.
	 */
	upstream6() {
		const f = new set.Form();
		const msg = E('div', { 'class': 'u-fhelp', 'role': 'status', 'style': 'margin-top:8px' });
		const say = (nodes, bad) => { msg.style.color = bad ? 'var(--u-red)' : ''; dom.content(msg, nodes); };
		const gw = (uci.get('network', 'wan', 'gateway')) || '';

		f.input('host', _('Router Address'), gw, { placeholder: '192.168.1.1',
			help: _('The LAN address of the modem or router this one is connected to (its web page address).') });
		f.input('user', _('SSH User'), 'root', {});
		f.input('pass', _('SSH Password'), '', { password: true,
			help: _('Used once to sign in, never stored. Works with a router in front that uses open firmware from 2022 or newer and allows SSH sign-in.') });

		/* the gateway from the live WAN status when the WAN uses DHCP */
		set.ifaces().then((l) => {
			const s = (l || []).find((x) => x.interface == 'wan');
			const nh = (s?.route || []).find((r) => r.target == '0.0.0.0' && r.nexthop)?.nexthop;
			const el = [ ...f.node.querySelectorAll('input') ].find((i) => i.getAttribute('aria-label') == _('Router Address'));
			if (nh && el && !el.value) el.value = nh;
		});

		const show = (r) => {
			if (!r?.ok) return say([ r?.error || _('No answer.') ], true);
			if (r.kind == 'openwrt-fw3') return say([ _('The firmware of the router in front is too old for this.') ], true);
			if (r.kind != 'openwrt') return say([ _('The router in front does not support this. Allow incoming IPv6 to this router (or its port 443) in its own settings.') ], true);
			const fp = r.fingerprint ? E('div', { 'class': 'u-muted' }, [ _('SSH key of the router in front: %s').format(r.fingerprint) ]) : '';
			if (!r.installed) return say([ _('Not set up on the router in front.'), fp ]);
			say([ _('Set up: Internet IPv6 reaches this router through the router in front (zone %s).').format(r.zone || '-'),
				(r.allowed || []).length ? E('div', {}, [ _('Allowed now: %s').format(r.allowed.join(', ')) ]) : '', fp ]);
		};
		const run = (action) => async (ev) => {
			const v = f.values();
			if (!v.host || !v.pass) return say([ _('Enter the router address and the SSH password.') ], true);
			if (action == 'remove' && !confirm(_('Remove the IPv6 rule from the router in front?'))) return;
			ev.target.disabled = true;
			say([ action == 'install' ? _('Signing in and setting up…') : action == 'remove' ? _('Removing…') : _('Checking…') ]);
			try {
				show(await callUpstream6(action, v.host.trim(), (v.user || 'root').trim(), v.pass));
			} catch (e) {
				say([ e.message || String(e) ], true);
			} finally { ev.target.disabled = false; }
		};
		const b = (label, action, cls) => E('button', { 'type': 'button', 'class': `btn${cls ? ` ${cls}` : ''}`, 'click': run(action) }, [ label ]);

		return [
			E('p', { 'class': 'u-muted', 'style': 'margin:0 0 12px' }, [
				_('If this router is behind a 4G/5G modem or another router, that one\'s firewall usually blocks IPv6 from the Internet, so Dynamic DNS and WAN Access over IPv6 do not answer. For a modem that allows SSH sign-in this can add a rule there that lets IPv6 through to this router only. It keeps working when this router gets a new address, and survives firmware updates of the router in front, but not its factory reset.') ]),
			f.node,
			E('div', { 'class': 'u-slinks' }, [ b(_('Set Up'), 'install', 'cbi-button-positive important'), b(_('Check'), 'status'), b(_('Remove'), 'remove', 'cbi-button-negative') ]),
			msg
		];
	},

	/*
	 * WAN Access: the web interface (HTTPS, port 443) reachable from the
	 * Internet, separately over IPv4 and IPv6: firewall rules cortex_wan_web4 /
	 * cortex_wan_web6 (src wan, tcp 443, ACCEPT, family ipv4 / ipv6). Plain
	 * HTTP stays LAN-only.
	 */
	wanAccess() {
		const rid = { 4: 'cortex_wan_web4', 6: 'cortex_wan_web6' };
		const on = (v) => { const r = uci.get('firewall', rid[v]); return !!r && r.enabled != '0'; };
		const nopw = !!document.getElementById('u-nopw');
		const f = new set.Form();
		/* never open the router to the Internet without a password */
		const pw = (n) => (v) => nopw && v && !on(n) ? _('Set an administrator password first (Settings › System).') : null;

		f.check('v4', _('IPv4'), on(4), _('Allow the web interface from the Internet over IPv4'), { validate: pw(4),
			help: _('Reachable at https://<WAN IPv4 address>. Works only with a public IPv4 address (not behind CGNAT or another router without a port forward).') });
		f.check('v6', _('IPv6'), on(6), _('Allow the web interface from the Internet over IPv6'), { validate: pw(6),
			help: _('Reachable at https://[<router IPv6 address>] or a Dynamic DNS name with an AAAA record.') });

		return [
			nopw ? zwan.warn(_('No administrator password is set: anyone could sign in from the Internet. WAN access can be turned on once one is set (Settings › System).')) : '',
			set.info(_('Only the HTTPS web page (port 443) is opened. Use a strong password; for regular remote use, a VPN is safer.')),
			set.editor({ flat: true, form: f, back: () => this.list(), saved: () => this.list(), save: (v) => {
				[ 4, 6 ].forEach((n) => {
					const sid = rid[n];

					if (!v[`v${n}`]) { if (uci.get('firewall', sid)) uci.remove('firewall', sid); return; }
					if (!uci.get('firewall', sid)) uci.add('firewall', 'rule', sid);
					set.put('firewall', sid, 'name', `Allow-Cortex-Web-WAN-IPv${n}`);
					set.put('firewall', sid, 'src', set.WAN_ZONE);
					set.put('firewall', sid, 'proto', 'tcp');
					/* the HTTPS web interface only */
					set.put('firewall', sid, 'dest_port', '443');
					set.put('firewall', sid, 'family', `ipv${n}`);
					set.put('firewall', sid, 'target', 'ACCEPT');
					set.put('firewall', sid, 'enabled', null);
				});
			} })
		];
	},

	/*
	 * Flow offloading (firewall defaults): off, software (an nftables
	 * flowtable: after its first packets a connection skips the firewall
	 * rules and the routing lookup) or hardware (the same flowtable with
	 * "flags offload": the frame engine's PPE forwards the flow). Hardware
	 * needs the PPE (cortex.hw offload); when it is
	 * off, fw4 falls back to the software flowtable by itself. Off is
	 * written as '0', and any choice here also sets the marker
	 * system.g2425g_ppe_default, so the image default (uci-defaults
	 * 96-g2425g-ppe, which waits for a boot with the PPE loaded) never
	 * overrides it.
	 */
	offload() {
		const st = this.off;
		const d = uci.sections('firewall', 'defaults')[0];
		const cur = d?.flow_offloading == '1' ? (d.flow_offloading_hw == '1' ? 'hardware' : 'software') : 'off';
		const swOk = st?.software !== false;
		const hwOk = !!st?.hardware;
		const f = new set.Form();
		const hwWhy = !st ? _('Hardware offloading is unavailable: the router did not report its packet engine status.') :
			!st.hardware_driver ? _('Hardware offloading is unavailable: the network driver in this firmware has no packet engine support.') :
			_('Hardware offloading needs the packet engine, which is switched off since the last start. Software offloading works.');

		f.radios('mode', _('Mode'), cur, [
			[ 'off', _('Off') ],
			[ 'software', _('Software'), !swOk && cur != 'software' ],
			[ 'hardware', _('Hardware'), !hwOk && cur != 'hardware' ]
		], { help: hwOk ? _('Hardware: the packet engine forwards Ethernet flows by itself. Flows it cannot carry, such as WiFi, stay on the software path. Per-device speed limits do not work in this mode.') : hwWhy });

		if (st)
			f.text(_('Offloaded Now'), st.flows.hardware ?
				_('%d of %d connections (%d in hardware)').format(st.flows.software + st.flows.hardware, st.flows.total, st.flows.hardware) :
				_('%d of %d connections').format(st.flows.software, st.flows.total));

		const save = (v) => {
			const sid = d?.['.name'] || uci.add('firewall', 'defaults');

			set.put('firewall', sid, 'flow_offloading', v.mode == 'off' ? '0' : '1');
			set.put('firewall', sid, 'flow_offloading_hw', v.mode == 'hardware' ? '1' : null);

			/* an explicit choice: the image default must not override it later */
			const sys = uci.sections('system', 'system')[0]?.['.name'];
			if (sys)
				set.put('system', sys, 'g2425g_ppe_default', '1');
		};

		return [
			set.info(_('Once a connection has been checked by the firewall, its packets take a short path that skips the firewall rules and the routing lookup. This applies to routed traffic (to the Internet and between networks), not to devices talking within one network. It lowers the processor load per forwarded packet and raises how many packets the router can forward.')),
			cur == 'hardware' && st && !hwOk ? zwan.warn(_('Hardware offloading is selected, but the packet engine is off, so the firewall offloads in software.')) : '',
			cur != 'off' && !swOk ? zwan.warn(_('This firmware has no offloading support, so nothing is offloaded.')) : '',
			set.editor({ flat: true, form: f, back: () => this.list(), saved: () => this.list(), save })
		];
	},

	edit(s) {
		const n = s ? s['.name'] : null;

		if (n && wifiwan.isUplink(n))
			return this.editWifi(wifiwan.uplink(n));

		if (s && EDITABLE.indexOf(s.proto) < 0) {
			cui.drawer(data.netLabel(n), (close) => E('div', {}, [
				this.details(n),
				set.info(_('This connection uses %s, which this page cannot change. Remove it and create a new one to set it up here.').format(TYPE[s.proto] || s.proto)),
				set.editor({ flat: true, form: new set.Form(), back: () => { close(); this.again(); }, save: () => {},
					remove: () => this.remove(n), removeLabel: _('Remove Connection'), removeText: _('Remove the Internet connection %s?').format(data.netLabel(n)) })
			]));
			return;
		}

		const port = wan.baseDev(s?.device).split('.')[0];
		const br = L.toArray(this.bridge()?.ports);
		const ports = new Set(this.ports);
		if (port) ports.add(port);

		const { form: f, before } = wanform.build(s, {
			ports, br: br.length > 0,
			/* the newest speed test, for the Smart Queues rates */
			speed: (this.hist || []).filter((r) => r.down > 0 && r.up > 0).sort((a, b) => b.time - a.time)[0],
			up: (p) => this.snap?.ports?.find((x) => x.device === p)?.up,
			guarded: (p) => p && p !== port ? vui.wanGuard(this.snap, p) : null
		});

		if (n) {
			let gone = false;	/* only a removal changes the list behind the drawer */

			cui.drawer(data.netLabel(n), (close) => E('div', {}, [ this.details(n), set.editor({
				form: f,
				back: () => { close(); if (gone) this.again(); },
				saved: () => { close(); this.again(); },
				save: (v) => this.save(n, v, before),
				remove: () => { gone = true; return this.remove(n); },
				removeLabel: _('Remove Connection'),
				removeText: _('Remove the Internet connection %s?').format(data.netLabel(n))
			}) ]));
			return;
		}

		this.newPage('port', set.editor({
			creating: true,
			setup: true,
			saveLabel: _('Create'),
			note: _('Nothing changes until you confirm it under Unsaved Changes. If the router cannot be reached afterwards, it goes back by itself.'),
			form: f,
			back: () => this.list(),
			saved: () => this.again(),
			save: (v) => this.save(null, v, before)
		}));
	},

	/*
	 * A new connection: the page title, the choice of a port (Ethernet)
	 * or WiFi, and the editor of the one chosen. WiFi is offered
	 * when the router has a radio; one WiFi connection per router.
	 */
	newPage(kind, body) {
		const radios = wifiwan.radios().length > 0;
		const up = wifiwan.uplink() || repeater.find();
		const k = new set.Form();

		k.cards('kind', _('Connect Through'), kind, [
			[ 'port', _('A port'), _('A cable to a modem or another router'), 'cable' ],
			[ 'wifi', _('WiFi'), up ? _('Already set up: %s').format(up.s.ssid || data.netLabel(up.net)) : radios ? _('Join another WiFi network') : _('This router has no WiFi radio'), 'wifi', !radios || !!up ]
		]);
		k.node.addEventListener('cortex-form-change', () => {
			const v = k.values().kind;

			if (v != kind) v == 'wifi' ? this.editWifi(null) : this.edit(null);
		});

		dom.content(this.root, E('div', { 'class': 'u-editor u-setup-editor' }, [
			E('div', { 'class': 'u-ehead' }, [
				E('button', { 'type': 'button', 'class': 'u-back', 'click': () => this.list(), 'aria-label': _('Back') }, [ data.icon('chevron-left') ]),
				E('h2', {}, [ _('Set Up Internet') ])
			]),
			k.node,
			body
		]));
	},

	/* the WiFi connection: uplink u in the drawer (rep: u is the repeater,
	   repeater.find()), or a new one on the page */
	editWifi(u, rep) {
		const devs = wifiwan.radios();

		if (!devs.length && !u)
			return this.newPage('wifi', wwui.noRadios());

		return Promise.all([ set.radios(), chanai.status(), Promise.all(devs.map((d) => set.freqs(d.name))) ]).then(([ rinfo, ai, fl ]) => {
			const freqs = {};

			devs.forEach((d, i) => freqs[d.name] = fl[i] || []);

			const { form: f, save } = wwui.build(u, { rinfo, ai, freqs, repeater: !!rep,
				extend: () => rpui.extend(u, Object.values(this.live), () => this.again()) });

			/* a repeater is stopped or removed from its box (repeaterui.undo()),
			   which says where the router answers afterwards */
			if (u && rep) {
				cui.drawer(_('WiFi Repeater'), (close) => set.editor({
					form: f,
					back: () => close(),
					saved: () => { close(); this.again(); },
					save: save
				}));
				return;
			}

			if (u) {
				let gone = false;

				cui.drawer(data.netLabel(u.net), (close) => E('div', {}, [ this.details(u.net), set.editor({
					form: f,
					back: () => { close(); if (gone) this.again(); },
					saved: () => { close(); this.again(); },
					save: save,
					remove: () => { gone = true; wanform.removeExtras(u.net); wifiwan.remove(u); },
					removeLabel: _('Remove Connection'),
					removeText: _('Remove the WiFi Internet connection to %s? This router\'s own WiFi stays as it is.').format(u.s.ssid || data.netLabel(u.net))
				}) ]));
				return;
			}

			this.newPage('wifi', set.editor({
				creating: true,
				setup: true,
				saveLabel: _('Create'),
				note: _('Nothing changes until you confirm it under Unsaved Changes. Do that over a cable or the other band: the WiFi on the band you pick restarts then. If this page cannot reach the router afterwards, it goes back to the previous settings by itself.'),
				form: f,
				back: () => this.list(),
				saved: () => this.again(),
				save: save
			}));
		});
	},

	save(n, v, before) {
		return wanform.save(n, v, this.ports, before);
	},

	remove(n) {
		wanform.removeExtras(n);
		return wan.remove(n, this.ports);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
