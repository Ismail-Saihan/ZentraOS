'use strict';
'require view';
'require dom';
'require uci';
'require ui';
'require rpc';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.hw as hw';
'require cortex.wan as wan';
'require cortex.vlanui as vui';
'require cortex.chanai as chanai';
'require cortex.radio as radio';
'require cortex.speedtest as speedtest';
'require cortex.tzcountry as tzc';
'require cortex.update as update';

/*
 * The setup wizard (admin/setup): a guided first run through every area
 * Cortex configures. Each step explains what its settings do and why you
 * might change them, starts from the current values (a fresh router's
 * defaults; the performance features preselected on) and can be passed
 * with "Keep the default", which changes nothing in that step.
 *
 * Nothing is applied while you move through the steps, except the
 * administrator password: it is set as soon as
 * its step is confirmed, before anything else. The review step then stages
 * every change in this session (the configuration, and the session-staged
 * calls of Channel AI and the speed test), plus cortex.setup.done, and
 * applies them once with Save & Apply with rollback, which also follows the
 * router when its LAN address changes.
 *
 * The theme's menu script opens this page once per browser session after
 * login while cortex.setup.done is not 1 (see uci-defaults
 * 82_luci-cortex-setup); "Skip setup" marks it done; Settings › System ›
 * General opens it again. Licensed to the public under the Apache
 * License 2.0.
 */

const callStatus = rpc.declare({ object: 'cortex.setup', method: 'status', expect: { '': {} } });
const callDone = rpc.declare({ object: 'cortex.setup', method: 'set_done', params: [ 'state' ], expect: { '': {} } });
/* the time zones, the country list, the password and the restart are
   cortex/set.js's (Settings › System uses the same) */

/* sessionStorage: what the ready screen needs after the page reloads */
const RESULT = 'cortex.setup.result';

const BAND = data.BAND;
/* the first is the default for a network without a passphrase yet */
const SEC = [
	[ 'sae-mixed', _('WPA2/WPA3 Personal (recommended)') ],
	[ 'psk2', _('WPA2 Personal (for older devices)') ],
	[ 'sae', _('WPA3 Personal (newer devices only)') ]
];
const MASKS = [
	[ '24', _('255.255.255.0 (up to 253 devices)') ],
	[ '23', _('255.255.254.0 (up to 509 devices)') ],
	[ '22', _('255.255.252.0 (up to 1021 devices)') ],
	[ '16', _('255.255.0.0 (up to 65533 devices)') ]
];
const STRENGTH = [
	[ _('Too short'), _('Use at least %d characters.').format(set.ADMIN_PW_MIN) ],
	[ _('Weak'), _('Easy to guess. Use a longer password, or mix words, numbers and symbols.') ],
	[ _('Fair'), _('A longer password, or one with more kinds of characters, is safer.') ],
	[ _('Good'), _('Hard to guess.') ],
	[ _('Strong'), _('Very hard to guess.') ]
];

const on = (v) => v == '1' || v === true;
const personal = set.personal;
const enc = set.enc;
const pad = (n) => String(n).padStart(2, '0');

