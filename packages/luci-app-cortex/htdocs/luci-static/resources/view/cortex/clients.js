'use strict';
'require view';
'require dom';
'require uci';
'require ui';
'require cortex.data as data';
'require cortex.ui as cui';
'require rpc';
'require fs';
'require cortex.chart as chart';
'require cortex.hw as hw';
'require cortex.wgtun as tun';
'require cortex.zwan as zwan';
'require cortex.set as set';

/*
 * Cortex client list: one row per MAC address the router knows about
 * (neighbour table, DHCP leases, Wi-Fi association lists), a filter panel
 * and a properties panel. Licensed to the public under the Apache License 2.0.
 */

const EXP_TIP = _('Estimate, not a measurement: wired clients are rated by their port link, WiFi clients by signal strength.');

function ip6Of(c) {
	const l = (c.ip6addrs || []).filter(Boolean);
	return l.find((a) => /^[23]/.test(a)) || l.find(data.isULA) || l[0] || null;
}

function ipKey(ip) {
	return data.ip2n(ip) ?? String(ip || '');
}

/* the tone of an experience word: data.SIGNAL_TIERS has the words and
   tones, anything else rated (Poor) is bad */
function expTone(e) {
	const t = data.SIGNAL_TIERS.filter((x) => x[1] == e)[0];

	return t ? `u-${t[2]}` : e ? 'u-bad' : '';
}

function rate(v, cls, arrow) {
	return (v == null) ? null : E('span', { 'class': cls }, [ arrow ? E('span', { 'class': 'u-arrow' }, [ arrow ]) : '', data.fmtRate(v) ]);
}

/* Filter groups, in the 10.6 order: [ id, title, value(client), fixed keys ]
   Fixed keys stay listed with a zero count (e.g. WiFi with radios off). */
const GROUPS = [
	[ 'status', _('Status'), (c) => c.online ? _('Online') : _('Offline'), [ _('Online'), _('Offline') ] ],
	[ 'conn', _('Connection'), (c) => c.wireless || c.lastWifi ? _('WiFi') : c.port || c.online ? _('Wired') : null, [ _('Wired'), _('WiFi') ] ],
	[ 'net', _('VLANs'), (c) => c.network ],
	[ 'port', _('Ports'), (c) => c.port ? c.via : null ],
	[ 'vendor', _('Vendors'), (c) => c.vendor ],
	[ 'speed', _('Link Speeds'), (c) => c.wireless ? null : c.tech ],
	[ 'cfg', _('Configuration'), (c) => c.lease && !(c.lease.expires > 0) ? _('Fixed IP') : _('Default') ]
];

const CLASS_NAME = data.CLASS_NAME;

/* icon picker categories: [ group, title, classes ]; the classes of each
   group come from data.CLASS_GROUP (cortex-clientid's fingerprint.uc GROUP,
   checked by the cortex-clientid tests) */
const ICON_CATEGORIES = [
	[ 'handheld', _('Phones & Tablets') ],
	[ 'computer', _('Computers') ],
	[ 'watch', _('Watches') ],
	[ 'media', _('TV & Audio') ],
	[ 'console', _('Game Consoles') ],
	[ 'printer', _('Printers') ],
	[ 'camera', _('Cameras') ],
	[ 'network', _('Network Devices') ],
	[ 'iot', _('Smart Home') ]
].map(([ id, title ]) => [ id, title, Object.keys(data.CLASS_GROUP).filter((k) => data.CLASS_GROUP[k] == id) ]);

function canLoadDeviceImages(devices) {
	const urls = devices.slice(0, 2).map((d) => data.devImage({ id: d.dev_id }, 48)?.src).filter(Boolean);

	if (!urls.length || !navigator.onLine)
		return Promise.resolve(false);

	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve(false), 2500);
		let left = urls.length;

		const done = (ok) => {
			clearTimeout(timer);
			resolve(ok);
		};

		urls.forEach((url) => {
			const image = new Image();
			image.referrerPolicy = 'no-referrer';
			image.onload = () => done(true);
			image.onerror = () => { if (--left == 0) done(false); };
			image.src = url;
		});
	});
}

/* names, notes and icons given by hand (cortex-clientid reads them): sections
   "client" and "client_icon" of this config */
