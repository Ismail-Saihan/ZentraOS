'use strict';
'require view';
'require dom';
'require uci';
'require ui';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.ui as cui';
'require cortex.chanai as chanai';
'require cortex.radio as radio';
'require cortex.vlan as vlan';
'require cortex.vlanui as vui';
'require cortex.wg as wg';
'require cortex.zwan as zwan';
'require cortex.wifiwan as wifiwan';
'require cortex.repeater as repeater';

/*
 * Settings > WiFi: WiFi networks (one row per name, broadcast on one or
 * more radios: one wifi-iface per radio), guest networks (a network, zone
 * and address range of their own), the radios (wifi-device: channel,
 * width, power), the Channel Plan (the radios' chanlist) and the WiFi
 * schedule (uci cortex.wifi_schedule, /etc/init.d/zentra-wifi-schedule).
 * Options this router's hostapd build does not know (WPS, 802.11v, proxy
 * ARP) are never written: one of them keeps a radio from starting. Edits are staged as UCI changes. The radios' DFS and 160 MHz
 * limits come from Channel AI's phy readout (cortex/chanai.js) when it is
 * installed. Licensed to the public under the Apache License 2.0.
 */

const BAND = data.BAND;
const SEC = [
	[ 'sae-mixed', _('WPA2/WPA3 Personal (Recommended)') ],
	[ 'sae', _('WPA3 Personal') ],
	[ 'psk2', _('WPA2 Personal') ],
	[ 'owe', _('Enhanced Open (No Password)') ],
	[ 'none', _('Open (No Password)') ]
];
const SEC_NAME = set.SEC_NAME;

/* hostapd's PMF default for each protocol (netifd) */
const PMF = { psk2: '0', 'sae-mixed': '1', sae: '2', owe: '2' };
/* netifd's default dtim_period: not written when the field keeps it */
const DTIM_DEF = '2';

/* the network choice that makes a new guest network */
const GUEST = '+guest';

/* the options behind the one Beamforming switch */
const BEAM = [ 'he_su_beamformer', 'he_su_beamformee', 'he_mu_beamformer', 'su_beamformer', 'su_beamformee', 'mu_beamformer', 'mu_beamformee' ];

const enc = set.enc;
const on = (v) => v == '1' || v === true;
const personal = set.personal;
const widthOf = radio.widthOf;

/* a list of channels -> "1, 6 and 11" with fmt _('%s and %s'), or
   "1, 6 or 11" with _('%s or %s') */
const joinList = (l, fmt) => l.length > 1 ? fmt.format(l.slice(0, -1).join(', '), l[l.length - 1]) : String(l[0] ?? '');

/* The radio's channel plan as wifi-scripts reads it: "channels" and
   "channel_list" are aliases that win over "chanlist" (validate.uc). Items
   are "36", "36 40" or "36-48". -> sorted channel numbers, [] = all.
   The same rule as cortex-chanai's plan_from_uci() and parse_chanlist()
   (chanai.uc), whose host tests run both on the same plans: this copy
   reads the staged (unsaved) wireless config, and works without Channel
   AI installed. */
function planOf(sec) {
	const v = sec?.channels ?? sec?.channel_list ?? sec?.chanlist;
	const out = {};

	L.toArray(v).forEach((item) => String(item).trim().split(/[ ,]+/).forEach((tok) => {
		const m = /^(\d+)-(\d+)$/.exec(tok);

		if (m) {
			for (let c = +m[1]; c <= +m[2] && c - +m[1] < 250; c++) out[c] = true;
		}
		else if (/^\d+$/.test(tok))
			out[+tok] = true;
	}));

	return Object.keys(out).map(Number).sort((a, b) => a - b);
}

/* The blocks a width uses on this frequency list: 20 MHz (and every
   2.4 GHz channel) alone; wider, the 5 GHz bonding blocks (n = width / 20
   channels, 4 apart) from their first channels: Channel AI's (status
   blocks_5g, chanai.uc BLOCKS_5G), else data.CH5_BLOCKS. A block shows
   when the list has every channel of it; the band edge rules out 149-177
   at 160 MHz under IN (ok160, the Channel Plan's edge check). */