/* 0 (too short) .. 4 (strong): length, kinds of characters, the obvious ones */
function strength(pw) {
	pw = String(pw || '');

	if (pw.length < set.ADMIN_PW_MIN)
		return 0;

	const kinds = [ /[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/ ].filter((r) => r.test(pw)).length;
	const obvious = /^(.)\1*$/.test(pw) || /^(.{1,4})\1+$/.test(pw) ||
		/^(password|passw0rd|admin|root|openwrt|zentra|qwerty|letmein|welcome|iloveyou|12345678|123456789|87654321|abcdefgh)/i.test(pw);
	let s = 1 + (pw.length >= 12 ? 1 : 0) + (pw.length >= 16 ? 1 : 0) + (kinds >= 3 ? 1 : 0);

	if (kinds == 1 && pw.length < 12)
		s = 1;
	if (obvious)
		s = 1;

	return Math.min(s, 4);
}

function browserZone() {
	try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (e) { return null; }
}

/* is ip on the network net/bits? */
const inSubnet = (ip, net, bits) => data.inCidr(ip, `${net}/${bits}`);

return view.extend({
	/* pure helpers, also used by the host smoke test */
	strength: strength,
	browserZone: browserZone,

	load() {
		return Promise.all([
			set.useStyles(),
			set.quiet(callStatus(), null),
			set.loadOpt([ 'network', 'wireless', 'dhcp', 'firewall', 'system', 'cortex', 'luci', 'dropbear', 'adblock-fast', 'upnpd', 'zentra-update' ]),
			set.timezones(),
			set.radios(),
			set.ports(),
			set.ifaces(),
			set.quiet(data.load(false, { bandwidth: false }), null),
			chanai.status(),
			chanai.settings(),
			hw.offload(),
			speedtest.schedule(),
			set.pending(),
			set.quiet(update.status(), null)
		/* the radios' country list once wireless is loaded (each radio is
		   tried: a wedged one lists nothing) */
		]).then((r) => set.countries().then((countries) => r.concat([ countries ])));
	},

	/*
	 * Everything the steps need, from the load results, without the DOM
	 * (the smoke test calls this with stub data).
	 */
	prepare([ , st, , zones, radios, ports, ifaces, snap, ai, aiSettings, off, sched, pending, online, countries ]) {
		const sys = uci.sections('system', 'system')[0] || {};
		const lan = uci.get('network', 'lan');
		const cidr = lan?.proto == 'static' ? set.cidr(lan) : null;
		const [ lanIp, lanBits ] = (cidr || '').split('/');
		const dhcp = set.dhcpOf('lan');
		const fwd = uci.sections('firewall', 'defaults')[0];
		const br = vui.lanBridge();
		const globals = uci.sections('network', 'globals')[0];
		const langs = uci.get('luci', 'languages') || {};
		const ping = uci.sections('firewall', 'rule').filter((r) => r.name == 'Allow-Ping')[0];
		const db = uci.sections('dropbear', 'dropbear')[0];
		const w = wan.wans().filter((s) => set.EDITABLE_PROTO.indexOf(s.proto) >= 0)[0] || null;

		this.st = st || null;
		this.first = st ? !st.done : false;
		this.pwRequired = false;
		this.noPw = st ? !st.password_set : false;
		this.zones = zones || {};
		this.countries = countries || [];
		this.rinfo = radios || {};
		this.portList = (ports || []).map((p) => p.device).filter(Boolean);
		this.live = {};
		(ifaces || []).forEach((i) => this.live[i.interface] = i);
		this.snap = snap;
		this.ai = ai;
		this.aiSettings = aiSettings;
		this.off = off;
		this.sched = sched;
		this.online = online;
		this.pendingBefore = pending || 0;
		this.radios = radio.devices(this.rinfo);
		this.dhcpSid = dhcp?.['.name'] || null;
		this.fwSid = fwd?.['.name'] || null;
		this.brSid = br?.['.name'] || null;
		this.globalsSid = globals?.['.name'] || null;
		this.sysSid = sys['.name'] || null;
		this.pingSid = ping?.['.name'] || null;
		this.dbSid = db?.['.name'] || null;
		/* the chip has a packet engine (hardware NAT) */
		this.hwOk = !!st?.hwnat;

		const net = cidr ? data.netOf(lanIp, +lanBits) : null;
		const pool = net != null && dhcp ? set.dhcpPool(net, dhcp) : null;
		const aps = this.radios.map((d) => this.apOf(d['.name']));
		const companion = w ? uci.get('network', `${w['.name']}6`) : null;
		const [ wport, wvid ] = String(w?.device || '').split('.');
		const [ waddr, wbits ] = w?.proto == 'static' ? (set.cidr(w) || '').split('/') : [];

		/* the current value of every setting the wizard offers */
		this.cur = {
			lang: langs['.name'] ? (uci.get('luci', 'main', 'lang') || 'auto') : null,
			langs: Object.keys(langs).filter((k) => k[0] != '.').map((k) => [ k, langs[k] ]),
			/* the one country (SSOT); on a router set up before the SSOT it is
			   still only on the radios, so fall back to the first radio's */
			country: uci.get(...tzc.COUNTRY) || this.radios.map((d) => d.country).filter(Boolean)[0] || '',
			zonename: sys.zonename || 'UTC',
			hostname: sys.hostname || 'Zentra',
			auto: uci.get('zentra-update', 'main', 'auto') || '1',
			wan: w,
			wport: wport || '',
			wvid: wvid || '',
			wproto: w?.proto || 'dhcp',
			waddr: waddr || '',
			wmask: wbits ? set.bits2mask(+wbits) : '',
			wgw: w?.gateway || '',
			wdns: L.toArray(w?.dns).join(' '),
			wuser: w?.username || '',
			wpass: w?.password || '',
			wv6: w ? (w.proto == 'pppoe' ? w.ipv6 == 'auto' || w.ipv6 == '1' : companion?.proto == 'dhcpv6') : true,
			lanStatic: !!cidr,
			lanIp: lanIp || '',
			lanBits: lanBits || '24',
			lanGw: lan?.gateway || '',
			lanDns: L.toArray(lan?.dns).join(' '),
			dhcpGw: set.dhcpOpt(dhcp, 3),
			dhcpOn: !!dhcp && dhcp.ignore != '1',
			dhcpStart: pool ? set.n2ip(pool.first) : '',
			dhcpEnd: pool ? set.n2ip(pool.last) : '',
			wifiOn: this.radios.some((d, i) => !on(d.disabled) && aps[i] && !on(aps[i].disabled)),
			wifiSplit: new Set(aps.filter(Boolean).map((s) => s.ssid)).size > 1,
			ssid: aps.filter(Boolean)[0]?.ssid || 'Zentra',
			ssids: Object.fromEntries(this.radios.map((d, i) => [ d['.name'], aps[i]?.ssid || '' ])),
			wkey: aps.filter((s) => s && personal(enc(s)))[0]?.key || '',
			wenc: personal(enc(aps.filter(Boolean)[0])) ? enc(aps.filter(Boolean)[0]) : SEC[0][0],
			bands: this.radios.filter((d, i) => !on(d.disabled) && aps[i] && !on(aps[i].disabled)).map((d) => d['.name']),
			chanai: aiSettings ? !!aiSettings.enabled : null,
			offload: fwd?.flow_offloading == '1',
			hwnat: this.hwOk && fwd?.flow_offloading == '1' && fwd?.flow_offloading_hw == '1',
			igmp: br?.igmp_snooping == '1',
			steering: globals?.packet_steering != '0',
			/* the router fills these in (cortex.speedtest get_schedule) */
			stOn: !!sched?.enabled,
			stInterval: sched?.interval,
			stHours: String(sched?.hours ?? ''),
			stWeekday: String(sched?.weekday ?? 0),
			stTime: sched?.time,
			ssh: db ? db.enable != '0' : null,
			adblock: uci.get('adblock-fast', 'config') ? uci.get('adblock-fast', 'config', 'enabled') == '1' : null,
			upnp: uci.get('upnpd', 'config') ? uci.get('upnpd', 'config', 'enabled') == '1' : null,
			ping: ping ? ping.enabled != '0' : null
		};

		this.steps = this.defs().filter((s) => !s.when || s.when());
		this.state = {};
		this.steps.forEach((s) => this.state[s.id] = { kept: false, values: null, visited: false });
		this.idx = 0;
		this.reach = 0;
		this.tasks = [];
	},

	/* the first access point (wifi-iface) on a radio */
	apOf(radio) {
		return uci.sections('wireless', 'wifi-iface').filter((s) => s.device == radio && (s.mode || 'ap') == 'ap')[0] || null;
	},

	/* the confirmed values of a step, or null when it was kept or not reached */
	val(id) {
		const s = this.state[id];

		return s && !s.kept ? s.values : null;
	},

	/* The steps. Each: id, label (stepper), icon, title, intro, when(),
	   defaults(), build(form, defaults), stage(values), review(values),
	   optional next(values) (runs when the step is confirmed) and required
	   (no "Keep the default"). */
	defs() {
		const c = this.cur;
		const keepLine = (label, from, to) => from == to ? null : [ label, to ];

		const password = {
			id: 'password', icon: 'lock',
			label: _('Password'),
			title: this.pwRequired ? _('First, protect your router') : _('Administrator password'),
			intro: this.pwRequired ?
				_('This router has no administrator password yet, so anyone on your network could open this page and change it. Choose a password now: you will use it to sign in here, and, if you use SSH, as the password of the user root. Nobody can recover it for you; if you forget it, you have to reset the router.') :
				this.noPw ?
					_('No password is set, so this page opens without signing in. Choose one to protect the router, or keep it without a password.') :
					_('The administrator password protects this page and SSH access (user root). Enter a new one only if you want to change it.'),
			required: this.pwRequired,
			defaults: () => ({ pw: '', pw2: '' }),
			build: (f) => {
				const meter = E('div', { 'class': 'u-wiz-meter', 'data-s': '0', 'aria-live': 'polite' }, [
					E('span'), E('span'), E('span'), E('span'), E('em', {}, [ '' ]) ]);
				const draw = () => {
					const pw = f.values().pw;
					const s = strength(pw);

					meter.setAttribute('data-s', pw ? String(s) : '');
					dom.content(meter.lastChild, pw ? [ `${STRENGTH[s][0]}. ${STRENGTH[s][1]}` ] : '');
				};

				f.input('pw', _('New password'), '', { password: true, trim: false,
					help: _('At least %d characters. A few unrelated words make a long password that is easy to remember.').format(set.ADMIN_PW_MIN),
					validate: (v) => !v && !this.pwRequired ? null : set.vAdminPw(v) });
				f.text(_('Strength'), meter, { show: (v) => !!v.pw });
				f.input('pw2', _('Confirm password'), '', { password: true, trim: false,
					validate: (v, a) => v == a.pw ? null : _('The passwords do not match.') });
				f.node.addEventListener('cortex-form-change', draw);
			},
			next: (v) => {
				if (!v.pw)
					return null;

				return set.setPassword('root', v.pw).then((ok) => {
					if (!ok)
						throw new Error(_('The password could not be set.'));

					this.pwDone = true;
					this.pwRequired = false;
					if (this.st) this.st.password_set = true;
				});
			},
			stage: () => {},
			review: () => this.pwDone ? [ [ _('Administrator password'), _('Set during setup') ] ] : []
		};

		const zoneList = Object.keys(this.zones).sort();
		const bz = this.browserZone();
		const clist = set.countryChoices(this.countries);
		/* the country suggestion when none is set: from this browser's time zone
		 * (a far better hint than its language: en-GB is common in India), else
		 * from the router's own time zone once someone has set one */
		const zoneCountry = (z) => {
			const cc = z ? tzc.of(z) : null;

			return cc && (!clist.length || clist.some(([ k ]) => k == cc)) ? cc : null;
		};
		const guessZone = c.country ? null : [ bz, c.zonename != 'UTC' ? c.zonename : null ].find(zoneCountry) || null;
		const guess = guessZone ? zoneCountry(guessZone) : null;

		if (c.zonename && zoneList.indexOf(c.zonename) < 0)
			zoneList.unshift(c.zonename);

		const region = {
			id: 'region', icon: 'globe', label: _('Welcome'),
			title: _('Welcome to your router'),
			intro: _('This guide walks you through every part of your router in a few minutes. Each step explains what a setting does and why you might change it. The suggested choice is already filled in: if you are not sure, keep it. Nothing changes until you apply everything on the last step, and you can change any of it later under Settings. First, where is the router?'),
			defaults: () => ({
				lang: c.lang,
				country: c.country || guess || '',
				zonename: c.zonename == 'UTC' && bz && this.zones[bz] ? bz : c.zonename
			}),
			build: (f, d) => {
				if (c.lang != null && c.langs.length > 1)
					f.select('lang', _('Language'), d.lang, [ [ 'auto', _('Same as this browser') ] ].concat(c.langs), {
						help: _('The language of this web interface.') });

				if (this.radios.length) {
					const rules = _('WiFi has to follow the radio rules of the country it is used in: they decide which channels and how much transmit power are allowed. This is set on every radio.');
					const help = guess && d.country == guess ?
						`${(guessZone == bz ? _('Suggested from this browser\'s time zone (%s). If the router is in another country, choose that one.') : _('Suggested from the router\'s time zone (%s). If the router is in another country, choose that one.')).format(guessZone.replace(/_/g, ' '))} ${rules}` :
						`${rules} ${_('Choose the country the router is in.')}`;

					if (clist.length)
						f.select('country', _('Country'), d.country, [ [ '', _('Select a country') ] ].concat(clist), {
							help: help, validate: (v) => v ? null : _('Select the country the router is in.') });
					else
						f.input('country', _('Country'), d.country, { placeholder: 'IN', help: help,
							validate: (v) => set.vCountry(v, true) });
				}

				f.select('zonename', _('Time zone'), d.zonename, zoneList.map((z) => [ z, z.replace(/_/g, ' ') ]), {
					help: d.zonename != c.zonename ? _('Suggested from this browser. Used for the clock, log times and schedules (speed tests, Channel AI\'s night window). The router sets its clock from the Internet.') :
						_('Used for the clock, log times and schedules (speed tests, Channel AI\'s night window). The router sets its clock from the Internet.') });
			},
			stage: (v) => {
				if (v.lang != null && c.lang != null && v.lang != c.lang)
					set.put('luci', 'main', 'lang', v.lang);

				if (v.country) {
					/* the one country (SSOT); the radios' country is a copy of
					   it (the firmware re-applies it after a sysupgrade) */
					const [ cf, cs, co ] = tzc.COUNTRY;
					if (!uci.get(cf, cs)) uci.add(cf, cs, cs);
					set.put(cf, cs, co, v.country);
					this.radios.forEach((d) => set.put('wireless', d['.name'], 'country', v.country));
				}

				if (v.zonename && v.zonename != c.zonename && this.sysSid) {
					set.put('system', this.sysSid, 'zonename', v.zonename);
					set.put('system', this.sysSid, 'timezone', this.zones[v.zonename]?.tzstring || 'UTC0');
				}
			},
			review: (v) => [
				v.lang != null && c.lang != null && v.lang != c.lang ? [ _('Language'), v.lang == 'auto' ? _('Same as this browser') : (c.langs.filter(([ k ]) => k == v.lang)[0]?.[1] || v.lang) ] : null,
				v.country && v.country != c.country ? [ _('WiFi country'), (clist.filter(([ k ]) => k == v.country)[0]?.[1] || v.country) ] : null,
				v.zonename && v.zonename != c.zonename ? [ _('Time zone'), v.zonename.replace(/_/g, ' ') ] : null
			].filter(Boolean)
		};

		const name = {
			id: 'name', icon: 'router', label: _('Name'),
			title: _('Name your router'),
			intro: _('Give the router a name you will recognise. It shows in the header of this page, in the browser tab, and in the device lists of other routers and apps.'),
			defaults: () => ({ hostname: c.hostname }),
			build: (f, d) => {
				f.input('hostname', _('Router name'), d.hostname, {
					help: _('Letters, digits and hyphens, up to 63 characters, e.g. home-router. Devices on your network can also reach this page at http://NAME.lan.'),
					validate: (v) => set.vHost(v) });
			},
			stage: (v) => { if (this.sysSid) set.put('system', this.sysSid, 'hostname', v.hostname); },
			review: (v) => [ keepLine(_('Router name'), c.hostname, v.hostname) ].filter(Boolean)
		};

		const guarded = (p) => p && p !== c.wport && this.snap ? vui.wanGuard(this.snap, p) : null;
		const ports = new Set(this.portList);
		if (c.wport) ports.add(c.wport);
		const portUp = (p) => this.snap?.ports?.find((x) => x.device === p)?.up;
		const suggestPort = c.wport || Array.from(ports).reverse().filter((p) => !guarded(p))[0] || '';
		const isPort = (v) => v.mode == 'port';
		/* a connection in the review: the wizard's names of set.EDITABLE_PROTO */
		const summary = (proto, addr) => ({ dhcp: _('Automatic (DHCP)'), pppoe: set.PROTO_LABEL.pppoe, static: _('Static IP %s').format(addr) })[proto];
		/* the DNS servers behind another router: '' while the main router is asked, so a new one is too */
		const gwDns = c.lanDns == c.lanGw ? '' : c.lanDns;
		/* behind another router: the address that puts this router on that
		   router's network (its place in its own network, when free), or null
		   when it is there already; i: the Internet step's values */
		const joinAddr = (i) => {
			if (i?.mode != 'gw' || !c.lanStatic || !set.IP4.test(i.gwaddr) || (inSubnet(i.gwaddr, c.lanIp, +c.lanBits) && i.gwaddr != c.lanIp))
				return null;

			const net = data.netOf(i.gwaddr, +c.lanBits), last = net + 2 ** (32 - c.lanBits) - 2;

			return [ set.moveIp(c.lanIp, [ c.lanIp, c.lanBits ], [ i.gwaddr, c.lanBits ]), set.n2ip(last), set.n2ip(last - 1) ].filter((x) => x != i.gwaddr)[0];
		};
		/* the gateway DHCP should hand out ('' = this router) after the Internet
		   step: the main router when this one sits behind it and keeps its DHCP
		   server; the old main router no more once this router has the Internet */
		const gwDef = () => {
			const i = this.val('internet');

			if (!i || i.mode == 'none' || (i.mode == 'gw' && i.gwaddr == c.lanGw && (i.dhcpoff || c.dhcpOn)))
				return c.dhcpGw;

			return i.mode == 'gw' && !i.dhcpoff ? i.gwaddr : c.dhcpGw == c.lanGw ? '' : c.dhcpGw;
		};
		const stageGw = (gw) => { if (this.dhcpSid && gw != set.dhcpOpt(uci.get('dhcp', this.dhcpSid), 3)) set.putDhcpOpt(this.dhcpSid, { 3: gw }); };
		const gwLine = (gw) => gw == c.dhcpGw ? [] : [ [ _('Default gateway'), gw || _('This router') ] ];

		const internet = {
			id: 'internet', icon: 'cable', label: _('Internet'),
			title: _('Connect to the Internet'),
			intro: _('Tell the router how it reaches the Internet. Your provider tells you which type of connection to use; most modems hand out an address automatically.'),
			defaults: () => ({
				mode: c.wan ? 'port' : c.lanGw ? 'gw' : 'none',
				port: suggestPort, override: false, proto: c.wproto,
				address: c.waddr, netmask: c.wmask || '255.255.255.0', gateway: c.wgw, dns: c.wdns,
				user: c.wuser, pass: c.wpass, tagged: !!c.wvid, vlan: c.wvid,
				gwaddr: c.lanGw, gwdns: gwDns, dhcpoff: c.lanGw ? !c.dhcpOn : true
			}),
			build: (f, d) => {
				f.cards('mode', _('How is the router connected?'), d.mode, [
					[ 'port', _('Ethernet port'), _('A modem or another router\'s LAN port is cabled to this router.'), 'ethernet-port' ],
					[ 'gw', _('Behind another router'), _('This router joins your main router\'s network, like an access point.'), 'router' ],
					c.wan || c.lanGw ? [ 'none', _('Keep the current connection'), _('Nothing about the Internet connection changes.'), 'circle-check' ] :
						[ 'none', _('Set it up later'), _('You can connect it later under Settings › Internet.'), 'clock' ]
				], { help: _('The port you pick for the Internet stops serving local devices.') });
				f.select('port', _('Internet port'), d.port, [ [ '', _('Select a port') ] ].concat(Array.from(ports, (p) =>
					[ p, portUp(p) ? _('%s (cable connected)').format(data.portLabel(p)) : data.portLabel(p) ])), {
					show: isPort, help: _('The port the cable from your modem is plugged into.'),
					validate: (v, a) => !v ? _('Select the port connected to your modem.') : a.override ? null : guarded(v) });
				f.check('override', _('Access warning'), false, _('I have another way to reach the router. Use this port anyway.'),
					{ show: (v) => isPort(v) && !!guarded(v.port) });
				f.cards('proto', _('Connection type'), d.proto, [
					[ 'dhcp', _('Automatic (DHCP)'), _('The modem gives the router its address. The most common choice.'), 'wand-sparkles' ],
					[ 'pppoe', 'PPPoE', _('Your provider gave you a user name and password.'), 'key-round' ],
					[ 'static', _('Static IP'), _('Your provider gave you a fixed address.'), 'map-pin' ]
				], { show: isPort });
				f.input('user', _('PPPoE user name'), d.user, { show: (v) => isPort(v) && v.proto == 'pppoe', validate: (v) => v ? null : _('Enter the user name from your provider.') });
				f.input('pass', _('PPPoE password'), d.pass, { show: (v) => isPort(v) && v.proto == 'pppoe', password: true, trim: false });
				f.input('address', _('IP address'), d.address, { show: (v) => isPort(v) && v.proto == 'static', validate: (v) => set.vIp(v, true) });
				f.input('netmask', _('Subnet mask'), d.netmask, { show: (v) => isPort(v) && v.proto == 'static',
					validate: (v) => set.IP4.test(v) && set.mask2bits(v) > 0 && set.bits2mask(set.mask2bits(v)) === v ? null : _('Enter a valid subnet mask, such as 255.255.255.0.') });
				f.input('gateway', _('Gateway'), d.gateway, { show: (v) => isPort(v) && v.proto == 'static', validate: (v) => set.vIp(v, true) });
				f.input('dns', _('DNS servers'), d.dns, { show: (v) => isPort(v) && v.proto == 'static', placeholder: '1.1.1.1 8.8.8.8',
					help: _('Optional. Separate addresses with a space.'),
					validate: (v) => wan.dnsServers(v).every((ip) => set.IP4.test(ip)) ? null : _('Enter IPv4 addresses.') });
				f.check('tagged', _('VLAN'), d.tagged, _('My provider gave me a VLAN ID'), { toggle: true, icon: 'tag', show: isPort,
					help: _('Some providers send the Internet on a numbered VLAN. Leave this off unless your provider gave you a VLAN ID.') });
				f.input('vlan', _('VLAN ID'), d.vlan, { show: (v) => isPort(v) && v.tagged, validate: set.vVlan });
				f.input('gwaddr', _('Main router address'), d.gwaddr, { show: (v) => v.mode == 'gw', placeholder: '192.168.1.1',
					help: c.lanStatic ? _('The address of the router that connects your network to the Internet.') : null,
					validate: (v) => set.vIp(v, true) });
				f.text('', _('This router is on another network now (%s/%s). The Local network step moves it to the main router\'s network.').format(c.lanIp, c.lanBits),
					{ show: (v) => v.mode == 'gw' && c.lanStatic && !set.vIp(v.gwaddr, true) && !!joinAddr(v) });
				f.input('gwdns', _('DNS servers'), d.gwdns, { show: (v) => v.mode == 'gw', placeholder: _('the main router'),
					help: _('Optional. Leave empty to ask the main router.'),
					validate: (v) => wan.dnsServers(v).every((ip) => set.IP4.test(ip)) ? null : _('Enter IPv4 addresses.') });
				f.check('dhcpoff', _('Addresses'), d.dhcpoff, _('Let the main router hand out addresses (turn this router\'s DHCP server off)'), { toggle: true, icon: 'network',
					show: (v) => v.mode == 'gw', help: _('Two DHCP servers on one network hand out conflicting addresses. Keep this on unless the main router\'s DHCP server is off.') });
			},
			stage: (v) => {
				if (v.mode == 'port') {
					const n = c.wan?.['.name'] || null;

					wan.save(n, {
						port: v.port, tagged: v.tagged, vlan: v.vlan, proto: v.proto,
						address: v.address, netmask: v.netmask, gateway: v.gateway, user: v.user, pass: v.pass,
						dnsmode: v.proto == 'static' ? 'auto' : (c.wdns || c.wan?.peerdns == '0' ? 'manual' : 'auto'),
						dns: v.proto == 'static' ? v.dns : c.wdns,
						v6: c.wv6, mtu: c.wan?.mtu || '', name: n || wan.freeName()
					}, this.portList);

					/* a LAN gateway would compete with the new default route */
					if (c.lanGw) {
						set.put('network', 'lan', 'gateway', null);
						set.put('network', 'lan', 'dns', null);
					}
					stageGw(gwDef());
				}
				else if (v.mode == 'gw' && c.lanStatic) {
					const dns = wan.dnsServers(v.gwdns);

					set.put('network', 'lan', 'gateway', v.gwaddr);
					set.put('network', 'lan', 'dns', dns.length ? dns : [ v.gwaddr ]);
					if (this.dhcpSid)
						set.put('dhcp', this.dhcpSid, 'ignore', v.dhcpoff ? '1' : null);
					stageGw(gwDef());
				}
			},
			review: (v) => {
				/* the local step lists it once confirmed */
				return internet.netReview(v).concat(this.val('local') ? [] : gwLine(gwDef()));
			},
			/* the connection lines of the review */
			netReview: (v) => {
				if (v.mode == 'port') {
					const line = `${summary(v.proto, v.address)} · ${data.portLabel(v.port)}${v.tagged ? ` · VLAN ${v.vlan}` : ''}`;
					const was = c.wan ? `${summary(c.wproto, c.waddr)} · ${data.portLabel(c.wport)}${c.wvid ? ` · VLAN ${c.wvid}` : ''}` : null;

					return line == was && v.user == c.wuser && v.pass == c.wpass && v.gateway == c.wgw && v.dns == c.wdns ? [] :
						[ [ _('Internet'), line ] ].concat(guarded(v.port) ? [ [ _('Warning'), _('This browser is connected through that port and loses access.') ] ] : []);
				}

				if (v.mode == 'gw') {
					const dns = wan.dnsServers(v.gwdns).join(', ') || v.gwaddr;

					return v.gwaddr == c.lanGw && v.gwdns == gwDns && v.dhcpoff == !c.dhcpOn ? [] : [
						[ _('Internet'), _('Through the main router %s (DNS %s)').format(v.gwaddr, dns) ],
						[ _('DHCP server'), v.dhcpoff ? _('Off: the main router hands out addresses') : _('On') ]
					];
				}

				return [];
			}
		};

		/* the widest channel a radio may use: radio.widths() of its htmodes
		   (its own HT/VHT family, 160 MHz only when the phy check passes) */
		const ok80 = (d) => {
			const modes = this.rinfo[d['.name']]?.iwinfo?.htmodes || [];
			const caps = chanai.caps(chanai.radio(this.ai, d['.name']), this.rinfo[d['.name']]?.iwinfo, d.band, !!this.ai);
			const widths = radio.widths(modes, null, caps?.w160.available).map(Number);

			return { max: widths.length ? Math.max(...widths) : null, caps };
		};

		const wifi = {
			id: 'wifi', icon: 'wifi', label: _('WiFi'),
			title: _('Set up WiFi'),
			intro: _('Choose the name devices see when they look for WiFi, and the password they need to join. The router has one radio per band: 2.4 GHz reaches further and through walls, 5 GHz is faster nearby.'),
			when: () => this.radios.length > 0,
			defaults: () => ({
				on: this.first ? true : c.wifiOn,
				split: c.wifiSplit ? 'split' : 'one',
				ssid: c.ssid,
				key: c.wkey,
				enc: c.wenc,
				bands: c.bands.length ? c.bands : this.radios.map((d) => d['.name']),
				chanai: c.chanai == null ? null : (this.first ? true : c.chanai),
				...Object.fromEntries(this.radios.map((d) => [ `ssid_${d['.name']}`, (c.wifiSplit && c.ssids[d['.name']]) || (d.band == '2g' ? c.ssid : `${c.ssid}-${(BAND[d.band] || d.band).replace(/[ .]|GHz/g, '')}G`) ]))
			}),
			build: (f, d) => {
				const bandName = (r) => BAND[this.radios.filter((x) => x['.name'] == r)[0]?.band] || r;
				const ssidOk = set.vSSID;

				f.check('on', _('WiFi'), d.on, _('Broadcast WiFi'), { toggle: true, icon: 'wifi', help: _('Off: only devices on a cable can connect.') });
				f.cards('split', _('Network names'), d.split, [
					[ 'one', _('One name (recommended)'), _('Each device picks the best band by itself and switches as you move around.'), 'wifi' ],
					[ 'split', _('A name for each band'), _('Choose a band yourself, for example to keep an old device on 2.4 GHz.'), 'split' ]
				], { show: (v) => v.on && this.radios.length > 1 });
				f.input('ssid', _('WiFi name'), d.ssid, { show: (v) => v.on && (v.split == 'one' || this.radios.length < 2), validate: ssidOk,
					help: _('The name is visible to everyone nearby; avoid personal details.') });
				this.radios.forEach((r) => f.input(`ssid_${r['.name']}`, _('Name on %s').format(bandName(r['.name'])), d[`ssid_${r['.name']}`], {
					show: (v) => v.on && v.split == 'split' && this.radios.length > 1 && v.bands.includes(r['.name']), validate: ssidOk }));
				f.input('key', _('WiFi password'), d.key, { show: (v) => v.on, password: true, trim: false,
					help: _('At least 8 characters. Devices ask for it once, then remember it.'),
					/* the key the router already uses passes as it is while the
					   security stays (as on Settings > WiFi), so a 64-character
					   SAE password or a 64-digit hex key (a raw PSK) is kept; a
					   changed key gets the shared rule, with no new raw PSK */
					validate: (v, a) => v && v == c.wkey && a.enc == c.wenc ? null : set.vPSK(v, v == c.wkey ? a.enc : null) });
				f.multi('bands', _('Bands'), d.bands, this.radios.map((r) => [ r['.name'], bandName(r['.name']) ]), { show: (v) => v.on && this.radios.length > 1,
					validate: (v) => v.length ? null : _('Select at least one band.') });

				const lines = this.radios.map((r) => {
					const { max, caps } = ok80(r);
					const t = [ `${bandName(r['.name'])}: ${max ? _('channels up to %d MHz wide').format(max) : _('channel widths not reported')}` ];

					if (caps) t.push(caps.dfs.text, caps.w160.text);

					return E('li', {}, [ t.join(' ') ]);
				});

				f.text(_('This router\'s radios'), E('ul', { 'class': 'u-wiz-caps' }, lines), { show: (v) => v.on,
					help: _('What the hardware and the radio rules allow here. Channels and widths are chosen automatically; you can fine-tune them later under Settings › WiFi.') });

				if (d.chanai != null)
					f.check('chanai', _('Channel AI'), d.chanai, _('Keep each radio on the quietest channel'), { toggle: true, icon: 'sparkles', show: (v) => v.on,
						help: _('Checks the channels at night and moves a radio to a quieter one when it clearly helps, but never while a device is busy. Recommended where many neighbours have WiFi.') });

				f.fold(_('Security'));
				f.select('enc', _('Security'), d.enc, SEC, { adv: true, show: (v) => v.on,
					help: _('WPA2/WPA3 works with old and new devices and uses the stronger WPA3 where it can.') });
			},
			stage: (v) => {
				for (const r of this.radios) {
					const name = r['.name'];
					const ap = this.apOf(name);
					const use = v.on && (this.radios.length < 2 || v.bands.includes(name));

					if (!use) {
						if (ap)
							set.put('wireless', ap['.name'], 'disabled', '1');
						continue;
					}

					set.put('wireless', name, 'disabled', null);

					const sid = ap ? ap['.name'] : uci.add('wireless', 'wifi-iface');
					const put = (k, x) => set.put('wireless', sid, k, x);

					if (!ap) {
						put('device', name);
						put('mode', 'ap');
					}
					if (!ap?.network)
						put('network', 'lan');

					put('ssid', v.split == 'split' && this.radios.length > 1 ? v[`ssid_${name}`] : v.ssid);
					if (enc(ap) != v.enc) {
						put('encryption', v.enc);
						put('ieee80211w', null);
					}
					put('key', v.key);
					put('disabled', null);
				}

				if (v.chanai != null && c.chanai != null && v.on && v.chanai != c.chanai)
					this.tasks.push(() => chanai.setSettings({ enabled: v.chanai }));
			},
			review: (v) => {
				if (!v.on)
					return c.wifiOn ? [ [ _('WiFi'), _('Off') ] ] : [];

				const used = this.radios.filter((r) => this.radios.length < 2 || v.bands.includes(r['.name']));
				const names = v.split == 'split' && this.radios.length > 1 ?
					used.map((r) => `${v[`ssid_${r['.name']}`]} (${BAND[r.band] || r.band})`).join(', ') :
					`${v.ssid} (${used.map((r) => BAND[r.band] || r.band).join(', ')})`;
				const out = [ [ _('WiFi'), names ] ];

				if (v.key != c.wkey) out.push([ _('WiFi password'), _('Changed') ]);
				if (v.enc != c.wenc) out.push([ _('WiFi security'), set.SEC_NAME[v.enc] ]);
				if (v.chanai != null && c.chanai != null && v.chanai != c.chanai) out.push([ _('Channel AI'), v.chanai ? _('On') : _('Off') ]);

				const same = c.wifiOn && v.key == c.wkey && v.enc == c.wenc && JSON.stringify(used.map((r) => r['.name'])) == JSON.stringify(c.bands) &&
					used.every((r) => c.ssids[r['.name']] == (v.split == 'split' && this.radios.length > 1 ? v[`ssid_${r['.name']}`] : v.ssid));

				return same ? out.slice(1) : out;
			}
		};

		const inet = () => this.val('internet');
		const isGw = () => inet()?.mode == 'gw';
		const gwOff = () => isGw() && !!inet().dhcpoff;
		/* asked only where it matters: behind another router, or already set */
		const gwAsk = (v) => v.dhcp && !gwOff() && (isGw() || !!c.dhcpGw);
		/* what the local step filled in by itself, to follow a changed Internet step */
		let filled = { address: null, gw: '' };

		const local = {
			id: 'local', icon: 'network', label: _('Local network'),
			title: _('Your local network'),
			intro: _('Devices at home get addresses from the router on its own network. The defaults suit almost every home; change them only if they clash with another network you connect to, such as a VPN or another router.'),
			when: () => c.lanStatic,
			/* no "Keep" while this router has to move to the main router's network */
			get required() { return !!joinAddr(inet()); },
			defaults: () => {
				const to = joinAddr(inet());
				const move = (ip) => to ? set.moveIp(ip, [ c.lanIp, c.lanBits ], [ to, c.lanBits ]) : ip;

				return { address: to || c.lanIp, mask: c.lanBits, dhcp: c.dhcpOn || (isGw() && !gwOff()), start: move(c.dhcpStart), end: move(c.dhcpEnd), gw: gwDef() };
			},
			build: (f, d) => {
				const rows = this.localRows = {};

				filled = { address: joinAddr(inet()), gw: d.gw };
				rows.address = f.input('address', _('Router address'), d.address, {
					help: _('The address of this page on your network. Changing it disconnects every device until it reconnects.'),
					validate: (v, a) => {
						if (!set.IP4.test(v)) return _('Enter a valid IPv4 address.');
						const n = set.ip2n(v), m = data.maskOf(+a.mask);
						return (n & ~m) == 0 || (n | ~m) >>> 0 == n ? _('This is the network or broadcast address; choose another, e.g. one ending in .1.') :
							isGw() && !inSubnet(inet().gwaddr, v, +a.mask) ? _('The main router %s is not on this network. This router needs an address on the main router\'s network.').format(inet().gwaddr) :
							isGw() && v == inet().gwaddr ? _('This is the main router\'s address.') : null;
					} });
				f.text('', _('Your main router is on another network, so this router gets an address there. Use one that no other device has.'),
					{ show: () => !!joinAddr(inet()) });
				f.select('mask', _('Network size'), d.mask, MASKS.concat(MASKS.some(([ b ]) => b == d.mask) ? [] : [ [ d.mask, `/${d.mask}` ] ]),
					{ help: _('How many addresses the network has. 253 devices is plenty for a home.') });
				f.text('', E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [
					_('After applying, this page moves to the new address, and devices need to reconnect (unplug and replug the cable, or rejoin WiFi). If nobody opens the router at the new address in time, it goes back to the old one by itself.') ]) ]),
					{ show: (v) => v.address != c.lanIp || v.mask != c.lanBits });
				f.check('dhcp', _('DHCP server'), d.dhcp, _('Hand out addresses to devices automatically'), { toggle: true, icon: 'network', show: () => !gwOff(),
					help: _('Recommended. Turn it off only if another device on this network already hands out addresses.') });
				f.text(_('DHCP server'), _('Off: the main router hands out addresses (chosen in the Internet step).'), { show: () => gwOff() });
				const range = (v, a) => {
					if (!set.IP4.test(v)) return _('Enter a valid IPv4 address.');
					if (!inSubnet(v, a.address, +a.mask)) return _('This address is not on the network %s/%s.').format(a.address, a.mask);
					if (v == a.address) return _('This is the router\'s own address.');
					return null;
				};
				rows.start = f.input('start', _('First address'), d.start, { show: (v) => v.dhcp && !gwOff(), validate: range,
					help: _('The range of addresses devices get. Keep fixed addresses you assign by hand outside it.') });
				rows.end = f.input('end', _('Last address'), d.end, { show: (v) => v.dhcp && !gwOff(),
					validate: (v, a) => range(v, a) || (set.ip2n(v) < set.ip2n(a.start) ? _('The range ends before it starts.') : null) });

				rows.gw = f.input('gw', _('Default gateway'), d.gw, { show: gwAsk, placeholder: _('this router'),
					help: _('Where devices send their Internet traffic. Behind another router, use the main router\'s address, so the traffic does not take a detour through this one. Leave it empty for this router.'),
					validate: (v, a) => !v ? null : set.vIp(v) || (inSubnet(v, a.address, +a.mask) ? null : _('This address is not on the network %s/%s.').format(a.address, a.mask)) });

				/* a new network: move the range along with the same offsets */
				set.rangeFollows(f, [ rows.start, rows.end ], (v) => set.IP4.test(v.address) ? [ v.address, +v.mask ] : null);
			},
			/* shown again: follow an Internet step that changed meanwhile, but keep what was typed */
			enter: (f) => {
				const rows = this.localRows, v = f.values(), to = joinAddr(inet()), gw = gwDef();

				if (to != filled.address && (v.address == (filled.address || c.lanIp)))
					rows.address.set(to || c.lanIp);
				if (v.gw == filled.gw)
					rows.gw.set(gw);
				filled = { address: to, gw };
				f.changed();
			},
			stage: (v) => {
				if (v.address != c.lanIp || v.mask != c.lanBits) {
					set.put('network', 'lan', 'ipaddr', v.address);
					set.put('network', 'lan', 'netmask', set.bits2mask(+v.mask));
				}

				if (!this.dhcpSid || gwOff())
					return;

				const net = data.netOf(v.address, +v.mask);

				set.put('dhcp', this.dhcpSid, 'ignore', v.dhcp ? null : '1');
				if (gwAsk(v))
					stageGw(v.gw);

				if (v.dhcp && (v.start != c.dhcpStart || v.end != c.dhcpEnd || v.address != c.lanIp || v.mask != c.lanBits)) {
					const o = set.dhcpOpts(net, v.start, v.end);

					set.put('dhcp', this.dhcpSid, 'start', o.start);
					set.put('dhcp', this.dhcpSid, 'limit', o.limit);
				}
			},
			review: (v) => [
				v.address != c.lanIp || v.mask != c.lanBits ? [ _('Router address'), `${v.address}/${v.mask}` ] : null,
				!gwOff() && v.dhcp != c.dhcpOn ? [ _('DHCP server'), v.dhcp ? _('On') : _('Off') ] : null,
				!gwOff() && v.dhcp && (v.start != c.dhcpStart || v.end != c.dhcpEnd) ? [ _('Address range'), `${v.start} – ${v.end}` ] : null
			].filter(Boolean).concat(gwLine(gwAsk(v) ? v.gw : gwDef()))
		};

		const perf = {
			id: 'perf', icon: 'gauge', label: _('Performance'),
			title: _('Performance'),
			intro: _('These features let the router forward more traffic with less work. Flow offloading can stop per-device speed limits from applying.'),
			when: () => !!this.fwSid || !!this.brSid,
			defaults: () => ({ offload: c.offload, hwnat: c.hwnat, igmp: c.igmp, steering: c.steering }),
			build: (f, d) => {
				if (this.fwSid)
					f.check('offload', _('Flow offloading'), d.offload, _('Take a shortcut for established connections'), { toggle: true, icon: 'zap',
						help: _('Once the firewall has checked a connection, its packets skip the firewall rules and routing lookup. Lowers the processor load for Internet traffic.') });

				if (this.fwSid && this.hwOk)
					f.check('hwnat', _('Hardware NAT'), d.hwnat, _('Let the packet engine forward connections'), { toggle: true, icon: 'cpu',
						show: (v) => v.offload,
						help: _('The router\'s packet engine forwards Internet traffic in hardware, at full speed, without the processor.') });

				if (this.brSid)
					f.check('igmp', _('Multicast snooping'), d.igmp, _('Send multicast only where it is wanted (IGMP/MLD)'), { toggle: true, icon: 'tv',
						help: _('Streams sent to many devices at once, like IPTV, then go only to the ports and WiFi radios whose devices asked for them, instead of flooding every device.') });

				f.check('steering', _('Packet steering'), d.steering, _('Spread network work over the processor cores'), { toggle: true, icon: 'layers',
					help: _('Shares the work of receiving packets between the processor\'s cores instead of one doing it all.') });
			},
			stage: (v) => {
				const hw = !!(v.offload && v.hwnat && this.hwOk);

				if (this.fwSid && (!!v.offload != c.offload || hw != c.hwnat)) {
					set.put('firewall', this.fwSid, 'flow_offloading', v.offload ? '1' : '0');
					set.put('firewall', this.fwSid, 'flow_offloading_hw', hw ? '1' : null);
				}

				if (this.brSid && v.igmp != null && !!v.igmp != c.igmp) {
					set.put('network', this.brSid, 'igmp_snooping', v.igmp ? '1' : '0');
					if (v.igmp && uci.get('network', this.brSid, 'multicast_querier') == null)
						set.put('network', this.brSid, 'multicast_querier', '1');
				}

				if (!!v.steering != c.steering) {
					const sid = this.globalsSid || uci.add('network', 'globals', 'globals');
					set.put('network', sid, 'packet_steering', v.steering ? '1' : '0');
				}
			},
			review: (v) => {
				const hw = !!(v.offload && v.hwnat && this.hwOk);
				const sw = (x) => x ? _('On') : _('Off');

				return [
					this.fwSid && !!v.offload != c.offload ? [ _('Flow offloading'), sw(v.offload) ] : null,
					this.hwOk && hw != c.hwnat ? [ _('Hardware NAT'), sw(hw) ] : null,
					this.brSid && v.igmp != null && !!v.igmp != c.igmp ? [ _('Multicast snooping'), sw(v.igmp) ] : null,
					!!v.steering != c.steering ? [ _('Packet steering'), sw(v.steering) ] : null
				].filter(Boolean);
			}
		};

		const stDiff = (v) => !!v.st != c.stOn || (v.st && (v.interval != c.stInterval || v.hours != c.stHours || v.weekday != c.stWeekday || v.stime != c.stTime));
		const speed = {
			id: 'speedtest', icon: 'gauge', label: _('Speed test'),
			title: _('Speed test'),
			intro: _('The router can measure your Internet speed on a schedule and keep a history of it.'),
			when: () => !!this.sched,
			defaults: () => ({ st: c.stOn, interval: c.stInterval, hours: c.stHours, weekday: c.stWeekday, stime: c.stTime }),
			build: (f, d) => {
				f.check('st', _('Automatic speed test'), d.st, _('Measure the Internet speed on a schedule'), { toggle: true, icon: 'gauge',
					help: _('Builds a history of your connection\'s speed on the dashboard. Each test uses some of your data allowance.') });
				f.select('interval', _('Repeat'), d.interval, [ [ 'daily', _('Every day') ], [ 'weekly', _('Every week') ], [ 'hours', _('Every few hours') ] ], { show: (v) => v.st });
				f.select('weekday', _('Day'), d.weekday, speedtest.DAYS.map((x, i) => [ String(i), x ]), { show: (v) => v.st && v.interval == 'weekly' });
				f.input('stime', _('Time'), d.stime, { type: 'time', show: (v) => v.st && v.interval != 'hours',
					validate: data.vHHMM });
				/* the hours the router takes (get_schedule choices) */
				f.select('hours', _('Every'), d.hours, (this.sched.choices?.hours || [ 1, 2, 3, 4, 6, 8, 12 ]).map((h) => [ String(h), h == 1 ? _('hour') : _('%d hours').format(h) ]),
					{ show: (v) => v.st && v.interval == 'hours' });
			},
			stage: (v) => {
				if (stDiff(v))
					this.tasks.push(() => speedtest.setSchedule({ enabled: v.st, interval: v.interval, hours: v.hours, time: v.stime, weekday: v.weekday }));
			},
			review: (v) => stDiff(v) ? [ [ _('Speed test'), !v.st ? _('Off') : v.interval == 'hours' ? _('Every %s hours').format(v.hours) :
				v.interval == 'weekly' ? `${speedtest.DAYS[+v.weekday]} ${v.stime}` : _('Every day at %s').format(v.stime) ] ] : []
		};

		const fwds = uci.sections('firewall', 'redirect').filter((s) => s.enabled != '0').length;
		const security = {
			id: 'security', icon: 'shield', label: _('Security'),
			title: _('Security and privacy'),
			intro: _('The firewall already blocks every connection from the Internet that a device at home did not start. These options control what else can reach the router, and what your network looks up.'),
			defaults: () => ({ ssh: c.ssh, adblock: c.adblock, upnp: c.upnp, ping: c.ping }),
			build: (f, d) => {
				f.text(_('Firewall'), fwds ? _('On. %d port forward(s) let the Internet reach devices at home (Settings › Policy Engine).').format(fwds) :
					_('On. Nothing at home can be reached from the Internet.'));

				if (d.ssh != null)
					f.cards('ssh', _('SSH access'), d.ssh ? 'on' : 'off', [
						[ 'on', _('On'), _('From the local network only.'), 'square-terminal' ],
						[ 'off', _('Off'), _('No command-line access.'), 'lock' ]
					], {
						help: _('SSH is command-line access for advanced users (user root, with the administrator password). The firewall keeps it closed to the Internet. Turn it off if you never use it; this page keeps working.') });

				if (d.adblock != null)
					f.check('adblock', _('Ad blocking'), d.adblock, _('Block ads and trackers for every device'), { toggle: true, icon: 'ban',
						help: _('The router refuses to look up the names of known ad and tracking servers. Block lists are downloaded from the Internet. A few sites may not work; you can allow them under Settings.') });

				if (d.upnp != null)
					f.check('upnp', _('Automatic port opening'), d.upnp, _('Let devices open ports themselves (UPnP and NAT-PMP)'), { toggle: true, icon: 'plug',
						help: _('Some game consoles and calling apps work better with it. But any program on your network could then open a port to the Internet without asking, so it is off unless you need it.') });

				if (d.ping != null)
					f.check('ping', _('Ping'), d.ping, _('Answer pings from the Internet'), { toggle: true, icon: 'activity',
						help: _('Lets your provider and online tools check that your connection is up. Turning it off hides the router a little, but makes troubleshooting harder.') });
			},
			stage: (v) => {
				if (this.dbSid && v.ssh != null && (v.ssh == 'on') != c.ssh)
					set.put('dropbear', this.dbSid, 'enable', v.ssh == 'on' ? null : '0');
				if (v.adblock != null && !!v.adblock != c.adblock)
					set.put('adblock-fast', 'config', 'enabled', v.adblock ? '1' : '0');
				if (v.upnp != null && !!v.upnp != c.upnp)
					set.put('upnpd', 'config', 'enabled', v.upnp ? '1' : '0');
				if (this.pingSid && v.ping != null && !!v.ping != c.ping)
					set.put('firewall', this.pingSid, 'enabled', v.ping ? null : '0');
			},
			review: (v) => [
				v.ssh != null && (v.ssh == 'on') != c.ssh ? [ _('SSH access'), v.ssh == 'on' ? _('On, from the local network') : _('Off') ] : null,
				v.adblock != null && !!v.adblock != c.adblock ? [ _('Ad blocking'), v.adblock ? _('On') : _('Off') ] : null,
				v.upnp != null && !!v.upnp != c.upnp ? [ _('Automatic port opening'), v.upnp ? _('On') : _('Off') ] : null,
				v.ping != null && !!v.ping != c.ping ? [ _('Ping from the Internet'), v.ping ? _('Answered') : _('Ignored') ] : null
			].filter(Boolean)
		};

		/* online updates: how new versions arrive, and a first look */
		const auto = c.auto;
		const updates = {
			id: 'updates', icon: 'download', label: _('Updates'),
			title: _('Software updates'),
			intro: _('New versions of ZentraOS bring features and security fixes. They are downloaded only when they are installed, and your settings are kept.'),
			when: () => !!this.online,
			defaults: () => ({ auto }),
			build: (f, d) => {
				f.cards('auto', _('New versions'), d.auto, update.MODES);

				const found = E('p', { 'class': 'u-muted', 'role': 'status' });
				const look = async (ev) => {
					const b = ev.currentTarget;

					b.disabled = true;
					dom.content(found, _('Checking for updates…'));
					try {
						const s = await update.checkNow();

						dom.content(found, [ s.error ? _('Could not check. The router may not be online yet; it checks again after setup.')
							: s.available ? _('ZentraOS %s is available. After setup, use the Update button at the top to install it.').format(s.version)
							: _('ZentraOS %s is the newest version.').format(s.current) ]);
					}
					catch (e) {
						console.warn('update check', e);
						dom.content(found, _('The router did not answer. Try again.'));
					}
					b.disabled = false;
				};

				f.text(_('Installed: ZentraOS %s').format(this.online.current), E('div', {}, [
					E('button', { 'type': 'button', 'class': 'btn', 'click': look }, [ _('Check Now') ]), found ]));
			},
			stage: (v) => {
				if (v.auto != auto) {
					if (!uci.get('zentra-update', 'main'))
						uci.add('zentra-update', 'zentra-update', 'main');
					set.put('zentra-update', 'main', 'auto', v.auto);
				}
			},
			review: (v) => v.auto != auto ? [ [ _('Software updates'), update.MODES.find((m) => m[0] == v.auto)?.[1] ] ] : []
		};

		const review = { id: 'review', icon: 'list-checks', label: _('Review'), title: _('Review and apply'), review: () => [], stage: () => {} };
		return (this.first && this.noPw ? [ password, region ] : [ region, password ])
			.concat([ name, internet, wifi, local, perf, speed, security, updates, review ]);
	},

	/* ---- staging (no DOM) ---- */

	/* the new LAN address, or null when it stays */
	lanChange() {
		const v = this.val('local');

		return v && (v.address != this.cur.lanIp || v.mask != this.cur.lanBits) ? v.address : null;
	},

	/* behind another router, but this router's address (as chosen, else as it
	   is) is not on that router's network: the Internet would not work */
	lanOff() {
		const i = this.val('internet'), l = this.val('local'), c = this.cur;
		const ip = l?.address ?? c.lanIp;

		return i?.mode == 'gw' && c.lanStatic && (!inSubnet(i.gwaddr, ip, +(l?.mask ?? c.lanBits)) || i.gwaddr == ip);
	},

	/* stage every confirmed step and the done marker in uci (not saved) */
	stageAll() {
		this.tasks = [];

		for (const s of this.steps) {
			const v = this.val(s.id);

			if (v && s.stage)
				s.stage(v);
		}

		if (!uci.get('cortex', 'setup'))
			uci.add('cortex', 'setup', 'setup');

		set.put('cortex', 'setup', 'done', '1');
		set.put('cortex', 'setup', 'how', 'completed');
		/* the reloaded page knows the apply was confirmed (a rollback undoes it) */
		set.put('cortex', 'setup', 'stamp', this.stamp || null);
	},

	/* [ { step, kept, lines } ] for the review */
	summary() {
		return this.steps.filter((s) => s.id != 'review').map((s) => {
			const st = this.state[s.id];
			const v = this.val(s.id);

			return { step: s, kept: st.kept || !v, lines: v ? s.review(v) : [] };
		});
	},

	/* ---- the page ---- */

	render(r) {
		this.prepare(r);

		this.root = E('div', { 'class': 'u-set u-wiz-page' });

		let res = null;

		try { res = JSON.parse(sessionStorage.getItem(RESULT) || 'null'); sessionStorage.removeItem(RESULT); } catch (e) {}

		if (res && res.stamp && uci.get('cortex', 'setup', 'stamp') == res.stamp) {
			this.ready();
			return this.root;
		}

		if (res)
			this.notice = _('The settings were not applied: the router could not be reached to confirm them, so it went back to how it was. Check the steps and try again.');

		this.draw();
		return this.root;
	},

	draw() {
		const s = this.steps[this.idx];
		const st = this.state[s.id];
		const total = this.steps.length;

		st.visited = true;
		this.reach = Math.max(this.reach, this.idx);

		const rail = E('ol', { 'class': 'u-wiz-steps', 'aria-label': _('Setup steps') }, this.steps.map((x, i) => {
			const xs = this.state[x.id];
			const cls = i == this.idx ? 'cur' : i < this.idx || (xs.visited && i <= this.reach) ? 'done' : '';
			const reachable = i <= this.reach && !(this.pwRequired && i > this.steps.findIndex((y) => y.id == 'password'));

			return E('li', { 'class': cls }, [ E('button', { 'type': 'button', 'disabled': reachable && i != this.idx ? null : '',
				'aria-current': i == this.idx ? 'step' : null, 'click': () => this.go(i) }, [
				E('span', { 'class': 'u-wiz-dot', 'aria-hidden': 'true' }, [ data.icon(x.icon), cls == 'done' ? E('i', {}, [ data.icon('check') ]) : '' ]),
				E('span', {}, [ x.label ]),
				cls == 'done' && x.id != 'review' ? E('small', {}, [ xs.kept ? _('Default') : '' ]) : ''
			]) ]);
		}));
		const msg = E('span', { 'class': 'u-ebar-msg', 'role': 'status' });
		const body = s.id == 'review' ? this.reviewBody(msg) : this.stepBody(s);
		const pct = Math.round(this.idx / (total - 1) * 100);
		const back = E('button', { 'type': 'button', 'class': 'btn', 'disabled': this.idx ? null : '', 'click': () => this.go(this.idx - 1) }, [ _('Back') ]);
		const keep = s.id == 'review' || s.required ? '' : E('button', { 'type': 'button', 'class': 'btn', 'click': () => this.next(true, msg) },
			[ this.first ? _('Keep the default') : _('Keep as it is') ]);
		const next = s.id == 'review' ?
			E('button', { 'type': 'button', 'class': 'btn cbi-button-positive important', 'click': (ev) => this.apply(ev.currentTarget, msg) }, [ _('Apply settings') ]) :
			E('button', { 'type': 'button', 'class': 'btn cbi-button-positive important', 'click': () => this.next(false, msg) }, [ _('Next') ]);

		dom.content(this.root, E('div', { 'class': 'u-wiz' }, [
			E('aside', { 'class': 'u-wiz-side' }, [
				E('div', { 'class': 'u-wiz-brand' }, [ _('Router setup') ]),
				rail,
				E('button', { 'type': 'button', 'class': 'u-link u-wiz-skip', 'click': () => this.skip() }, [ _('Skip setup') ])
			]),
			E('section', { 'class': 'u-wiz-main', 'aria-labelledby': 'u-wiz-title' }, [
				E('div', { 'class': 'u-wiz-prog' }, [
					E('span', {}, [ _('Step %d of %d').format(this.idx + 1, total) ]),
					E('div', { 'class': 'u-wiz-bar', 'role': 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) },
						[ E('i', { 'style': `width:${pct}%` }) ]),
					E('button', { 'type': 'button', 'class': 'u-link u-wiz-skip-sm', 'click': () => this.skip() }, [ _('Skip setup') ])
				]),
				this.notice ? E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [ this.notice ]) ]) : '',
				E('div', { 'class': 'u-wiz-head' }, [
					E('span', { 'class': 'u-wiz-ic' }, [ data.icon(s.icon) ]),
					E('div', {}, [ E('h2', { 'id': 'u-wiz-title', 'tabindex': '-1' }, [ s.title ]), s.intro ? E('p', {}, [ s.intro ]) : '' ])
				]),
				E('div', { 'class': 'u-setup-editor u-wiz-body' }, [ body ]),
				E('div', { 'class': 'u-ebar u-wiz-actions' }, [ msg, back, keep, next ])
			])
		]));

		requestAnimationFrame(() => document.getElementById('u-wiz-title')?.focus({ preventScroll: false }));
	},

	stepBody(s) {
		const st = this.state[s.id];

		if (!st.form) {
			const f = new set.Form();

			s.build(f, s.defaults());
			st.form = f;
		}
		else {
			s.enter?.(st.form);
		}

		st.form.refresh();

		return st.form.node;
	},

	go(i) {
		if (i < 0 || i >= this.steps.length)
			return;

		this.notice = null;

		/* no way past the local step while this router is off the main router's network */
		const local = this.steps.findIndex((s) => s.id == 'local');

		if (local >= 0 && i > local && this.lanOff()) {
			i = local;
			this.notice = _('This router needs an address on the main router\'s network. Check it here, then select Next.');
		}

		this.idx = i;
		this.draw();
		window.scrollTo?.(0, 0);
	},

	async next(keep, msg) {
		const s = this.steps[this.idx];
		const st = this.state[s.id];
		const fail = (e) => { dom.content(msg, [ e?.message || String(e) ]); msg.className = 'u-ebar-msg u-bad'; };

		if (keep) {
			st.kept = true;
			return this.go(this.idx + 1);
		}

		if (!st.form.validate())
			return fail(new Error(_('Check the highlighted fields.')));

		const v = st.form.values();

		try {
			dom.content(msg, s.id == 'password' && v.pw ? _('Setting the password…') : '');
			msg.className = 'u-ebar-msg';
			await s.next?.(v);
		}
		catch (e) {
			return fail(e);
		}

		st.kept = false;
		st.values = v;

		/* the password is set now: the form must not set it twice */
		if (s.id == 'password' && v.pw) {
			st.values = { pw: '', pw2: '' };
			st.form = null;
		}

		this.go(this.idx + 1);
	},

	/* set.chip() takes one child: a fragment hands it the icon and the
	 * label as the chip's own children (its flex gap spaces them) */
	chipBody(kids) {
		const f = document.createDocumentFragment();

		dom.append(f, kids);

		return f;
	},

	reviewBody() {
		const rows = this.summary();
		const lan = this.lanChange();
		const changes = rows.reduce((n, r) => n + r.lines.length, 0);

		return E('div', { 'class': 'u-wiz-review' }, [
			E('div', { 'class': 'u-form' }, rows.map((r) => E('div', { 'class': 'u-wiz-rrow' }, [
				E('div', { 'class': 'u-wiz-rhead' }, [
					E('span', { 'class': 'u-wiz-ric' }, [ data.icon(r.step.icon) ]), E('strong', {}, [ r.step.label ]),
					set.chip(this.chipBody([ r.lines.length ? data.icon('circle-check') : '', r.lines.length ? _('Changes') : r.kept ? _('Default') : _('No changes') ]), r.lines.length ? '' : 'off'),
					E('button', { 'type': 'button', 'class': 'u-link', 'click': () => this.go(this.steps.indexOf(r.step)) }, [ _('Edit') ])
				]),
				r.lines.length ? E('dl', {}, [].concat(...r.lines.map(([ k, v ]) => [ E('dt', {}, [ k ]), E('dd', {}, [ v ]) ]))) : ''
			]))),
			set.info(lan ?
				_('The router\'s address changes to %s. After applying, this page follows it there and you sign in again. Reconnect devices (replug the cable, or rejoin WiFi) if they lose the connection. If nobody opens the router there in time, it goes back to the current settings by itself.').format(lan) :
				_('Applying takes about a minute and restarts the parts that changed, so devices may lose the connection for a moment. If this page cannot reach the router afterwards, for example because you are on WiFi and changed its name or password, rejoin within %d seconds, or the router goes back to the previous settings by itself.').format(L.env.apply_rollback || 90)),
			this.pendingBefore ? set.info(_('%d other unsaved change(s) from the Settings pages are applied together with these.').format(this.pendingBefore)) : '',
			changes ? '' : E('p', { 'class': 'u-muted' }, [ _('Nothing to change: applying just finishes setup.') ])
		]);
	},

	async apply(btn, msg) {
		btn.disabled = true;
		this.stamp = String(Date.now());
		dom.content(msg, _('Saving…'));
		msg.className = 'u-ebar-msg';

		try {
			this.stageAll();
			await uci.save();

			for (const t of this.tasks) {
				const r = await t();

				if (r && typeof r == 'object' && r.ok === false)
					throw new Error(r.error || _('The router refused a change.'));
			}

			await ui.changes.init();
		}
		catch (e) {
			btn.disabled = false;
			dom.content(msg, [ e?.message || String(e) ]);
			msg.className = 'u-ebar-msg u-bad';
			return;
		}

		try {
			sessionStorage.setItem(RESULT, JSON.stringify({ stamp: this.stamp }));
		}
		catch (e) {}

		dom.content(msg, '');

		/* false: cancelled or refused, and the user was told why */
		if (await ui.changes.apply(true) === false)
			btn.disabled = false;
	},

	skip() {
		const close = () => ui.hideModal();

		ui.showModal(_('Skip setup?'), [
			E('p', {}, [ _('The router keeps its current settings, and this guide will not open by itself again. You can run it any time from Settings › System › General.') ]),
			this.noPw && !this.pwDone ? E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [
				_('No administrator password is set: anyone on your network can change this router. Set one under Settings › System › Access.') ]) ]) : '',
			E('div', { 'class': 'button-row' }, [
				E('button', { 'type': 'button', 'class': 'btn', 'click': close }, [ _('Continue setup') ]),
				E('button', { 'type': 'button', 'class': 'btn cbi-button-negative important', 'click': () => {
					set.quiet(callDone('skipped'), null).then(() => { location.href = L.url('admin/dashboard'); });
				} }, [ _('Skip setup') ])
			])
		]);
	},

	/* key facts of the (staged or applied) configuration */
	readyFacts() {
		const host = uci.get('system', this.sysSid, 'hostname') || this.cur.hostname;
		const lan = uci.get('network', 'lan');
		const ip = (set.cidr(lan) || '').split('/')[0] || location.hostname;
		const nets = this.radios.map((d) => {
			const ap = this.apOf(d['.name']);

			return ap && !on(ap.disabled) && !on(uci.get('wireless', d['.name'], 'disabled')) ? `${ap.ssid} (${BAND[d.band] || d.band})` : null;
		}).filter(Boolean);
		const w = wan.wans()[0];
		const live = w ? this.live[w['.name']] : null;
		const gw = this.snap?.uplink;
		const inet = live?.up ? _('Connected (%s, %s)').format(data.netLabel(w['.name']), (live['ipv4-address'] || [])[0]?.address || '-') :
			w ? _('Not connected yet: check the cable to your modem, or the details from your provider.') :
			gw ? _('Through %s').format(gw.gateway) : _('Not set up');
		const kv = (k, v) => [ E('dt', {}, [ k ]), E('dd', {}, [ v ]) ];

		return E('dl', { 'class': 'u-wiz-facts' }, [].concat(
			kv(_('Router name'), host),
			kv(_('Address'), [ E('a', { 'href': `${location.protocol}//${ip}/` }, [ `${location.protocol}//${ip}/` ]), ` · ${host}.lan` ]),
			this.radios.length ? kv(_('WiFi'), nets.length ? nets.join(', ') : _('Off')) : [],
			inet ? kv(_('Internet'), inet) : [],
			kv(_('Administrator password'), this.st?.password_set || this.pwDone ? _('Set') : _('Not set'))
		));
	},

	/* the ready screen, after the apply was confirmed and the page reloaded */
	ready() {
		const nets = this.radios.map((d) => this.apOf(d['.name'])).filter((ap) => ap && !on(ap.disabled)).map((ap) => ap.ssid);
		const next = [
			nets.length ? _('Connect your phones and laptops to the WiFi network “%s” with the password you chose.').format(Array.from(new Set(nets)).join('” / “')) : null,
			[ _('Watch devices and traffic on the '), E('a', { 'href': L.url('admin/dashboard') }, [ _('Dashboard') ]), '.' ],
			[ _('Change anything later under '), E('a', { 'href': L.url('admin/settings') }, [ _('Settings') ]), _(', or run this guide again from Settings › System › General.') ]
		].filter(Boolean);

		dom.content(this.root, E('div', { 'class': 'u-wiz-ready' }, [
			E('span', { 'class': 'u-wiz-ok' }, [ data.icon('circle-check') ]),
			E('h2', { 'tabindex': '-1' }, [ _('Your network is ready') ]),
			E('p', { 'class': 'u-muted' }, [ _('All settings are applied. Here is what your network looks like now.') ]),
			this.readyFacts(),
			E('h3', {}, [ _('What to do next') ]),
			E('ul', { 'class': 'u-wiz-next' }, next.map((n) => E('li', {}, [].concat(n)))),
			E('div', { 'class': 'u-sact' }, [ E('a', { 'class': 'btn cbi-button-positive important', 'href': L.url('admin/dashboard') }, [ _('Go to the Dashboard') ]) ])
		]));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