const NAMES = 'cortex';
const FACTS = [ 'name', 'note', 'vendor', 'model' ];
/* as the router reads a typed text (cortex.clientid.wire clean()) */
const tidy = (v) => String(v || '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/  +/g, ' ').trim();
const named = (type, mac) => uci.sections(NAMES, type).filter((s) => String(s.mac || '').toUpperCase() == mac).pop();

const callHistory = rpc.declare({ object: 'cortex.clientid', method: 'history', params: [ 'mac', 'range' ] });

return view.extend({
	load() {
		return Promise.all([ data.useStyles(), data.load(), set.loadOpt([ NAMES ]), zwan.loadWaiting() ]).then((r) => r[1]);
	},

	render(snap) {
		this.snap = snap;
		this.query = '';
		this.filters = {};
		this.showLL = false;

		this.table = new cui.Table([
			{ key: 'online', title: '', cls: 'u-c-dot', fixed: true, render: (c) => cui.dot(c.online ? 'ok' : '') },
			{ key: 'display', w: 142, title: _('Name'), fixed: true, m: 'name', action: true, cls: 'u-c-name u-c-client-name', render: (c) => this.nameCell(c) },
			{ key: 'vendor', w: 82, title: _('Vendor') },
			{ key: 'via', w: 118, title: _('Connection'), m: 'sub' },
			{ key: 'network', w: 88, title: _('Network') },
			{ key: 'ssid', w: 88, title: _('WiFi'), value: (c) => c.wireless ? c.wireless.iface.ssid : null },
			{ key: 'experience', w: 104, title: _('Experience'), tip: EXP_TIP, render: (c) => c.experience ? E('span', { 'class': expTone(c.experience) }, [ c.experience ]) : null },
			{ key: 'tech', w: 102, title: _('Technology'), render: (c) => c.tech ? E('span', { 'class': c.wireless ? '' : 'u-ok' }, [ c.tech ]) : null },
			{ key: 'channel', w: 130, title: _('Channel'), value: (c) => c.wireless ? c.wireless.iface.radio.channel : null },
			{ key: 'ip', w: 98, title: _('IPv4 Address'), m: 'sub', value: (c) => ipKey(c.ipaddrs?.[0] || ''), render: (c) => c.ipaddrs?.[0] || null },
			/* the first global IPv6 address (ULA, then link-local, if none) */
			{ key: 'ip6', w: 160, title: _('IPv6 Address'), hidden: true, cls: 'u-mono u-c-ip6',
				value: (c) => ip6Of(c), render: (c) => ip6Of(c) ? E('span', { 'data-tip': (c.ip6addrs || []).join('\n') }, [ ip6Of(c) ]) : null },
			{ key: 'mac', title: _('MAC Address'), hidden: true, cls: 'u-mono' },
			{ key: 'activity', w: 98, title: _('Activity'), m: 'end', render: (c) => rate(c.activity, '') },
			{ key: 'down', w: 98, title: _('Download'), render: (c) => rate(c.down, 'u-down', '↓') },
			{ key: 'up', w: 98, title: _('Upload'), render: (c) => rate(c.up, 'u-up', '↑') },
			{ key: 'usage', w: 114, title: _('Data Usage'), tip: _('Traffic in the current accounting period, not the last 24 hours.'), value: (c) => (c.rx_bytes != null) ? c.rx_bytes + c.tx_bytes : null, render: (c) => (c.rx_bytes != null) ? data.fmtBytes(c.rx_bytes + c.tx_bytes) : null },
			{ key: 'uptime', w: 134, title: _('Uptime'), render: (c) => c.uptime ? data.fmtDuration(c.uptime) : null }
		], {
			id: 'clients',
			rowKey: 'mac',
			noun: _('Client Devices'),
			onclick: (c) => this.selectClient(c.mac),
			noData: [ _('No clients yet'), _('Devices appear here once they talk to the router.') ]
		});

		this.note = E('p', { 'class': 'u-tbl-note' });
		this.panel = new cui.Panel({ onclose: () => this.closed() });
		const search = cui.search(_('Search'), (q) => { this.query = q; this.draw(); });

		this.viewBox = E('div');

		const phonebar = cui.side([
			search,
			this.viewBox,
			cui.links([
				[ _('Clear Filters'), () => {
					search.querySelector('input').value = '';
					this.query = '';
					this.filters = {};
					this.draw();
				} ],
				[ _('Fixed Addresses'), () => location.href = L.url('admin/settings/network/dns') ],
				[ _('Customize Columns'), () => this.table.customize(), false, null, 'u-wide-only' ]
			])
		]);

		const root = E('div', { 'class': 'u-list' }, [
			phonebar,
			this.table.node,
			E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot, this.note ])
		]);

		this.draw();
		this.startLive();

		const syncPanel = () => {
			const mac = /(?:^#|&)client=([0-9A-Fa-f:]{17})(?:&|$)/.exec(location.hash)?.[1];
			if (mac)
				this.open(mac.toUpperCase());
			else
				this.panel.close();
		};
		window.addEventListener('hashchange', syncPanel);
		window.setTimeout(syncPanel, 0);

		data.poll(() => data.load(true).then((s) => {
			this.snap = s;
			this.draw();

			/* The Settings tab holds inputs; do not redraw under the user. */
			if (this.panel.isOpen && this.table.selected && this.panel.active != 'settings')
				this.open(this.table.selected, true);
		}), 3);

		return root;
	},

	/* Live rates from the cortex.live event stream (the dashboard's feed),
	   over a second: each device's internet traffic, on a port of its own,
	   behind a switch or on Wi-Fi, offloaded or not. Without the stream the
	   bandwidth monitor's figure stays. */
	startLive() {
		this.liveLast = null;
		this.liveRates = null;

		if (!window.ReadableStream || !window.AbortController || !L.env.sessionid)
			return;

		let ctl = null;
		const stop = () => { ctl?.abort(); ctl = null; this.liveLast = null; this.liveRates = null; };
		const start = () => {
			stop();
			if (document.hidden)
				return;

			const mine = ctl = new AbortController();
			const retry = () => { if (ctl === mine) window.setTimeout(() => { if (ctl === mine) start(); }, 5000); };

			fetch(`${(L.env.ubuspath || '/ubus').replace(/\/+$/, '')}/subscribe/cortex.live`, {
				headers: { 'Authorization': `Bearer ${L.env.sessionid}` }, cache: 'no-store', signal: mine.signal
			}).then((res) => {
				if (!res.ok || !/event-stream/.test(res.headers.get('Content-Type') || ''))
					throw new Error('no event stream');

				const reader = res.body.getReader(), dec = new TextDecoder();
				let buf = '';
				const pump = () => reader.read().then(({ done, value }) => {
					if (done)
						throw new Error('event stream ended');

					buf = (buf + dec.decode(value, { stream: true })).replace(/\r\n/g, '\n');

					for (let k; (k = buf.indexOf('\n\n')) >= 0; ) {
						const d = buf.slice(0, k).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('\n');

						buf = buf.slice(k + 2);
						if (d && ctl === mine) {
							try { this.feedLive(JSON.parse(d)); }
							catch (e) {}
						}
					}

					return pump();
				});

				return pump();
			}).catch(retry);
		};

		document.addEventListener('visibilitychange', start);
		start();
	},

	/* msg.c: { MAC: [ up_bytes, down_bytes ] }, about once a second */
	feedLive(msg) {
		if (!msg?.c || !Number.isFinite(msg.ct))
			return;

		const p = this.liveLast, s = p ? (msg.ct - p.t) / 1000 : 0;

		this.liveLast = { t: msg.ct, c: msg.c };
		if (!(s > 0))
			return;

		this.liveRates = {};
		Object.entries(msg.c).forEach(([ mac, v ]) => {
			/* not there last time: it started from 0 */
			const l = p.c[mac] || [ 0, 0 ];

			this.liveRates[mac] = { up: Math.max(0, v[0] - l[0]) * 8 / s, down: Math.max(0, v[1] - l[1]) * 8 / s };
		});

		if (this.rows) {
			this.applyLive();
			this.table.update(this.rows, this.rowsFiltered);
		}
	},

	applyLive() {
		if (!this.liveRates)
			return;

		this.all().forEach((c) => {
			const r = this.liveRates[c.mac.toUpperCase()] || { up: 0, down: 0 };

			c.down = r.down;
			c.up = r.up;
			c.activity = r.down + r.up;
		});
	},

	all() {
		return this.showLL ? this.snap.clients.concat(this.snap.llonly || []) : this.snap.clients;
	},

	nameCell(c) {
		const detail = [ c.gateway ? _('Gateway') : '', c.llonly ? _('IPv6 link-local only') : '' ].filter(Boolean).join(' · ');
		return E('span', { 'class': 'u-name', 'title': detail || null }, [
			cui.client(c, 20),
			E('span', { 'class': 'u-name-t' }, [
				E('span', {}, [ c.display ]),
				E('span', { 'class': 'u-sub' }, [ [ c.via, c.ip ].filter(Boolean).join(' · ') ])
			])
		]);
	},

	draw() {
		const all = this.all();
		const q = this.query;

		/* Group counts are taken over the search result, so they add up. */
		const searched = all.filter((c) => !q || [ c.display, c.name, c.ip, c.mac, c.via, c.vendor, c.network ]
			.concat(c.ipaddrs || [], c.ip6addrs || []).some((v) => v && String(v).toLowerCase().indexOf(q) >= 0));

		const rows = searched.filter((c) => GROUPS.every(([ id, , fn ]) => {
			const f = this.filters[id];

			return !f || !f.length || f.indexOf(fn(c)) >= 0;
		}));

		const group = ([ id, title, fn, fixed ]) => {
			const counts = {};

			(fixed || []).forEach((k) => counts[k] = 0);
			searched.forEach((c) => {
				const v = fn(c);
				if (v != null) counts[v] = (counts[v] || 0) + 1;
			});

			const keys = fixed ? Object.keys(counts) : Object.keys(counts).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

			if (!keys.length)
				return '';

			return cui.group(`clients.${id}`, title, keys.map((k) => cui.check(k, counts[k], (this.filters[id] || []).indexOf(k) >= 0, (on) => {
				const f = (this.filters[id] || []).filter((x) => x != k);

				if (on) f.push(k);
				if (f.length) this.filters[id] = f; else delete this.filters[id];

				this.draw();
			})));
		};

		dom.content(this.viewBox, GROUPS.map(group));

		this.rows = rows;
		this.rowsFiltered = q || Object.keys(this.filters).length;
		this.applyLive();
		this.table.update(rows, this.rowsFiltered);

		const ll = (this.snap.llonly || []).length;

		dom.content(this.note, ll ? [
			this.showLL
				? _('Showing %d neighbour(s) known only by an IPv6 link-local address.').format(ll)
				: _('%d neighbour(s) known only by an IPv6 link-local address (no IPv4, lease or name) are not counted as devices.').format(ll),
			' ',
			E('button', { 'class': 'u-link', 'type': 'button', 'click': () => { this.showLL = !this.showLL; this.draw(); } },
				[ this.showLL ? _('Hide') : _('Show') ])
		] : []);
	},

	selectClient(mac) {
		const hash = `#client=${mac}`;
		if (this.panel.isOpen)
			history.replaceState(history.state, '', hash);
		else
			history.pushState({ ...history.state, cortexClientPanel: true }, '', hash);
		this.open(mac);
	},

	open(mac, refresh) {
		const c = this.snap.clients.concat(this.snap.llonly || []).find((client) => client.mac == mac);

		if (!c) {
			this.panel.close();
			return;
		}

		this.table.select(mac);

		this.panel.open(c.display, [
			{ id: 'overview', icon: 'binoculars', label: _('Overview'), render: () => this.overview(c) },
			{ id: 'insights', icon: 'chart-column', label: _('Insights'), render: () => this.insights(c) },
			{ id: 'settings', icon: 'settings', label: _('Settings'), render: () => this.settings(c) }
		], refresh ? this.panel.active : 'overview');
	},

	closed() {
		this.table.select(null);
		if (history.state?.cortexClientPanel)
			history.back();
		else if (location.hash.startsWith('#client='))
			history.replaceState(history.state, '', location.pathname + location.search);
	},

	/*
	 * Overview (CL04): one card, as in 10.6: the identity block (image
	 * slot, MAC and name, where it is connected, when), Open Observability
	 * (the router's activity view for this client: the Insights tab), then
	 * the key/value rows. Diagnostic rows follow in their own card.
	 */
	overview(c) {
		const w = c.wireless;
		const addrs = (list) => list && list.length ? E('span', { 'class': 'u-addrs' }, list.map((a) => E('span', {}, [ a ]))) : null;
		const via = c.via ? E('a', { 'href': w || c.lastWifi ? L.url('admin/settings/wifi') : L.url('admin/ports') }, [ c.via ]) : null;
		const usage = c.rx_bytes != null ? data.fmtBytes(c.rx_bytes + c.tx_bytes) : null;
		const picture = cui.client(c, 80, 'cx-icon u-glyph u-dimg-l');
		const canEdit = this.snap.identify && !c.gateway && c.mac != '00:00:00:00:00:00';

		return [
			cui.section(null, [
				cui.ident({
					glyph: canEdit ? E('button', {
						'type': 'button', 'class': 'u-icon-edit', 'aria-label': _('Change Icon'),
						'data-tip': _('Change Icon'), 'click': (ev) => this.iconPicker(c, ev.currentTarget)
					}, [ picture, E('span', { 'class': 'u-icon-edit-badge' }, [ data.icon('pencil') ]) ]) : picture,
					off: !c.online, cls: 'u-pid-l',
					sub: c.mac, title: c.display,
					link: via ? [ c.online ? _('Connected to') : _('Last Connected to'), ' ', via, c.tech ? E('span', { 'class': 'u-ok' }, [ ' ', c.tech ]) : '' ] : null,
					when: c.uptime ? _('Connected for %s').format(data.fmtDuration(c.uptime)) : (c.online ? null : _('Offline')),
					action: cui.cardAction('eye', _('Open Observability'), () => { this.panel.active = 'insights'; this.panel.draw(); })
				}),
				...cui.kv([
					[ _('IPv4 Address'), addrs(c.ipaddrs) || _('Unknown') ],
					[ _('Network'), c.network ],
					[ _('Period Activity'), usage ],
					[ _('Device'), c.dev?.name ],
					[ _('Manufacturer'), c.vendor ],
					[ _('Model'), c.model ]
				])
			]),
			this.nameWaits(c) ? cui.section(null, [ E('p', { 'class': 'u-muted' }, [ _('A new name, note or icon is saved, but not applied yet.') ]) ]) : '',
			cui.section(_('Details'), cui.kv([
				[ _('Status'), E('span', { 'class': 'u-stat' }, [ cui.dot(c.online ? 'ok' : ''), c.online ? _('Online') : _('Offline') ]) ],
				[ _('IPv6 Address'), addrs(c.ip6addrs) ],
				[ _('Hostname'), c.hostname || c.ident?.fqdn ],
				[ _('Model'), c.model || c.dev?.name ],
				[ _('Operating System'), c.os ],
				[ _('Experience'), c.experience ? E('span', { 'class': expTone(c.experience), 'data-tip': EXP_TIP }, [ c.experience ]) : null ],
				[ _('Signal'), w ? `${w.sta.signal} dBm${w.sta.noise ? ` (${_('noise')} ${w.sta.noise} dBm)` : ''}` : null ],
				[ _('Channel'), w ? [ w.iface.radio.band, w.iface.radio.channel ].filter(Boolean).join(' · ') : null ],
				[ _('Rate ↓/↑'), w ? `${data.fmtRate(c.rxrate)} / ${data.fmtRate(c.txrate)}` : null ],
				[ _('DHCP Lease'), c.lease ? (c.lease.expires > 0 ? `${_('expires in')} ${data.fmtDuration(c.lease.expires)}` : _('static / unlimited')) : null ]
			]), { id: 'client.details', open: false })
		];
	},

	/* the saved name, note, vendor and model, applied or not */
	nameOf(c) {
		const s = named('client', c.mac);

		return Object.fromEntries(FACTS.map((k) => [ k, s?.[k] || '' ]));
	},

	/* stage them; an entry with nothing left is removed */
	putName(c, v) {
		const s = named('client', c.mac);

		if (!FACTS.some((k) => v[k]) && !s?.icon && !s?.class)
			return s && uci.remove(NAMES, s['.name']);

		const sid = s ? s['.name'] : uci.add(NAMES, 'client');

		if (!s) uci.set(NAMES, sid, 'mac', c.mac);
		FACTS.forEach((k) => set.put(NAMES, sid, k, v[k]));
	},

	/* the icon chosen by hand, applied or not: { dev_id, glyph }, or null */
	iconOf(c) {
		const s = named('client_icon', c.mac);

		return s ? { dev_id: +s.dev_id || null, glyph: s.glyph } : null;
	},

	putIcon(c, d) {
		const s = named('client_icon', c.mac);

		if (!d)
			return s && uci.remove(NAMES, s['.name']);

		/* the name the router looks for */
		const sid = s ? s['.name'] : uci.add(NAMES, 'client_icon', `icon_${c.mac.toLowerCase().replace(/:/g, '')}`);
		const put = (k, x) => set.put(NAMES, sid, k, x);

		put('mac', c.mac);
		put('dev_id', d.dev_id ? String(d.dev_id) : null);
		put('name', d.dev_id ? d.name : null);
		put('vendor', d.dev_id ? d.vendor : null);
		put('glyph', d.dev_id ? d.icon : d.glyph);
	},

	/* is a saved name or icon not in use yet? */
	nameWaits(c) {
		const waits = (type, inUse) => { const s = named(type, c.mac); return s ? zwan.waits(NAMES, s['.name']) : !!inUse; };

		return !!this.snap.identify && (waits('client', c.ident?.alias) || waits('client_icon', c.ident?.override));
	},

	/* save what was staged; nothing is applied. Resolves to what to do next,
	   or '' when the save only took back what was waiting */
	hold() {
		return uci.save().then(() => set.staged().catch((e) => {
			console.warn(e);
			throw new Error(_('Saved. Reload this page to see it under Unsaved Changes.'));
		})).then(() => Object.values(ui.changes.changes || {}).some((l) => l?.length) ? ` ${_('Confirm it under Unsaved Changes to use it.')}` : '');
	},

	iconPicker(c, trigger) {
		const current = this.iconOf(c);
		let selection = current, remote = false, saving = false, timer, request = 0;
		const search = E('input', { type: 'search', class: 'cbi-input-text', maxlength: 96,
			'placeholder': _('Search by name or vendor'), 'aria-label': _('Search by name or vendor') });
		const category = E('select', { 'class': 'cbi-input-select', 'aria-label': _('Category') }, [
			E('option', { value: '' }, [ _('All Categories') ]),
			...ICON_CATEGORIES.map(([ id, title ]) => E('option', { value: id }, [ title ]))
		]);
		const grid = E('div', { 'class': 'u-icon-grid', 'role': 'group', 'aria-label': _('Icons') });
		const status = E('div', { 'class': 'u-acts-msg', 'role': 'status' }, [ _('Loading icons…') ]);
		const same = (a, b) => a?.dev_id == b?.dev_id && (a?.dev_id || a?.glyph == b?.glyph);
		const active = () => grid.isConnected && document.body.classList.contains('modal-overlay-active');
		const close = () => {
			clearTimeout(timer);
			request++;
			ui.hideModal();
			(trigger.isConnected ? trigger : this.panel.node.querySelector('.u-icon-edit'))?.focus();
		};

		const write = async (value) => {
			saving = true;
			form.inert = true;
			cancel.disabled = reset.disabled = save.disabled = true;

			try {
				this.putIcon(c, value);
				await this.hold();
			}
			catch (e) {
				saving = false;
				form.inert = false;
				cancel.disabled = false;
				reset.disabled = !current;
				save.disabled = same(selection, current);
				console.warn(e);
				dom.content(status, [ _('Could not save the icon.') ]);
				return;
			}

			close();
			this.open(c.mac, true);
			this.panel.node?.querySelector('.u-icon-edit')?.focus();
		};

		const cancel = E('button', { type: 'button', class: 'btn', click: close }, [ _('Cancel') ]);
		const reset = E('button', { type: 'button', class: 'btn', disabled: current ? null : '', click: () => write(null) },
			[ _('Reset to automatic') ]);
		const save = E('button', { type: 'button', class: 'btn cbi-button-positive', disabled: '', click: () => write(selection) }, [ _('Save') ]);
		const form = E('div', {}, [ E('div', { 'class': 'u-icon-filters' }, [ search, category ]), grid ]);

		const render = (r) => {
			dom.content(status, r.more ? _('Refine your search to see more devices.') :
				r.devices.length ? '' : _('No matching devices.'));
			dom.content(grid, r.devices.map((d) => {
				const kind = data.classGlyph(d.icon || d.glyph);
				const b = E('button', {
					'type': 'button', 'aria-pressed': String(!!same(d, selection)),
					'click': () => {
						selection = d;
						grid.querySelectorAll('button').forEach((other) => other.setAttribute('aria-pressed', String(b === other)));
						save.disabled = saving || !!same(selection, current);
					}
				}, [
					cui.client({ kind, dev: d.dev_id ? { id: d.dev_id } : null }, 48),
					E('span', {}, [ d.name ]),
					d.vendor ? E('small', {}, [ d.vendor ]) : ''
				]);
				return b;
			}));
		};

		const glyphs = () => {
			const kinds = category.value ? ICON_CATEGORIES.find(([ id ]) => id == category.value)[2] : data.classes;
			const q = search.value.trim().toLowerCase();

			return { devices: kinds.filter((glyph) => CLASS_NAME[glyph].toLowerCase().includes(q))
				.map((glyph) => ({ glyph, name: CLASS_NAME[glyph] })) };
		};

		const query = async () => {
			const version = ++request;
			const r = remote ? await L.resolveDefault(data.searchDevices(search.value, category.value, 24), null) : null;

			if (version !== request || !active() || saving)
				return;

			remote = !!r?.available;
			render(remote ? r : glyphs());
		};

		search.addEventListener('input', () => {
			clearTimeout(timer);
			request++;
			timer = setTimeout(query, 200);
		});
		category.addEventListener('change', () => { clearTimeout(timer); query(); });
		ui.showModal(_('Change Icon'), [ form, status, E('div', { 'class': 'right u-icon-actions' }, [ cancel, reset, save ]) ],
			'u-icon-picker');
		form.inert = true;

		L.resolveDefault(data.searchDevices('', '', 24), null).then(async (r) => {
			remote = !!r?.available && await canLoadDeviceImages(r.devices);

			if (active()) {
				form.inert = false;
				render(remote ? r : glyphs());
				search.focus();
			}
		});
	},

	/* per-client traffic history (cortex.clientid, 1 h / 24 h in RAM), kept per client */
	history(c) {
		this.charts ??= {};

		let node = this.charts[c.mac];

		if (node) {
			node.resume();
			return node;
		}

		node = this.charts[c.mac] = chart.card({
			title: _('Traffic Activity'), key: 'client', poll: 60, height: 160, ranges: [ '1h', '1d' ],
			series: [ { label: _('Download'), cls: 'down', arrow: '↓' }, { label: _('Upload'), cls: 'up', arrow: '↑' } ],
			fmt: (v) => data.fmtRate(v),
			empty: [ _('Needs More Data'), _('Sampled every 30 seconds; only traffic that passes through this router counts.') ],
			load: (range) => L.resolveDefault(callHistory(c.mac, range), null).then((h) => {
				if (!h || h.start == null || !Array.isArray(h.rx))
					return null;

				const n = h.rx.length;
				const span = (i) => (i == n - 1 && h.span > 0 && h.span < h.step) ? h.span : h.step;
				const rate = (a) => a.map((v, i) => v == null ? null : v * 8 / span(i));

				return {
					times: h.rx.map((v, i) => (h.start + i * h.step + span(i)) * 1000),
					values: [ rate(h.rx), rate(h.tx) ]
				};
			})
		});

		return node;
	},

	/*
	 * Insights (CL05), in the 10.6 order: the connection experience with
	 * live rates, Traffic Activity (history with its ranges) and
	 * Connection Logs (system log lines that name this client).
	 */
	insights(c) {
		const w = c.wireless;
		const logs = E('div', {}, [ E('span', { 'class': 'u-muted' }, [ _('Loading…') ]) ]);

		L.resolveDefault(fs.exec_direct('/sbin/logread'), '').then((text) => {
			const mac = c.mac.toLowerCase();
			const lines = String(text || '').split('\n').filter((l) => l.toLowerCase().indexOf(mac) >= 0).slice(-20).reverse();

			dom.content(logs, lines.length ? E('ul', { 'class': 'u-plog' }, lines.map((l) => E('li', {}, [ l.replace(/^\w{3} \w{3} +\d+ /, '') ])))
				: cui.note(_('No logs for this client in the current system log.')));
		});

		return [
			cui.section(w ? _('WiFi Experience') : _('Wired Experience'), [
				...cui.kv([
					[ _('Experience'), c.experience ? E('span', { 'class': expTone(c.experience), 'data-tip': EXP_TIP }, [ c.experience ]) : '-' ],
					[ E('span', {}, [ rate(c.down || 0, 'u-down', '↓'), '  ', rate(c.up || 0, 'u-up', '↑') ]), c.uptime ? data.fmtDuration(c.uptime) : '-' ]
				])
			]),
			cui.section(null, [ this.history(c) ], { cls: 'u-psec-chart' }),
			c.rx_bytes == null ? '' : cui.section(_('Period Totals'), [
				E('div', { 'class': 'u-pair' }, [
					E('div', {}, [ E('span', { 'class': 'u-muted' }, [ _('Download') ]), E('strong', { 'class': 'u-down' }, [ data.fmtBytes(c.rx_bytes) ]) ]),
					E('div', {}, [ E('span', { 'class': 'u-muted' }, [ _('Upload') ]), E('strong', { 'class': 'u-up' }, [ data.fmtBytes(c.tx_bytes) ]) ])
				]),
				...cui.kv([
					[ _('Connections'), c.conns != null ? String(c.conns) : null ],
					[ _('Period'), _('Current accounting period') ]
				])
			]),
			cui.section(_('Connection Logs'), [ logs ], { id: 'client.logs' })
		];
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	/*
	 * Settings (CL05), the 10.6 hierarchy: Name (Alias) / Note,
	 * IP Settings, Quick Actions, then Block and Remove. The name, Fixed IP,
	 * its DNS record, the speed limit and Block are ordinary configuration
	 * changes (cortex / dhcp host / cortex-limit / firewall rule): saved here,
	 * applied under Unsaved Changes.
	 */
	settings(c) {
		const box = E('div', {}, [ cui.section(null, [ E('span', { 'class': 'u-muted' }, [ _('Loading…') ]) ]) ]);

		Promise.all([ hw.offload(), uci.load('dhcp'), uci.load('firewall'), uci.load('cortex-limit'), uci.load('network') ]).then(([ off ]) => { this.hwNat = off?.active == 'hardware'; dom.content(box, this.actions(c)); }, (e) =>
			dom.content(box, cui.section(null, [ E('span', { 'class': 'u-bad' }, [ e.message ]) ])));

		return [ cui.section(null, this.identity(c)), box ];
	},

	/* Name (Alias), vendor, model and note (cortex-clientid) */
	identity(c) {
		if (!this.snap.identify)
			return [ E('label', { 'class': 'u-flabel' }, [ _('Name (Alias)') ]),
				E('p', { 'class': 'u-muted' }, [ _('Device names are not available: the device list service did not answer.') ]) ];

		const cur = this.nameOf(c);
		const msg = this.idMsg || [ '', '' ];
		const status = E('div', { 'class': `u-acts-msg ${msg[1]}` }, [ msg[0] ]);
		/* in use now; a detected value stands behind it */
		const legacy = c.ident?.alias;
		const nameIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'maxlength': 64, 'value': cur.name,
			'placeholder': cur.name || c.ident?.name_source != 'alias' ? c.display : _('Detected name'), 'aria-label': _('Name (Alias)') });
		const noteIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'maxlength': 256, 'value': cur.note, 'aria-label': _('Note') });
		/* typed in when detection finds none; the detected value is the
		   placeholder, and what is typed wins over it */
		const detVendor = legacy?.vendor ? '' : (c.vendor || ''), detModel = legacy?.model ? '' : (c.model || c.dev?.name || '');
		const vendorIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'maxlength': 64, 'value': cur.vendor,
			'placeholder': detVendor || _('Not detected'), 'aria-label': _('Vendor') });
		const modelIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'maxlength': 64, 'value': cur.model,
			'placeholder': detModel || _('Not detected'), 'aria-label': _('Model') });
		this.idMsg = null;

		const save = (v, text) => {
			this.putName(c, v);
			node.inert = true;

			return this.hold().then((next) => {
				this.idMsg = [ `${text}${next}`, 'u-ok' ];
				this.panel.draw();
			}, (e) => { node.inert = false; dom.content(status, [ e.message || String(e) ]); status.className = 'u-acts-msg u-bad'; });
		};
		const typed = () => ({ name: tidy(nameIn.value), note: tidy(noteIn.value), vendor: tidy(vendorIn.value), model: tidy(modelIn.value) });

		const node = E('div', {}, [
			E('label', { 'class': 'u-flabel' }, [ _('Name (Alias)') ]),
			nameIn,
			E('label', { 'class': 'u-flabel' }, [ _('Vendor') ]),
			vendorIn,
			E('label', { 'class': 'u-flabel' }, [ _('Model') ]),
			modelIn,
			E('label', { 'class': 'u-flabel' }, [ _('Note') ]),
			noteIn,
			E('div', { 'class': 'u-acts-row u-mt8' }, [
				E('button', { 'class': 'btn cbi-button-positive', 'click': () => save(typed(), _('Saved.')) }, [ _('Save') ]),
				cur.name ? E('button', { 'class': 'btn', 'click': () => save(Object.assign({}, cur, { name: '', note: tidy(noteIn.value) }), _('Saved: back to the detected name.')) }, [ _('Use detected') ]) : ''
			]),
			this.nameWaits(c) && !msg[0] ? E('p', { 'class': 'u-muted' }, [ zwan.WAITS ]) : '',
			status
		]);

		return [ node ];
	},

	actions(c) {
		const hasMac = (sec, key) => L.toArray(sec[key]).join(' ').toUpperCase().split(/\s+/).indexOf(c.mac) >= 0;
		const host = uci.sections('dhcp', 'host').filter((h) => hasMac(h, 'mac'))[0];
		const rule = uci.sections('firewall', 'rule').filter((r) => hasMac(r, 'src_mac') && /^(REJECT|DROP)$/.test(r.target) && r.enabled != '0')[0];
		const synthetic = c.mac == '00:00:00:00:00:00';
		const ipIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': host?.ip || c.ip || '', 'placeholder': '192.168.1.100', 'aria-label': _('Fixed IP Address') });
		const dnsIn = E('input', { 'type': 'text', 'class': 'cbi-input-text', 'value': host?.name || '', 'placeholder': String(c.hostname || c.name || '').replace(/[^A-Za-z0-9-]/g, '-'), 'aria-label': _('Local DNS Record') });
		const msg = this.actMsg || [ '', '' ];
		const status = E('div', { 'class': `u-acts-msg ${msg[1]}` }, [ msg[0] ]);
		const protectedWhy = c.gateway ? _('This is the upstream gateway.') : synthetic ? _('Not a real device.') : null;

		this.actMsg = null;

		/* Save and redraw the tab with the message. Its buttons wait meanwhile:
		   a second click would add the same entry twice. */
		const stage = (what) => {
			const tab = status.parentNode;

			if (tab) tab.inert = true;

			return this.hold().then((next) => {
				this.actMsg = [ `${what}${next}`, 'u-ok' ];
				this.panel.draw();
			}, (e) => { if (tab) tab.inert = false; dom.content(status, [ e.message ]); status.className = 'u-acts-msg u-bad'; });
		};
		/* " (not applied yet)" after a saved entry the router does not use yet */
		const later = (conf, s) => s && zwan.waits(conf, s['.name']) ? ` (${_('not applied yet')})` : '';

		const bad = (text) => { dom.content(status, [ text ]); status.className = 'u-acts-msg u-bad'; };

		const saveIp = () => {
			const ip = ipIn.value.trim();
			const dns = dnsOn.checked ? dnsIn.value.trim() : '';

			if (!data.IP4.test(ip))
				return bad(_('Enter a valid IPv4 address.'));

			if (dns && !data.HOSTNAME.test(dns))
				return bad(_('Letters, digits and hyphens; up to 63 characters.'));

			const taken = uci.sections('dhcp', 'host').filter((h) => h.ip == ip && h !== host)[0];

			if (taken)
				return bad(_('%s is already reserved for another device.').format(ip));

			const sid = host ? host['.name'] : uci.add('dhcp', 'host');

			if (!host)
				uci.set('dhcp', sid, 'mac', c.mac);

			uci.set('dhcp', sid, 'name', dns || null);
			uci.set('dhcp', sid, 'ip', ip);

			return stage(_('Fixed IP %s saved.').format(ip));
		};

		/* CL05: Local DNS Record is listed from the start, disabled until
		   Fixed IP is on; its name field opens when it is ticked. */
		const dnsOn = E('input', { 'type': 'checkbox', 'checked': host?.name ? '' : null, 'disabled': host ? null : '', 'change': (ev) => {
			dnsIn.hidden = !ev.target.checked;
			if (ev.target.checked)
				dnsIn.focus();
		} });
		const fixed = E('input', { 'type': 'checkbox', 'checked': host ? '' : null, 'disabled': protectedWhy ? '' : null, 'change': (ev) => {
			editor.hidden = save.hidden = !ev.target.checked;
			dnsOn.disabled = !ev.target.checked;
			dnsIn.hidden = !(ev.target.checked && dnsOn.checked);
			if (!ev.target.checked && host) {
				uci.remove('dhcp', host['.name']);
				stage(_('Saved: no fixed IP.'));
			}
		} });
		const editor = E('div', { 'class': 'u-pfix', 'hidden': host ? null : '' }, [ ipIn ]);
		const save = E('div', { 'class': 'u-acts-row u-mt8', 'hidden': host ? null : '' }, [
			E('button', { 'class': 'btn', 'click': saveIp }, [ host ? _('Update') : _('Reserve') ]) ]);

		dnsIn.hidden = !host?.name;

		const block = () => ui.showModal([ _('Block %s?').format(c.display) ], [
			E('p', {}, [ _('Adds a firewall rule that rejects traffic this device sends through the router (MAC %s).').format(c.mac) ]),
			E('p', { 'class': 'u-muted' }, [ _('If this is the device you are using, you will lose access once the change is applied.') ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-negative important', 'click': () => {
					const sid = uci.add('firewall', 'rule');

					uci.set('firewall', sid, 'name', `Block ${String(c.display).slice(0, 40)}`);
					uci.set('firewall', sid, 'src', '*');
					uci.set('firewall', sid, 'src_mac', c.mac);
					uci.set('firewall', sid, 'dest', '*');
					/* without it fw4 takes TCP and UDP only; /etc/init.d/cortex-block
					 * ends the connections that are open */
					uci.set('firewall', sid, 'proto', 'all');
					uci.set('firewall', sid, 'target', 'REJECT');
					ui.hideModal();

					return stage(_('Block saved.'));
				} }, [ _('Block') ])
			])
		]);

		const kick = () => ui.showModal([ _('Disconnect %s?').format(c.display) ], [
			E('p', {}, [ _('The device is disconnected from %s now. It may reconnect straight away.').format(c.wireless.iface.ssid || c.wireless.iface.ifname) ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-negative important', 'click': () => {
					ui.hideModal();

					return data.kick(c.wireless.iface.ifname, c.mac).then(() => {
						dom.content(status, _('Disconnected.'));
						status.className = 'u-acts-msg u-ok';
					}, (e) => bad(e.message));
				} }, [ _('Disconnect') ])
			])
		]);

		/* Remove: forget what the router stores about this client (its
		   reservation and alias); the neighbour entry itself is live data. */
		const alias = !!this.snap.identify && !!this.nameOf(c).name;
		const forget = () => {
			if (host) uci.remove('dhcp', host['.name']);
			if (alias) this.putName(c, Object.assign(this.nameOf(c), { name: '', note: '' }));

			return stage(_('Removal saved.'));
		};

		/* Speed limit: /etc/config/cortex-limit, applied by /etc/init.d/cortex-limit */
		const limit = uci.sections('cortex-limit', 'limit').filter((l) => hasMac(l, 'mac'))[0];
		const mbps = (value, label) => E('input', { 'type': 'number', 'class': 'cbi-input-text', 'min': 1, 'max': 10000, 'step': 1,
			'value': value || '', 'placeholder': _('No limit'), 'aria-label': label, 'disabled': protectedWhy || this.hwNat ? '' : null });
		const downIn = mbps(limit?.down, _('Download limit in Mbps'));
		const upIn = mbps(limit?.up, _('Upload limit in Mbps'));
		/* the VPN client this device uses; it is chosen there */
		const vpn = tun.ofDevice(c.mac);
		const saveLimit = () => {
			const down = downIn.value.trim(), up = upIn.value.trim();
			const ok = (v) => v === '' || (/^[0-9]+$/.test(v) && +v >= 1 && +v <= 10000);

			if (!ok(down) || !ok(up) || downIn.validity.badInput || upIn.validity.badInput)
				return bad(_('Enter a whole number from 1 to 10000, or leave empty for no limit.'));

			if (!down && !up) {
				if (!limit)
					return bad(_('Enter a download or upload limit.'));
				uci.remove('cortex-limit', limit['.name']);
				return stage(_('Saved: no speed limit.'));
			}

			const sid = limit ? limit['.name'] : uci.add('cortex-limit', 'limit');

			uci.set('cortex-limit', sid, 'mac', c.mac);
			uci.set('cortex-limit', sid, 'name', String(c.display).slice(0, 40));
			/* "010" would be read as octal by the script that sets the limit */
			uci.set('cortex-limit', sid, 'down', down ? String(+down) : null);
			uci.set('cortex-limit', sid, 'up', up ? String(+up) : null);

			return stage(_('Speed limit saved.'));
		};

		return [
			cui.section(_('Speed Limit'), [
				E('label', {}, [ E('span', { 'class': 'u-muted' }, [ _('Download (Mbps)') ]), E('div', { 'class': 'u-pfix' }, [ downIn ]) ]),
				E('label', {}, [ E('span', { 'class': 'u-muted' }, [ _('Upload (Mbps)') ]), E('div', { 'class': 'u-pfix' }, [ upIn ]) ]),
				E('div', { 'class': 'u-acts-row u-mt8' }, [
					E('button', { 'class': 'btn', 'click': saveLimit, 'disabled': protectedWhy || this.hwNat ? '' : null }, [ limit ? _('Update') : _('Set Limit') ]),
					later('cortex-limit', limit) ? E('span', { 'class': 'u-muted' }, [ zwan.WAITS ]) : '',
					limit ? E('button', { 'class': 'btn', 'click': () => { uci.remove('cortex-limit', limit['.name']); return stage(_('Saved: no speed limit.')); } }, [ _('Remove Limit') ]) : '' ]),
				E('p', { 'class': 'u-muted' }, this.hwNat ? [
					limit ? _('This limit is saved but not active.') + ' ' : '',
					_('Speed limits do not work with Hardware offloading. Choose Software or Off in'), ' ',
					E('a', { 'href': `${L.url('admin/settings/internet')}#offload` }, [ _('Settings > Internet') ]), '.'
				] : [ _('Applies to traffic through the router, not between devices on the LAN.') ])
			], { id: 'client.limit' }),
			cui.section(_('IP Settings'), [
				E('label', { 'class': 'u-check' }, [ fixed, E('span', {}, [ _('Fixed IP Address') ]) ]),
				editor,
				E('label', { 'class': 'u-check' }, [ dnsOn, E('span', {}, [ _('Local DNS Record') ]) ]),
				dnsIn,
				save,
				host ? E('p', { 'class': 'u-muted' }, [ `${_('Reserved: %s').format(host.ip || '-')}${later('dhcp', host)}` ]) : ''
			], { id: 'client.ip' }),
			vpn ? cui.section(_('VPN'), [ E('p', {}, [ E('a', { 'href': `${L.url('admin/settings/vpn')}#client` }, [ vpn[0] ]), vpn[1] ? '' : ` (${_('Off')})` ]) ], { id: 'client.vpn' }) : '',
			cui.section(_('Quick Actions'), [ E('div', { 'class': 'u-qacts' }, [
				cui.quick('unplug', _('Disconnect'), kick, !(c.wireless && !protectedWhy), c.wireless ? protectedWhy : _('Only WiFi clients can be disconnected.'))
			]) ], { id: 'client.quick' }),
			rule ? cui.section(null, [ E('div', { 'class': 'u-acts-row' }, [ E('span', { 'class': 'u-bad' }, [ `${_('Blocked')}${later('firewall', rule)}` ]),
				E('button', { 'class': 'btn', 'click': () => { uci.remove('firewall', rule['.name']); return stage(_('Unblock saved.')); } }, [ _('Unblock') ]) ]) ]) : '',
			cui.danger([
				rule ? null : [ _('Block'), block, !!protectedWhy, protectedWhy ],
				[ _('Remove'), forget, !(host || alias), _('Nothing stored for this client.') ]
			]),
			status
		];
	}
});