function blocksOf(fl, band, w, blocks) {
	if (band == '2g' || w == 20)
		return fl.map((c) => [ c ]);

	const n = w / 20;
	const at = (ch) => fl.find((c) => c.channel == ch);

	return ((blocks || data.CH5_BLOCKS)[w] || []).map((s) => Array.from({ length: n }, (x, i) => at(s + 4 * i)))
		.filter((b) => b.every(Boolean));
}

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'wireless', 'network', 'firewall', 'dhcp', 'cortex' ]), set.radios(), data.load(),
			chanai.status(), chanai.available(), set.countries(), zwan.loadWaiting() ]).then((r) =>
			Promise.all(uci.sections('wireless', 'wifi-device').map((d) => set.freqs(d['.name']))).then((f) => r.concat([ f ])));
	},

	render([ , , radios, snap, aiStatus, aiPage, countries, , freqs ]) {
		this.countries = countries || [];
		this.rinfo = radios || {};
		this.ai = aiStatus;
		this.aiPage = aiPage;
		this.cpEdit = {};
		this.freq = {};
		uci.sections('wireless', 'wifi-device').forEach((d, i) => this.freq[d['.name']] = (freqs || [])[i] || []);
		this.snap = snap;
		this.root = E('div', { 'class': 'u-set' });

		const hash = location.hash;
		const m = /^#radio=(\w+)/.exec(hash);

		/* the editors open in the drawer over the list (deep links too) */
		this.list();
		if (m) this.editRadio(m[1]); else if (hash == '#new') this.edit(null);

		if (hash == '#plan')
			requestAnimationFrame(() => document.getElementById('u-plan')?.scrollIntoView());

		return this.root;
	},

	devices() {
		return radio.devices(this.rinfo);
	},

	/* Channel AI's view of a radio (null when it is not installed) */
	aiRadio(name) {
		return chanai.radio(this.ai, name);
	},

	/* DFS / 160 MHz limits of a 5 GHz radio, from the phy (cortex/chanai.js) */
	caps(d) {
		return chanai.caps(this.aiRadio(d['.name']), this.rinfo[d['.name']]?.iwinfo, d.band, !!this.ai);
	},

	/*
	 * The widths offered for a radio, as iwinfo reports them. 160 MHz only
	 * when the phy check says it can work (caps().w160.may: a 160 MHz
	 * block the regdb allows and radar detection for it, since every such
	 * block in 5 GHz includes DFS channels). A wider configured value is
	 * kept, so saving the form never changes it silently.
	 * -> [ '20', '40', '80' ] (strings, as in htmode)
	 */
	widths(d) {
		return radio.widths(this.htmodes(d), d.htmode, !!this.caps(d)?.w160.may);
	},

	/* iwinfo's htmodes of a radio (HT20 when it lists none) */
	htmodes(d) {
		return this.rinfo[d['.name']]?.iwinfo?.htmodes || [ 'HT20' ];
	},

	fam(d) {
		return radio.famOf(this.htmodes(d));
	},

	/* a radio that carries the WiFi Internet connection (cortex/wifiwan.js)
	   or the repeater (cortex/repeater.js) uses the channel of the network it joined */
	uplinkNote(name) {
		return repeater.radios().indexOf(name) >= 0 ?
			_('This radio carries the WiFi repeater, so it uses the channel of the network it extends. The channel set here and the Channel Plan apply only while it is not connected, and its own WiFi is off until it connects.') :
			wifiwan.uplinkRadios().indexOf(name) >= 0 ?
			_('This radio carries the WiFi Internet connection, so it uses the channel of the network it joined. The channel set here and the Channel Plan apply only while it is not connected, and its own WiFi is off until it connects.') : null;
	},

	/* wifi-iface sections grouped by name (access points) */
	groups() {
		const by = {};

		uci.sections('wireless', 'wifi-iface').forEach((s) => {
			/* Zentra Lifeline's own, while it uses a saved network */
			if (s['.name'] == 'zll_sta') return;

			const k = (s.mode || 'ap') == 'ap' ? `ap\0${s.ssid}` : `x\0${s['.name']}`;

			(by[k] ??= { ssid: s.ssid || '?', mode: s.mode || 'ap', ifaces: [] }).ifaces.push(s);
		});

		return Object.values(by);
	},

	clients(g) {
		const secs = g.ifaces.map((s) => s['.name']);

		return (this.snap?.wifaces || []).filter((w) => secs.indexOf(w.section) >= 0).reduce((n, w) => n + w.clients.length, 0);
	},

	list() {
		const devs = this.devices();
		const dev = (s) => devs.find((d) => d['.name'] == s.device);
		const band = (s) => BAND[dev(s)?.band] || s.device;
		const groups = this.groups();

		history.replaceState(null, '', location.pathname);
		dom.content(this.root, [
			this.aiPage ? chanai.tabs('wifi') : '',
			set.box(null, null, set.table([
				[ _('Name'), (g) => E('span', {}, [ E('strong', {}, [ g.ssid ]), g.ifaces.every((s) => zwan.isNew('wireless', s['.name'])) ? E('span', { 'class': 'u-muted' }, [ ` · ${zwan.WAITS}` ]) : '' ]), 'u-wfc-n' ],
				[ _('Network'), (g) => L.toArray(g.ifaces[0].network).map((n) => this.netName(n)).join(', '), 'u-wfc-net' ],
				[ _('Broadcasting APs'), (g) => this.snap?.wifaces && g.mode == 'ap' ?
					(this.snap.wifaces.some((w) => w.up && g.ifaces.some((s) => s['.name'] == w.section)) ? 1 : 0) : null, 'u-wfc-ap' ],
				/* a band whose radio is off is greyed out (Channel Plan and the
				   width rows below say "Off" too), so no separate notice */
				[ _('Radio Band'), (g) => E('span', { 'class': 'u-chips-ro' }, g.ifaces.map((s) => {
					const c = set.chip(band(s), on(s.disabled) || on(dev(s)?.disabled) ? 'off' : '');
					if (on(dev(s)?.disabled)) c.title = _('Radio Off');
					return c;
				})), 'u-wfc-b' ],
				[ _('Clients'), (g) => String(this.clients(g)), 'u-wfc-c' ],
				/* a station joins another network: the WiFi Internet connection */
				[ _('Security'), (g) => g.mode == 'ap' ? (SEC_NAME[enc(g.ifaces[0])] || enc(g.ifaces[0])) :
					g.mode == 'sta' ? (g.ifaces.some((x) => x['.name'] == repeater.find()?.sid) ? _('WiFi Repeater') : _('Internet connection')) : `${_('Mode')}: ${g.mode}`, 'u-wfc-s' ]
			], groups, (g) => g.mode == 'ap' ? this.edit(g) : g.mode == 'sta' ? location.href = `${L.url('admin/settings/internet')}#wifi` : this.other(g),
			devs.length ? _('No WiFi networks yet.') : _('This router has no WiFi radios.')), devs.length ? [ [ _('Create New'), () => this.edit(null) ], [ _('Create Guest Network'), () => this.edit(null, 'guest') ],
				devs.some((d) => d.band == '2g') && [ _('Create IoT Network'), () => this.edit(null, 'iot') ] ] : []),
			devs.length ? this.radioBox(devs) : '',
			devs.length ? this.plan(devs) : '',
			devs.length ? this.schedule() : ''
		]);
	},

	/*
	 * WF02: the 10.6 Channel Plan. One grid per radio from iwinfo's
	 * frequency list: a row per channel width with the channel blocks that
	 * width uses. Clicking a channel number leaves it out of the radio's
	 * plan: wireless.<radio>.chanlist, which hostapd uses for Auto channel
	 * (ACS at start-up) and Channel AI for its moves. A block is "Left out"
	 * when any of its channels is; "Not available" when the regulatory flags
	 * rule it out (no_ir, no_ht40±, no_80mhz, no_160mhz), when it touches a
	 * DFS channel and the radio has no usable radar detection, or when it
	 * would run past the band edge; "In Use" only while the radio is on.
	 */
	plan(devs) {
		const pending = Object.keys(this.cpEdit).length > 0;
		/* every band's notes go in one list under the legend, so the
		   grids stay compact and line up like the reference */
		const allNotes = [];
		const grids = devs.map((d) => {
			const name = d['.name'];
			const fl = (this.freq[name] || []).filter((c) => c.channel);
			const head = (extra) => E('div', { 'class': 'u-cp-h' }, [
				E('button', { 'type': 'button', 'class': 'u-link', 'data-tip': _('Edit this radio'), 'click': () => this.editRadio(name) }, [ BAND[d.band] || d.band ]),
				...extra ]);

			if (!fl.length)
				return E('div', { 'class': 'u-cp-band' }, [ head([]), E('div', { 'class': 'u-muted' }, [ _('The driver did not report a channel list.') ]) ]);

			const ai = this.aiRadio(name);
			const caps = this.caps(d);
			const dfsOk = chanai.dfsOk(ai);
			const edge = chanai.edge(ai, d.country);
			const curW = +(widthOf(d.htmode) || 20);
			/* the same widths the radio editor offers, 2.4 GHz up to 40 MHz */
			const widths = this.widths(d).map(Number).filter((w) => d.band != '2g' || w <= 40);
			const curC = d.channel && d.channel != 'auto' ? +d.channel : null;
			const live = !on(d.disabled);
			const off = this.excluded(d, fl);
			const flag = (c, f) => (c.flags || []).indexOf(f) >= 0;
			const dfs = (c) => d.band == '5g' && chanai.isDfs(ai, c.channel, c.mhz);
			const why = (cs, w) => {
				for (const c of cs) {
					if (c.restricted || flag(c, 'no_ir')) return _('Transmitting is not allowed here');
					if (w >= 40 && flag(c, 'no_ht40+') && flag(c, 'no_ht40-')) return _('Not allowed at this width');
					if ((w >= 80 && flag(c, 'no_80mhz')) || (w >= 160 && flag(c, 'no_160mhz'))) return _('Not allowed at this width');
					if (!dfsOk && dfs(c)) return caps?.dfs.known ? _('DFS: this radio has no usable radar detection') : _('DFS: radar detection could not be checked');
				}

				if (edge && cs[cs.length - 1].mhz + 10 > edge) return _('Runs past the band edge');

				return null;
			};
			const col = (ch) => fl.findIndex((c) => c.channel == ch);
			const cell = (cs, w) => {
				const bad = why(cs, w);
				const out = cs.some((c) => off.has(c.channel));
				const used = live && curW == w && cs.some((c) => c.channel == curC);
				/* usable blocks that touch a DFS channel get their own state */
				const st = used ? 'use' : bad ? 'na' : out ? 'off' : cs.some(dfs) ? 'dfs' : 'on';
				const label = cs.length > 1 ? `${cs[0].channel}-${cs[cs.length - 1].channel}` : String(cs[0].channel);
				return E('span', { 'class': `u-cp-c u-cp-${st}`, 'style': `grid-column:${col(cs[0].channel) + 2} / span ${cs.length}`,
					'title': `${label} · ${w} MHz · ${used ? _('In Use') : bad ? `${_('Not available')}: ${bad}` : out ? _('Left out') : st == 'dfs' ? `${_('Enabled')} · ${_('DFS')}` : _('Enabled')}` });
			};
			const blocks = chanai.blocks(this.ai);
			const rows = widths.map((w) => [ E('span', { 'class': 'u-cp-w' }, [ `${w} MHz` ]), ...blocksOf(fl, d.band, w, blocks).map((b) => cell(b, w)) ]);
			const lo = Math.min(...fl.map((c) => c.mhz)), hi = Math.max(...fl.map((c) => c.mhz));
			const toggle = (c) => {
				const next = new Set(off);

				if (next.has(c.channel))
					next.delete(c.channel);
				else if (next.size + 1 >= fl.length)
					return ui.addNotification(null, E('p', {}, [ _('Leave at least one channel on.') ]), 'warning');
				else
					next.add(c.channel);

				this.cpEdit[name] = next;
				this.cpMsg = null;
				this.list();
			};
			const notes = [
				curC != null && off.has(curC) ? _('Channel %d is set in the radio editor and is left out. Pick another channel, or Auto, in the radio editor.').format(curC) : null,
				d.band == '2g' ? this.note2g(fl, off) : null,
				off.size && !blocksOf(fl, d.band, curW, blocks).some((b) => !why(b, curW) && !b.some((c) => off.has(c.channel))) ?
					_('At %d MHz no whole channel block is left on, so Auto channel and Channel AI have nothing to choose from.').format(curW) : null,
				caps?.dfs.text, caps?.w160.text,
				this.uplinkNote(name)
			].filter(Boolean);

			notes.forEach((t) => allNotes.push(`${BAND[d.band] || d.band}: ${t}`));

			return E('div', { 'class': 'u-cp-band' }, [
				head([ E('span', { 'class': 'u-muted' }, [ `${lo}-${hi} MHz` ]), live ? '' : set.chip(_('Radio Off'), 'off'),
					this.cpEdit[name] ? set.chip(_('Not saved')) : '' ]),
				E('div', { 'class': 'u-cp-grid', 'style': `grid-template-columns:56px repeat(${fl.length}, minmax(14px, 1fr))` }, [
					E('span', { 'class': 'u-cp-w' }, [ _('Channels') ]),
					...fl.map((c) => E('button', { 'type': 'button', 'class': `u-cp-n u-cp-tog${off.has(c.channel) ? ' off' : ''}`,
						'aria-pressed': String(!off.has(c.channel)),
						'aria-label': off.has(c.channel) ? _('Channel %d, left out. Turn on').format(c.channel) : _('Channel %d, on. Leave out').format(c.channel),
						'title': `${c.channel} (${c.mhz} MHz)${dfs(c) ? ` · ${_('DFS')}` : ''}`, 'click': () => toggle(c) }, [ String(c.channel) ])),
					...[].concat(...rows)
				])
			]);
		});
		const anyOff = devs.some((d) => this.excluded(d, (this.freq[d['.name']] || []).filter((c) => c.channel)).size > 0);
		const msg = this.cpMsg ? E('span', { 'class': `u-cp-msg ${this.cpMsg[1]}`, 'role': 'status' }, [ this.cpMsg[0] ]) : '';

		const box = set.box(_('Channel Plan'), null, [
			E('div', { 'class': 'u-muted u-cp-sub' }, [ _('Click a channel number to leave it out of automatic selection.') ]),
			E('div', { 'class': 'u-cp' }, grids),
			E('div', { 'class': 'u-cp-legend' }, [ [ 'use', _('In Use') ], [ 'on', _('Enabled') ], [ 'dfs', _('DFS') ], [ 'na', _('Not available') ], [ 'off', _('Left out') ] ]
				.map(([ k, t ]) => E('span', {}, [ E('i', { 'class': `u-cp-${k}` }), t ]))),
			allNotes.length ? E('ul', { 'class': 'u-cp-notes' }, allNotes.map((t) => E('li', {}, [ t ]))) : '',
			E('div', { 'class': 'u-slinks' }, [
				pending ? E('button', { 'type': 'button', 'class': 'u-link', 'click': () => this.savePlan() }, [ _('Save Channel Plan') ]) : '',
				pending ? E('button', { 'type': 'button', 'class': 'u-link', 'click': () => { this.cpEdit = {}; this.cpMsg = null; this.list(); } }, [ _('Discard') ]) : '',
				E('button', { 'type': 'button', 'class': 'u-link', 'disabled': anyOff ? null : '', 'data-tip': anyOff ? null : _('Nothing is left out.'),
					'click': () => {
						devs.filter((d) => this.excluded(d, (this.freq[d['.name']] || []).filter((c) => c.channel)).size)
							.forEach((d) => { this.cpEdit[d['.name']] = new Set(); });
						this.cpMsg = null;
						this.list();
					} }, [ _('Restore to Defaults') ]),
				msg
			].filter(Boolean))
		]);

		box.id = 'u-plan';

		return box;
	},

	/*
	 * What Channel AI does on 2.4 GHz with this plan, the same rule as the
	 * daemon (chanai.uc band_default_2g), on the unsaved plan: only the
	 * non-overlapping channels (status default_2g: 1, 6 and 11) left on,
	 * unless overlapping channels are allowed, or none of them is left on
	 * (then the channels left on are the choice).
	 */
	note2g(fl, off) {
		const def = chanai.default2g(this.ai);
		const std = def.filter((c) => fl.some((x) => x.channel == c));
		const kept = std.filter((c) => !off.has(c));

		if (this.ai?.overlap_2g)
			return _('Overlapping channels are allowed under Channel AI, so it may use every channel left on.');
		if (!kept.length && std.length)
			return _('None of %s is left on, so Channel AI uses the channels you left on, overlapping ones included.').format(joinList(def, _('%s and %s')));

		return off.size ? _('Channel AI uses only %s here: the channels among %s that are left on. Leaving channels out never lets it use overlapping ones.').format(kept.join(', '), joinList(def, _('%s and %s'))) :
			_('Channel AI keeps this radio on %s, which do not overlap.').format(joinList(def, _('%s or %s')));
	},

	/* channels left out of a radio's plan: the unsaved edit, else UCI */
	excluded(d, fl) {
		if (this.cpEdit[d['.name']])
			return this.cpEdit[d['.name']];

		const plan = planOf(d);

		return new Set(plan.length ? fl.map((c) => c.channel).filter((c) => plan.indexOf(c) < 0) : []);
	},

	/*
	 * Stage the edited plans: the channels left on as "chanlist" (one item
	 * per channel), with the "channels" / "channel_list" aliases removed so
	 * only one option is left; nothing left out = no option at all. Like
	 * every setting it comes into use from Unsaved Changes, which restarts
	 * WiFi on that radio.
	 */
	savePlan() {
		const devs = this.devices();

		Object.keys(this.cpEdit).forEach((name) => {
			const d = devs.filter((x) => x['.name'] == name)[0];
			const fl = (this.freq[name] || []).filter((c) => c.channel);

			if (!d || !fl.length) return;

			const off = this.cpEdit[name];
			const keep = off.size ? fl.map((c) => c.channel).filter((c) => !off.has(c)) : [];

			[ 'channels', 'channel_list' ].forEach((o) => { if (d[o] != null) uci.unset('wireless', name, o); });
			set.put('wireless', name, 'chanlist', keep.length ? keep.map(String) : null);
		});

		return uci.save().then(() => {
			this.cpEdit = {};
			this.cpMsg = null;
			this.list();

			return set.staged();
		}).catch((e) => {
			this.cpMsg = [ e?.message || String(e), 'u-bad' ];
			this.list();
		});
	},

	/* the radios: what each one uses now and is set to; a row opens its editor */
	radioBox(devs) {
		const now = (d) => this.rinfo[d['.name']]?.iwinfo || {};
		const up = (d) => !on(d.disabled) && this.rinfo[d['.name']]?.up;
		const beside = (cur, cfg) => cur ? `${cur} (${cfg})` : cfg;

		return set.box(_('Radios'), 'radio-tower', set.table([
			[ _('Radio Band'), (d) => BAND[d.band] || d['.name'] ],
			[ _('Status'), (d) => set.status(up(d), zwan.waits('wireless', d['.name'], [ 'disabled' ]) ? zwan.WAITS : on(d.disabled) ? _('Off') : up(d) ? _('On') : _('Starting or stopped')) ],
			[ _('Channel'), (d) => !d.channel || d.channel == 'auto' ? beside(up(d) && now(d).channel, _('Auto')) : d.channel ],
			[ _('Channel Width'), (d) => `${widthOf(d.htmode) || 20} MHz` ],
			[ _('Transmit Power'), (d) => d.txpower ? `${d.txpower} dBm` : beside(up(d) && now(d).txpower && `${now(d).txpower} dBm`, _('Auto')), 'hide-sm' ]
		], devs, (d) => this.editRadio(d['.name'])));
	},

	/* WiFi off at set times (uci cortex.wifi_schedule); the wired ports stay on */
	schedule() {
		const s = uci.get('cortex', 'wifi_schedule') || {};
		const f = new set.Form();

		set.timesForm(f, 'enabled', { on: s.enabled == '1', days: s.days, offAt: s.off, onAt: s.on }, { text: _('Turn the WiFi off at set times'),
			help: _('Every WiFi network on every band goes off, also the one this device may be using. The wired ports stay on.') });

		return set.box(_('WiFi Schedule'), 'clock', set.editor({ flat: true, form: f, back: () => this.list(), saved: () => this.list(), save: (v) => {
			if (!uci.get('cortex', 'wifi_schedule'))
				uci.add('cortex', 'wifi_schedule', 'wifi_schedule');

			const put = (k, x) => set.put('cortex', 'wifi_schedule', k, x);

			put('enabled', v.enabled ? '1' : '0');
			put('days', v.enabled_days);
			put('off', v.enabled_off);
			put('on', v.enabled_on);
		} }), null, 'wifi-schedule');
	},

	/* a WiFi section of another kind (mesh, monitor), made by an import */
	other(g) {
		cui.drawer(g.ssid, (close) => E('div', {}, [
			set.info(_('This WiFi connection has a mode this page does not manage (%s). You can remove it.').format(g.mode)),
			set.editor({ flat: true, form: new set.Form(), back: () => { close(); this.list(); }, save: () => {},
				remove: () => g.ifaces.forEach((x) => uci.remove('wireless', x['.name'])), removeLabel: _('Remove WiFi') })
		]));
	},

	/*
	 * Stage a guest network: an interface with address cidr, a bridge of its
	 * own for both bands, DHCP, and a firewall zone that reaches the
	 * Internet only. -> its name
	 */
	addGuest(cidr) {
		const [ ip, bits ] = cidr.split('/');
		const name = uci.get('network', 'guest') ? set.nextIfName('guest', null, 2) : 'guest';
		const o = set.DHCP_DEFAULTS;
		const small = +bits > 24;
		const net = data.netOf(ip, +bits), size = 2 ** (32 - +bits);

		uci.add('network', 'interface', name);
		vlan.isolate(vui.io, name, vlan.zoneName(vui.io, name, null), { internet: true });
		vlan.addOwnBridge(vui.io, name);
		set.put('network', name, 'proto', 'static');
		set.put('network', name, 'ipaddr', ip);
		set.put('network', name, 'netmask', set.bits2mask(+bits));

		const d = uci.get('dhcp', name) ? uci.add('dhcp', 'dhcp') : uci.add('dhcp', 'dhcp', name);
		const host = set.ip2n(ip) - net;
		const opts = { interface: name, dhcpv4: 'server', start: String(small ? host + 1 : o.start), limit: String(small ? Math.max(1, size - host - 2) : o.limit),
			leasetime: o.leasetime, ra: 'disabled', dhcpv6: 'disabled' };

		Object.keys(opts).forEach((k) => set.put('dhcp', d, k, opts[k]));

		return name;
	},

	/* "GUEST (VLAN 20)": an SSID on a VLAN network joins the LAN bridge as an
	   untagged member of that VLAN (netifd, through br-lan.N) */
	netName(n) {
		this.vm ??= vlan.model(vui.io);

		const v = this.vm?.vidOfNet(n);

		return v != null && this.vm.nets.length > 1 ? `${vui.label(n)} (VLAN ${v})` : vui.label(n);
	},

	/* preset 'iot': a new WiFi set up for IoT devices; 'guest': one with a new guest network */
	edit(g, preset) {
		const devs = this.devices();
		if (!devs.length && !g)
			return this.list();

		const source = g?.ifaces[0];
		const currentSecurity = g ? enc(source) : SEC[0][0];
		const securityChoices = SEC.some(([ value ]) => value == currentSecurity)
			? SEC
			: [ [ currentSecurity, _('Current Setting: %s').format(SEC_NAME[currentSecurity] || currentSecurity) ], ...SEC ];

		const nets = set.lans().map((s) => [ s['.name'], this.netName(s['.name']) ]);
		const defaultNetwork = nets.find(([ name ]) => name == 'lan')?.[0] ?? (nets.length == 1 ? nets[0][0] : '');
		const network = g ? L.toArray(source.network)[0] || '' : defaultNetwork;
		const choices = [ [ '', g && !network ? _('Unassigned') : _('Select a Network') ], ...nets ];
		if (network && !nets.some(([ name ]) => name == network))
			choices.push([ network, this.netName(network) ]);
		choices.push([ GUEST, _('New Guest Network') ]);

		const enabledRadios = devs.filter((d) => !on(d.disabled));
		const selected = g ? g.ifaces.map((s) => s.device) : (enabledRadios.length ? enabledRadios : devs).map((d) => d['.name']);
		const addsRadio = (radios) => radios.some((radio) => !selected.includes(radio));
		let lastSecurity = currentSecurity;
		const f = new set.Form((form) => {
			const { encryption } = form.values();
			if (encryption != lastSecurity && Object.hasOwn(PMF, encryption))
				pmf.ctl.querySelector('input[value="' + PMF[encryption] + '"]').checked = true;
			lastSecurity = encryption;
		});

		f.input('ssid', _('WiFi Name'), g?.ssid || (preset == 'iot' ? 'IoT' : ''), {
			validate: (v) => {
				const bad = set.vSSID(v);
				if (bad)
					return bad;
				if (v != g?.ssid && this.groups().some((other) => other.mode == 'ap' && other.ssid == v))
					return _('A WiFi network with this name already exists.');
				return null;
			}
		});
		/* B20: the password right after the name, as in the 10.6 form */
		const key = personal(currentSecurity) ? source?.key || '' : '';
		f.input('key', _('Password'), key, {
			password: true, trim: false, show: (v) => personal(v.encryption),
			/* the cloud is given a mask instead of the password */
			help: g && window.zcManage === true ? _('The password is not shown in the cloud. Leave this as it is to keep it, or type a new one.') : null,
			validate: (v, all) => {
				if (g && all.encryption == currentSecurity && v == key && !addsRadio(all.radios))
					return null;
				return set.vPSK(v, all.encryption);
			}
		});
		f.select('network', _('Local Network'), preset == 'guest' ? GUEST : network, choices, {
			helpPopover: true, help: _('Devices that connect to this WiFi join the selected local network.'),
			validate: (v) => v || (g && !network) ? null : _('Choose a local network for connected devices.')
		});
		f.input('gaddr', _('Guest Network Address'), wg.freeSubnet(), { show: (v) => v.network == GUEST,
			help: _('The router\'s address in the guest network. Guests reach the Internet, but not the router\'s settings or your other networks.'),
			validate: (v) => set.vCidr(v) || wg.clash(v) || (this.snap?.wans || []).some((w) => (w['ipv4-address'] || []).some((a) => data.inCidr(a.address, v))) && _('This subnet overlaps the Internet connection.') || null });
		f.multi('radios', _('Radio Band'), selected, devs.map((d) => {
			const label = BAND[d.band] || d.band;
			return [ d['.name'], on(d.disabled) ? _('%s (Radio Off)').format(label) : label ];
		}), {
			helpPopover: true, help: _('The radios that broadcast this WiFi network. Devices that support both bands can switch between them.'),
			validate: (v, all) => {
				if (!v.length)
					return _('Select at least one WiFi band.');
				if (!SEC.some(([ value ]) => value == all.encryption) && addsRadio(v))
					return _('Choose a supported security mode before adding a band.');
				return null;
			}
		});
		f.text('', _('The selected radios are off. Enable one under Radios to start broadcasting.'), {
			show: (v) => v.radios.length > 0 && !enabledRadios.some((d) => v.radios.includes(d['.name']))
		});

		f.select('encryption', _('Security'), currentSecurity, securityChoices);
		f.fold();
		f.check('enabled', _('Broadcasting'), g ? g.ifaces.some((s) => !on(s.disabled)) : true, _('Broadcast this WiFi network'), { adv: true });
		f.check('hidden', _('Hide WiFi Name'), on(source?.hidden), _('Do not broadcast the name'), { adv: true });
		f.check('isolate', _('Client Device Isolation'), g ? on(source?.isolate) : !!preset, _('Devices on this WiFi cannot reach each other'), { adv: true });
		const pmfDefault = Object.hasOwn(PMF, currentSecurity) ? PMF[currentSecurity] : '0';
		const pmf = f.radios('pmf', _('Protected Management Frames'), source?.ieee80211w ?? pmfDefault,
			[ [ '0', _('Disabled') ], [ '1', _('Optional') ], [ '2', _('Required') ] ],
			{ adv: true, show: (v) => Object.hasOwn(PMF, v.encryption),
				validate: (v, all) => PMF[all.encryption] == '2' && v != '2'
					? _('%s requires protected management frames.').format(SEC_NAME[all.encryption]) : null });
		f.input('dtim', _('DTIM Period'), source?.dtim_period || DTIM_DEF, {
			adv: true, helpPopover: true, help: _('Controls how often WiFi tells sleeping devices about waiting broadcast traffic.'),
			validate: (v) => /^\d+$/.test(v) && +v >= 1 && +v <= 255 ? null : _('Enter 1-255.')
		});
		/* options this router's hostapd build supports */
		const secured = (v) => !set.isOpen(v.encryption);
		f.check('ft', _('Fast Roaming (802.11r)'), on(source?.ieee80211r), _('Quicker hand-over between access points'), {
			adv: true, show: secured, helpPopover: true,
			help: _('Devices move between access points of this network without signing in again. Some older devices cannot join a network with it on.') });
		f.check('rrm', _('Neighbour Reports (802.11k)'), on(source?.ieee80211k), _('Tell devices about the other bands and access points'), {
			adv: true, helpPopover: true, help: _('Devices find a better band or access point faster, without scanning every channel.') });
		f.check('m2u', _('Multicast to Unicast'), on(source?.multicast_to_unicast), _('Send multicast to each device directly'), {
			adv: true, helpPopover: true, help: _('Multicast (casting, streams) reaches each device at its own speed instead of the slowest rate.') });
		f.check('uapsd', _('UAPSD'), source?.uapsd != '0', _('Power saving for devices that support it'), {
			adv: true, helpPopover: true, help: _('Unscheduled automatic power save delivery. Turn it off only if a device has trouble with it.') });
		f.input('rekey', _('Group Rekey Interval'), source?.wpa_group_rekey || '', {
			adv: true, show: secured, placeholder: _('Default'), helpPopover: true,
			help: _('Seconds between new group keys. Empty: the default.'),
			validate: (v) => !v || (/^\d+$/.test(v) && +v >= 0 && +v <= 604800) ? null : _('Enter 0-604800 seconds, or leave empty.') });
		f.input('maxsta', _('Device Limit'), source?.maxassoc || '', { adv: true, placeholder: _('No limit'), help: _('The most devices this WiFi accepts on each band.'),
			validate: (v) => !v || (/^\d+$/.test(v) && +v >= 1 && +v <= 255) ? null : _('Enter 1-255.') });
		f.select('macfilter', _('MAC Address Filter'), [ 'allow', 'deny' ].indexOf(source?.macfilter) >= 0 ? source.macfilter : '', [
			[ '', _('Off') ], [ 'allow', _('Allow only the listed devices') ], [ 'deny', _('Block the listed devices') ] ], { adv: true });
		f.input('maclist', _('MAC Addresses'), L.toArray(source?.maclist).join(' '), {
			adv: true, show: (v) => !!v.macfilter, placeholder: 'AA:BB:CC:DD:EE:FF',
			help: _('Separate addresses with spaces.'),
			validate: (v, all) => {
				const l = data.splitList(v);
				if (all.macfilter == 'allow' && !l.length) return _('List at least one device, or nobody can join.');
				return l.every((m) => data.MAC.test(m)) ? null : _('Use addresses like AA:BB:CC:DD:EE:FF.');
			} });

		/* the IoT preset (list: Create IoT Network): 2.4 GHz only, WPA2 with
		   PMF off and devices kept apart, which old IoT devices need */
		if (!g && preset == 'iot') {
			const two = devs.filter((d) => d.band == '2g').map((d) => d['.name']);
			f.rows.forEach((r) => {
				const el = r.ctl?.querySelector?.('select') || (r.ctl?.tagName == 'SELECT' ? r.ctl : null);
				if (r.key == 'encryption' && el) el.value = 'psk2';
				if (r.key == 'radios') r.ctl.querySelectorAll('input').forEach((c, i) => c.checked = two.indexOf(devs[i]['.name']) >= 0);
				if (r.key == 'pmf') r.ctl.querySelectorAll('input').forEach((c) => c.checked = c.value == '0');
			});
		}

		const initial = f.values();
		/* B06/WF03: the editor is the 400 px drawer over the list, as on
		   Networks */
		cui.drawer(g ? g.ssid : preset == 'guest' ? _('Create Guest Network') : _('Create WiFi Network'), (close) => set.editor({
			creating: !g,
			saveLabel: !g ? _('Create') : null,
			form: f,
			back: () => { close(); this.list(); },
			saved: () => { close(); this.list(); },
			save: (v) => this.save(g, v, initial),
			remove: g ? () => g.ifaces.forEach((s) => uci.remove('wireless', s['.name'])) : null,
			removeLabel: _('Remove WiFi'),
			removeText: _('Remove the WiFi network %s from every radio?').format(g?.ssid)
		}));
	},

	save(g, v, initial) {
		const source = g?.ifaces[0];
		const securityChanged = v.encryption != initial.encryption;
		const open = set.isOpen(v.encryption);

		if (v.network == GUEST)
			v = Object.assign({}, v, { network: this.addGuest(v.gaddr) });

		for (const d of this.devices()) {
			const name = d['.name'];
			const ex = g?.ifaces.find((s) => s.device == name);

			if (!v.radios.includes(name)) {
				if (ex)
					uci.remove('wireless', ex['.name']);
				continue;
			}

			const sid = ex ? ex['.name'] : uci.add('wireless', 'wifi-iface');
			const put = (k, val) => set.put('wireless', sid, k, val);
			/* Each band can have different legacy settings. Only change edited fields. */
			const putChanged = (field, option, val) => {
				if (!ex || v[field] != initial[field])
					put(option, val);
			};

			if (!ex) {
				put('device', name);
				put('mode', 'ap');
			}

			putChanged('ssid', 'ssid', v.ssid);
			putChanged('network', 'network', source && v.network == initial.network ? source.network : v.network);
			putChanged('encryption', 'encryption', !securityChanged ? source?.encryption ?? v.encryption : v.encryption);
			if (!ex || securityChanged || v.key != initial.key)
				put('key', open ? null : v.key);
			putChanged('hidden', 'hidden', v.hidden ? '1' : null);
			putChanged('isolate', 'isolate', v.isolate ? '1' : null);
			if (!ex || securityChanged || v.pmf != initial.pmf)
				put('ieee80211w', v.encryption == 'none' || (ex?.ieee80211w == null && v.pmf == PMF[v.encryption]) ? null : v.pmf);
			putChanged('dtim', 'dtim_period', v.dtim == DTIM_DEF ? null : v.dtim);
			putChanged('enabled', 'disabled', v.enabled ? null : '1');
			/* 802.11r with keys made on this router (no key exchange setup) */
			if (!ex || v.ft != initial.ft || securityChanged) {
				const ft = v.ft && !open;
				put('ieee80211r', ft ? '1' : null);
				put('ft_psk_generate_local', ft && personal(v.encryption) ? '1' : null);
			}
			putChanged('rrm', 'ieee80211k', v.rrm ? '1' : null);
			/* unknown to this hostapd build: a leftover keeps the radio down */
			[ 'bss_transition', 'proxy_arp', 'wps_pushbutton', 'wnm_sleep_mode' ].forEach((k) => put(k, null));
			putChanged('m2u', 'multicast_to_unicast', v.m2u ? '1' : null);
			putChanged('maxsta', 'maxassoc', v.maxsta || null);
			putChanged('uapsd', 'uapsd', v.uapsd ? null : '0');
			putChanged('rekey', 'wpa_group_rekey', open ? null : v.rekey || null);
			if (!ex || v.macfilter != initial.macfilter || v.maclist != initial.maclist) {
				put('macfilter', v.macfilter || null);
				put('maclist', v.macfilter ? data.splitList(v.maclist).map((m) => m.toUpperCase()) : null);
			}
		}

		/* a WiFi-only network made by an older version has no bridge for the second band */
		if (uci.get('network', v.network, 'proto') == 'static')
			vlan.addOwnBridge(vui.io, v.network);
	},

	editRadio(name) {
		const d = this.devices().filter((x) => x['.name'] == name)[0];

		if (!d)
			return this.list();

		const info = this.rinfo[name]?.iwinfo || {};
		/* widths: see widths() for why 160 MHz is offered only when the phy check passes */
		const fam = this.fam(d);
		const curW = widthOf(d.htmode);
		const widths = this.widths(d);
		const ai = this.aiRadio(name);
		const caps = this.caps(d);
		const dfsOk = chanai.dfsOk(ai);
		const edge = chanai.edge(ai, d.country);
		const plan = planOf(d);

		return Promise.all([ set.freqs(name), set.powers(name) ]).then(([ freqs, powers ]) => {
			const f = new set.Form();
			const fl = freqs.filter((c) => c.channel);
			const isDfs = (ch) => d.band == '5g' && fl.some((c) => c.channel == ch && chanai.isDfs(ai, c.channel, c.mhz));
			/* DFS channels: unavailable unless Channel AI's phy readout says
			   the radio has usable radar detection; an unknown state counts
			   as unavailable (the readout works while the radio is off) */
			const dfsTag = (c) => !isDfs(c.channel) || dfsOk ? '' : caps?.dfs.known ? ` · ${_('DFS, not available')}` : ` · ${_('DFS, radar detection not checked')}`;
			const chans = [ [ 'auto', plan.length ? _('Auto (from your channel plan)') : _('Auto') ] ]
				.concat(fl.filter((c) => !c.restricted).map((c) => [ String(c.channel), `${c.channel} (${c.mhz} MHz)${dfsTag(c)}` ]));
			/* 160 MHz blocks this radio may use: never past the band edge (no
			   centre 163 under IN), never DFS without radar detection */
			const ok160 = blocksOf(fl, '5g', 160, chanai.blocks(this.ai)).filter((b) => b.every((c) => !c.restricted && (c.flags || []).indexOf('no_160mhz') < 0 && (dfsOk || !isDfs(c.channel))) &&
				!(edge && b[b.length - 1].mhz + 10 > edge));

			if (d.channel && d.channel != 'auto' && !chans.some((c) => c[0] == String(d.channel)))
				chans.push([ String(d.channel), String(d.channel) ]);

			f.text(_('Radio'), `${BAND[d.band] || d.band} · ${info.hardware?.name || name} (${info.hwmodes_text || ''})`);
			if (this.uplinkNote(name))
				f.text('', set.info(this.uplinkNote(name)));
			f.check('enabled', _('Enabled'), !on(d.disabled), _('Radio on'),
				{ help: _('Turning a radio on starts broadcasting every enabled WiFi network on it.') });
			const chSel = f.select('channel', _('Channel'), d.channel || 'auto', chans, {
				help: plan.length ? _('Auto picks from the channels left on in the Channel Plan.') : null,
				validate: (v, all) => all.enabled && v != String(d.channel || 'auto') && isDfs(v) && !dfsOk ?
					(caps?.dfs.known ? _('Channel %s is a DFS channel, and this radio has no usable radar detection.').format(v) :
						_('Channel %s is a DFS channel, and this radio\'s radar detection could not be checked.').format(v)) : null
			});

			/* the configured channel stays selectable, so the form loads as saved */
			if (d.band == '5g' && !dfsOk)
				Array.from(chSel.ctl.options).forEach((o) => { if (isDfs(o.value) && o.value != String(d.channel)) o.disabled = true; });

			/* IoT on 2.4 GHz: WiFi 4 only (802.11n, 20 MHz: htmode HT20), which
			   many smart plugs and bulbs need to join reliably */
			if (d.band == '2g') f.check('wifi4', _('IoT Mode'), d.htmode == 'HT20', _('Force WiFi 4 (802.11n, 20 MHz)'), {
				help: _('For smart plugs, bulbs and other IoT devices that fail to join a WiFi 6/7 network. Every network on this radio uses it. For a fixed channel, pick %s above.').format(joinList(chanai.default2g(this.ai), _('%s or %s'))) });
			f.chips('width', _('Channel Width (MHz)'), curW || widths[0], widths.map((w) => [ w, w ]), {
				show: (v) => !v.wifi4,
				cls: 'u-wf-wch', helpPopover: true, help: _('Available widths depend on the radio, its driver and the radio rules. 160 MHz is offered only when this radio can use it.'),
				validate: (v, all) => {
					if (v != '160' || !all.enabled) return null;
					if (!caps?.w160.may) return caps?.w160.text || _('160 MHz is not available on this radio.');
					/* no block: usually the country (world rules allow no radar
					   channels, and every 160 MHz block needs some) */
					if (!ok160.length) return (all.country || d.country) ?
						_('No 160 MHz block is usable with these radio rules. Allow DFS channels, or pick 80 MHz.') :
						_('No 160 MHz block is usable without a country: set the Country/Region first (160 MHz needs radar (DFS) channels).');
					if (all.channel == 'auto') return null;
					return ok160.some((b) => b.some((c) => String(c.channel) == all.channel)) ? null :
						_('At 160 MHz pick a channel in %s.').format(ok160.map((b) => `${b[0].channel}-${b[b.length - 1].channel}`).join(', '));
				}
			});
			if (curW == '160' && !caps?.w160.may)
				f.text('', _('This radio is set to 160 MHz, which it cannot use here. Pick 80 MHz.'), { show: (v) => v.width == '160' });
			/* a change of channel, width or power restarts the band: say so before it looks like a failure */
			const moved = (v) => v.enabled && !on(d.disabled) && (v.channel != String(d.channel || 'auto') || (v.wifi4 ? '20' : v.width) != curW || v.txpower != (d.txpower || ''));
			const radar = (v) => d.band == '5g' && v.enabled && (v.width == '160' || isDfs(v.channel)) && (moved(v) || on(d.disabled));

			f.text('', zwan.warn(_('These channels are shared with radar. The radio listens for at least one minute (up to ten minutes on channels 120-128) before it sends, and this band is off meanwhile. Make this change over a cable or the other band: if this device cannot reach the router again in time, the change is undone.')), { show: radar });
			f.text('', set.info(_('Once this change is applied, this band restarts for a few seconds. A device on it, this one included, drops off and joins again by itself; that is normal, so wait for this page to answer.')), { show: (v) => moved(v) && !radar(v) });
			if (caps) {
				f.text(_('DFS Channels'), caps.dfs.text);
				f.text(_('160 MHz'), caps.w160.text);
			}
			f.select('txpower', _('Transmit Power'), d.txpower || '', [ [ '', _('Auto') ] ].concat(powers.map((p) => [ String(p.dbm), `${p.dbm} dBm (${p.mw} mW)` ])));
			/* wifi-scripts' cell density: the lowest basic and supported rate */
			f.select('density', _('Minimum Data Rate'), [ '2', '3' ].indexOf(String(d.cell_density)) >= 0 ? String(d.cell_density) : '', [
				[ '', _('Auto (6 Mbps)') ], [ '2', _('12 Mbps') ], [ '3', _('24 Mbps') ] ], {
				helpPopover: true, help: _('Devices far away or on old WiFi cannot connect below this rate, which keeps slow devices from holding up the radio. Higher values shrink the range.') });
			const rssi = d.rssi_reject_assoc_rssi;

			f.check('minrssi', _('Minimum Signal'), !!rssi, _('Refuse devices with a weak signal'), {
				helpPopover: true, help: _('A device weaker than this when it joins is refused, so it picks another band or access point.') });
			f.input('rssi', '', rssi || '-80', { show: (v) => v.minrssi, type: 'number', placeholder: 'dBm',
				validate: (v) => /^-\d+$/.test(v) && +v >= -94 && +v <= -40 ? null : _('Enter -94 to -40 dBm.') }).ctl.setAttribute('aria-label', _('Minimum Signal'));
			/* one country for the whole router: saved on every radio */
			if (this.countries.length)
				f.select('country', _('Country/Region'), d.country || '', [ ...(d.country ? [] : [ [ '', _('Select a country') ] ]), ...set.countryChoices(this.countries),
					...(d.country && !this.countries.some((c) => c.iso3166 == d.country) ? [ [ d.country, d.country ] ] : []) ],
					{ help: _('Where the router is. It sets the channels and power the law allows, on every band.') });
			else
				f.input('country', _('Country/Region'), d.country || '', { placeholder: info.country || '00', validate: (v) => set.vCountry(v) });
			f.fold();
			f.check('beam', _('Beamforming'), !BEAM.some((k) => d[k] == '0'), _('Aim the signal at each device'), { adv: true,
				help: _('Better range and speed for devices that support it. Turn it off only when a device has trouble.') });
			if (d.band == '2g') {
				f.check('legacy', _('Old Devices (802.11b)'), on(d.legacy_rates), _('Allow the slowest rates, 1 to 11 Mbps'), { adv: true, show: (v) => !v.density,
					help: _('Only for devices from before 2003. Every device on this band gets slower while it is on.') });
				f.check('noscan', _('Always Use 40 MHz'), on(d.noscan), _('Keep 40 MHz even when neighbours overlap'), { adv: true, show: (v) => v.width == '40' && !v.wifi4,
					help: _('Without it the radio falls back to 20 MHz when it sees other networks nearby.') });
			}

			/* B07: the radio editor opens in the drawer over the page too */
			cui.drawer(`${_('Radio')} ${BAND[d.band] || name}`, (close) => set.editor({
				form: f,
				back: close,
				saved: () => { close(); this.list(); },
				save: (v) => {
					const put = (k, val) => set.put('wireless', name, k, val);

					put('disabled', v.enabled ? (d.disabled == '0' ? '0' : null) : '1');
					put('channel', v.channel);
					put('htmode', v.wifi4 ? 'HT20' : v.width == curW && d.htmode != 'HT20' ? d.htmode : `${fam}${v.width}`);
					put('txpower', v.txpower);
					put('cell_density', v.density || null);
					put('rssi_reject_assoc_rssi', v.minrssi ? v.rssi : null);
					if (v.beam != !BEAM.some((k) => d[k] == '0'))
						BEAM.forEach((k) => put(k, v.beam ? null : '0'));
					if (d.band == '2g') {
						put('legacy_rates', v.legacy && !v.density ? '1' : null);
						put('noscan', v.noscan && v.width == '40' && !v.wifi4 ? '1' : null);
					}
					uci.sections('wireless', 'wifi-device').forEach((r) => set.put('wireless', r['.name'], 'country', v.country));
				}
			}));
		});
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
