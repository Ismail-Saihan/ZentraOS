'use strict';
'require baseclass';
'require dom';
'require uci';
'require ui';
'require rpc';
'require cortex.data as data';
'require cortex.apply as safe';

/*
 * Building blocks for the Cortex settings pages (WiFi, Networks, Internet,
 * Security, System): bordered boxes, list tables, a two-column form with
 * validation and dependent rows, and the editor page with its action bar.
 * Editors only stage UCI changes; applying is safe apply (cortex/apply.js),
 * which goes back by itself when the router can no longer be reached.
 * Licensed to the public under the Apache License 2.0.
 */

const callFreqs = rpc.declare({ object: 'iwinfo', method: 'freqlist', params: [ 'device' ], expect: { 'results': [] } });
const callPowers = rpc.declare({ object: 'iwinfo', method: 'txpowerlist', params: [ 'device' ], expect: { 'results': [] } });
/* the interface dump, the radios and the built-in ports come from data.js
 * (data.ifaces(), radios(), ports()): one request per page load */
const callChanges = rpc.declare({ object: 'uci', method: 'changes', expect: { 'changes': {} } });
/* the setup wizard and Settings > System share these */
const callTimezones = rpc.declare({ object: 'luci', method: 'getTimezones', expect: { '': {} } });
const callCountries = rpc.declare({ object: 'iwinfo', method: 'countrylist', params: [ 'device' ], expect: { results: [] } });
const callSetPassword = rpc.declare({ object: 'luci', method: 'setPassword', params: [ 'username', 'password' ], expect: { result: false } });
const callReboot = rpc.declare({ object: 'system', method: 'reboot', expect: { result: 0 } });

/* the address helpers are data.js's */
const IP4 = data.IP4;
const ip2n = data.ip2n;
const n2ip = data.n2ip;
const v6expand = data.v6expand;

let nextHelpId = 0;

/*
 * Network protocols, one list each. Upstream connections (WAN_PROTO; a
 * static interface can be either), VPNs and tunnels are not local
 * networks. Unencrypted tunnels count as tunnels, not VPNs, for now.
 */
const WAN_PROTO = /^(dhcp|dhcpv6|pppoe|pppoa|3g|qmi|ncm|mbim|wwan|modemmanager|static)$/;
const VPN_PROTO = /^(wireguard|amneziawg|openvpn|l2tp|pptp|vpnc|openconnect|strongswan)$/;
const TUNNEL_PROTO = /^(6in4|6to4|6rd|dslite|map|gre|vxlan)$/;
const isLocalProto = (p) => p == 'static' || !(WAN_PROTO.test(p || '') || VPN_PROTO.test(p || '') || TUNNEL_PROTO.test(p || ''));

/* the connection types the Internet editors manage, and their short names */
const EDITABLE_PROTO = [ 'dhcp', 'static', 'pppoe' ];
const PROTO_LABEL = { dhcp: 'DHCP', static: _('Static IP'), pppoe: 'PPPoE', dhcpv6: 'DHCPv6' };

/* the option on a section a mode switch adds (the WiFi repeater's relay
 * interface) that lists the values it replaced,
 * so undoing it puts them back (cortex/repeater.js) */
const SAVED_OPT = 'cortex_saved';

/* the firewall zone of the Internet side; fw4 zone names are at most 11 characters */
const WAN_ZONE = 'wan';
const ZONE_NAME_MAX = 11;

const isWanZone = (z) => (typeof z == 'string' ? z : z?.name) == WAN_ZONE;
const zonesOf = (n) => uci.sections('firewall', 'zone').filter((z) => L.toArray(z.network).indexOf(n) >= 0);
/* the dhcp sections of network n: those with `option interface n`, and
   one named after n that has no interface option (networks.js removes
   that with the network, so every lookup sees the same sections) */
const dhcpsOf = (n) => uci.sections('dhcp', 'dhcp').filter((d) => (d.interface || d['.name']) == n);
const vIfName = (v) => /^[a-zA-Z0-9_]{1,15}$/.test(v || '') ? null : _('Use 1-15 letters, digits or underscores.');

/* dnsmasq's DHCP pool defaults (OpenWrt), what an empty option means */
/* DHCP options the pages edit: number -> dnsmasq's name */
const DHCP_OPT = { 3: 'router', 6: 'dns-server', 43: 'vendor-encap', 44: 'netbios-ns', 66: 'tftp-server', 67: 'bootfile-name' };
/* an entry of option n ("3,192.0.2.1", "option:router,..."; "3" alone: send none) */
const isDhcpOpt = (n, e) => new RegExp(`^(${n}|option:${DHCP_OPT[n]})(,|$)`).test(e);

const DHCP_DEFAULTS = { start: 100, limit: 150, leasetime: '12h' };

const VLAN_MIN = 1, VLAN_MAX = 4094;
/* WAN MTU: the TR-069 data model's bounds (g2425g-cwmp) */
const MTU_MIN = 576, MTU_MAX = 9000;
/* router admin password */
const ADMIN_PW_MIN = 8;

/* Wi-Fi security: the personal (passphrase) modes, the open ones, and an
 * "encryption" value without its +cipher suffix */
const PERSONAL_SEC = [ 'psk2', 'sae-mixed', 'sae' ];
const OPEN_ENC = [ 'none', 'owe' ];
const enc = (s) => String(s?.encryption || 'none').split('+')[0];
/* bytes of a string in UTF-8 (SSIDs and passphrases count bytes) */
const utf8len = (s) => new TextEncoder().encode(String(s ?? '')).length;
/* 64 hex digits are a raw PSK in these modes (hostapd wpa_psk) */
const RAW_PSK = [ 'psk', 'psk2', 'psk-mixed', 'sae-mixed' ];

/* the short name of each wireless "encryption" value, for every page that
 * shows one (Overview, WiFi, setup summary) */
const SEC_NAME = { psk: 'WPA', psk2: 'WPA2', 'psk-mixed': 'WPA/WPA2', sae: 'WPA3', 'sae-mixed': 'WPA2/WPA3', owe: _('Enhanced Open'), none: _('Open'),
	wpa: 'WPA Enterprise', wpa2: 'WPA2 Enterprise', wpa3: 'WPA3 Enterprise', 'wpa3-mixed': 'WPA2/WPA3 Enterprise' };

function quiet(p, fb) {
	return Promise.resolve(p).catch(() => fb);
}

/* weekdays as the schedules store them, '0' = Sunday; in the browser's words
   (2023-01-01 was a Sunday) */
const WEEKDAYS = [ 1, 2, 3, 4, 5, 6, 0 ].map((d) => [ String(d), new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2023, 0, 1 + d))) ]);

const Form = baseclass.extend({
	__init__(onchange) {
		this.rows = [];
		this.onchange = onchange;
		this.node = E('div', { 'class': 'u-form' });
	},

	/* f: { key, label, help, helpPopover, icon, show(values), validate(v, values), get(), set(v), ctl }
	   icon: a sprite icon name, drawn in a tile in front of the row */
	add(f, label) {
		const err = E('div', { 'class': 'u-ferr' });
		const hint = f.help && E('div', { 'class': 'u-fhelp' }, [].concat(f.help));
		const heading = E('div', { 'class': 'u-flabel' }, [ label || '' ]);
		const popover = hint && f.helpPopover && typeof label == 'string' && label && 'showPopover' in HTMLElement.prototype;
		if (popover) {
			const id = `u-field-help-${++nextHelpId}`;
			hint.id = id;
			hint.setAttribute('popover', 'auto');
			heading.appendChild(E('button', {
				'type': 'button', 'class': 'u-help-trigger', 'popovertarget': id,
				'aria-label': _('Help for %s').format(label)
			}, [ data.icon('info') ]));
			heading.appendChild(hint);
		}
		const ctl = E('div', { 'class': 'u-fctl' }, [ f.ctl, !popover && hint ? hint : '', err ]);

		f.err = err;
		f.row = f.icon ?
			E('div', { 'class': `u-frow u-frow-ic${f.cls ? ` ${f.cls}` : ''}` }, [
				E('span', { 'class': 'u-frow-icon' }, [ data.icon(f.icon) ]), E('div', { 'class': 'u-frow-main' }, [ heading, ctl ]) ]) :
			E('div', { 'class': `u-frow${f.cls ? ` ${f.cls}` : ''}` }, [ heading, ctl ]);
		f.init = JSON.stringify(f.get ? f.get() : null);
		this.rows.push(f);
		this.node.appendChild(f.row);

		return f;
	},

	changed() {
		this.refresh();
		this.onchange?.(this);
		this.node.dispatchEvent(new Event('cortex-form-change'));
	},

	input(key, label, val, o) {
		o = o || {};

		const i = E('input', { 'type': o.password ? 'password' : (o.type || 'text'), 'class': 'cbi-input-text', 'value': val ?? '',
			'aria-label': typeof label == 'string' && label ? label : null, 'placeholder': o.placeholder || '',
			'autocomplete': o.password ? 'new-password' : 'off', 'input': () => this.changed() });
		const ctl = o.password ? E('div', { 'class': 'u-pw' }, [ i, E('button', {
			'type': 'button', 'class': 'u-pw-reveal', 'aria-label': _('Show password'), 'aria-pressed': 'false',
			'click': (ev) => {
				const show = i.type === 'password';
				i.type = show ? 'text' : 'password';
				ev.currentTarget.setAttribute('aria-pressed', String(show));
				dom.content(ev.currentTarget, data.icon(show ? 'eye-off' : 'eye'));
			}
		}, [ data.icon('eye') ]) ]) : i;

		return this.add(Object.assign({ key, ctl, get: () => o.trim === false ? i.value : i.value.trim(), set: (v) => { i.value = v ?? ''; } }, o), label);
	},

	select(key, label, val, choices, o) {
		const s = E('select', { 'class': 'cbi-input-select', 'aria-label': typeof label == 'string' && label ? label : null,
			'change': () => this.changed() },
			choices.map(([ v, t ]) => E('option', { 'value': v, 'selected': String(v) == String(val ?? '') ? '' : null }, [ t ])));

		return this.add(Object.assign({ key, ctl: s, get: () => s.value }, o), label);
	},

	/* o.toggle: a switch at the end of the line instead of a checkbox in front */
	check(key, label, val, text, o) {
		const c = E('input', { 'type': 'checkbox', 'checked': val ? '' : null, 'change': () => this.changed() });
		const ctl = o?.toggle ?
			E('label', { 'class': 'u-fcheck u-ftoggle' }, [ E('span', {}, [ text || '' ]), (c.className = 'u-toggle', c.setAttribute('role', 'switch'), c) ]) :
			E('label', { 'class': 'u-fcheck' }, [ c, text ? E('span', {}, [ text ]) : '' ]);

		return this.add(Object.assign({ key, ctl, get: () => c.checked }, o), label);
	},

	/* checkboxes for several values: choices [[v, text, note]], val: [v...];
	   o.list: one row for each, for longer names with a note */
	multi(key, label, val, choices, o) {
		const boxes = choices.map(([ v, t, note ]) => [ v, E('input', { 'type': 'checkbox', 'checked': (val || []).indexOf(v) >= 0 ? '' : null, 'change': () => this.changed() }), t, note ]);

		return this.add(Object.assign({ key, ctl: E('div', { 'class': o?.list ? 'u-flist' : 'u-fradios', 'role': 'group', 'aria-label': label }, boxes.map(([ , c, t, note ]) => E('label', { 'class': 'u-fcheck' }, [ c, E('span', {}, [ t ]), note ? E('small', {}, [ note ]) : '' ]))),
			get: () => boxes.filter((b) => b[1].checked).map((b) => b[0]) }, o), label);
	},

	/* an ordered pick list (codec preference): choices [[v, text, note]];
	 * the ticked ones in val come first, in val's order, then the rest in
	 * choices order. Up/down move a row; the value is the ticked rows in
	 * the order shown. note: a short muted remark after the text. */
	order(key, label, val, choices, o) {
		const picked = (val || []).filter((v) => choices.some((c) => c[0] == v));
		const rest = choices.map((c) => c[0]).filter((v) => picked.indexOf(v) < 0);
		const byV = {};
		const list = E('ol', { 'class': 'u-forder', 'aria-label': label });
		const move = (li, dir) => {
			const to = dir < 0 ? li.previousElementSibling : li.nextElementSibling;

			if (!to) return;
			list.insertBefore(li, dir < 0 ? to : to.nextElementSibling);
			sync();
			li.querySelector(dir < 0 ? '.u-forder-up' : '.u-forder-dn')?.focus();
			this.changed();
		};
		/* no "up" on the first row, no "down" on the last */
		const sync = () => Array.prototype.forEach.call(list.children, (li, i, all) => {
			li.querySelector('.u-forder-up').hidden = i == 0;
			li.querySelector('.u-forder-dn').hidden = i == all.length - 1;
		});

		choices.forEach(([ v, t, note ]) => {
			const box = E('input', { 'type': 'checkbox', 'checked': picked.indexOf(v) >= 0 ? '' : null, 'change': () => this.changed() });
			const li = E('li', { 'data-v': v }, [
				E('label', { 'class': 'u-fcheck' }, [ box, E('span', {}, [ t ]), note ? E('span', { 'class': 'u-forder-note' }, [ note ]) : '' ]),
				E('span', { 'class': 'u-forder-btns' }, [
					E('button', { 'type': 'button', 'class': 'u-forder-up', 'aria-label': _('Move %s up').format(t), 'data-tip': _('Move up'),
						'click': (ev) => move(ev.currentTarget.closest('li'), -1) }, [ data.icon('chevron-up') ]),
					E('button', { 'type': 'button', 'class': 'u-forder-dn', 'aria-label': _('Move %s down').format(t), 'data-tip': _('Move down'),
						'click': (ev) => move(ev.currentTarget.closest('li'), 1) }, [ data.icon('chevron-down') ])
				])
			]);

			byV[v] = li;
		});
		picked.concat(rest).forEach((v) => list.appendChild(byV[v]));
		sync();

		return this.add(Object.assign({ key, ctl: list,
			get: () => Array.prototype.filter.call(list.children, (li) => li.querySelector('input').checked).map((li) => li.getAttribute('data-v')) }, o), label);
	},

	/* choices: [[v, text, disabled]] */
	radios(key, label, val, choices, o) {
		const name = `r${Math.random().toString(36).slice(2, 8)}`;
		const rs = choices.map(([ v, t, dis ]) => [ v, E('input', { 'type': 'radio', 'name': name, 'value': v, 'checked': String(v) == String(val) ? '' : null,
			'disabled': dis ? '' : null, 'change': () => this.changed() }), t ]);

		return this.add(Object.assign({ key, ctl: E('div', { 'class': 'u-fradios', 'role': 'radiogroup', 'aria-label': label }, rs.map(([ , r, t ]) => E('label', { 'class': `u-fcheck${r.disabled ? ' u-fdis' : ''}` }, [ r, E('span', {}, [ t ]) ]))),
			get: () => (rs.filter((r) => r[1].checked)[0] || [ '' ])[0] }, o), label);
	},

	/* choice cards: choices [[v, title, description, icon, disabled]]; one
	   radio group, so arrow keys and screen readers work as for radios */
	cards(key, label, val, choices, o) {
		const name = `c${Math.random().toString(36).slice(2, 8)}`;
		const rs = choices.map(([ v, title, desc, icon, dis ]) => {
			const r = E('input', { 'type': 'radio', 'name': name, 'value': v, 'checked': String(v) == String(val) ? '' : null,
				'disabled': dis ? '' : null, 'change': () => this.changed() });

			return [ v, r, E('label', { 'class': `u-choice${dis ? ' u-fdis' : ''}` }, [ r,
				icon ? E('span', { 'class': 'u-choice-ic' }, [ data.icon(icon) ]) : '',
				E('span', { 'class': 'u-choice-txt' }, [ E('strong', {}, [ title ]), desc ? E('span', {}, [ desc ]) : '' ]),
				E('span', { 'class': 'u-choice-tick' }, [ data.icon('check') ]) ]) ];
		});

		return this.add(Object.assign({ key, ctl: E('div', { 'class': 'u-choices', 'role': 'radiogroup', 'aria-label': typeof label == 'string' ? label : null }, rs.map((r) => r[2])),
			get: () => (rs.filter((r) => r[1].checked)[0] || [ '' ])[0] }, o), label);
	},

	/* segmented chips (channel width) */
	chips(key, label, val, choices, o) {
		let cur = String(val);
		const take = (index) => {
			cur = String(choices[index][0]);
			buttons.forEach((button, i) => {
				button.setAttribute('aria-checked', String(i === index));
				button.tabIndex = i === index ? 0 : -1;
			});
			buttons[index].focus();
			this.changed();
		};
		const active = choices.findIndex(([ v ]) => String(v) === cur);
		const buttons = choices.map(([ , text ], index) => E('button', { 'type': 'button', 'role': 'radio',
			'aria-checked': String(index === active), 'tabindex': index === Math.max(active, 0) ? 0 : -1,
			'click': () => take(index), 'keydown': (ev) => {
				const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key];
				if (move) {
					ev.preventDefault();
					take((index + move + choices.length) % choices.length);
				}
			}
		}, [ text ]));
		const box = E('div', { 'class': 'u-chips', 'role': 'radiogroup', 'aria-label': label }, buttons);

		return this.add(Object.assign({ key, ctl: box, get: () => cur }, o), label);
	},

	/* static content row */
	text(label, node, o) {
		return this.add(Object.assign({ ctl: E('div', { 'class': 'u-fstatic' }, [ node ]) }, o), label);
	},

	head(title, o) {
		const h = E('div', { 'class': 'u-fhead' }, [ title ]);

		this.node.appendChild(h);
		this.rows.push(Object.assign({ row: h }, o));

		return h;
	},

	/* "Advanced" switch: rows added after it with { adv: true } follow it */
	fold(title) {
		this.advOpen = false;

		this.foldButton = E('button', { 'type': 'button', 'class': 'u-fold', 'aria-expanded': 'false', 'click': () => {
			this.advOpen = !this.advOpen;
			this.refresh();
		} }, [ title || _('Advanced'), data.icon('chevron-down') ]);

		this.node.appendChild(E('div', { 'class': 'u-frow u-frow-fold' }, [ E('div', { 'class': 'u-flabel' }), this.foldButton ]));
	},

	values() {
		const v = {};

		this.rows.forEach((f) => { if (f.key && f.get) v[f.key] = f.get(); });

		return v;
	},

	refresh() {
		const v = this.values();
		this.foldButton?.setAttribute('aria-expanded', String(this.advOpen));

		this.rows.forEach((f) => {
			const on = (!f.show || f.show(v)) && (!f.adv || this.advOpen);

			f.row.hidden = !on;
			f.off = !(!f.show || f.show(v));
		});
	},

	dirty() {
		return this.rows.some((f) => f.key && f.get && JSON.stringify(f.get()) != f.init);
	},

	markClean(values) {
		this.rows.forEach((f) => {
			if (f.key && f.get)
				f.init = JSON.stringify(values[f.key]);
		});
	},

	/* Marks invalid rows; returns true when all visible rows are valid. */
	validate() {
		const v = this.values();
		let ok = true;

		this.rows.forEach((f) => {
			const msg = (!f.off && f.validate) ? f.validate(v[f.key], v) : null;

			if (!f.err)
				return;

			dom.content(f.err, [ msg || '' ]);
			f.row.classList.toggle('u-invalid', !!msg);

			if (msg && ok && f.adv && !this.advOpen) {
				this.advOpen = true;
				this.refresh();
			}

			ok = ok && !msg;
		});

		if (!ok)
			this.node.querySelector('.u-invalid')?.scrollIntoView({ block: 'center', behavior: 'smooth' });

		return ok;
	}
});

const staged = async () => {
	await ui.changes.init();
	const n = Object.values(ui.changes.changes || {}).reduce((a, l) => a + (l?.length || 0), 0);
	document.dispatchEvent(new CustomEvent('cortex-toast', { detail: n ? _('Saved. Confirm it under Unsaved Changes to use it.') : _('No changes to apply') }));
};

return baseclass.extend({
	Form: Form,
	WEEKDAYS,
	IP4: IP4,
	isIp6: data.isIp6,
	isIp: data.isIp,
	HOST: data.HOSTNAME,
	ip2n: ip2n,
	v6expand: v6expand,
	n2ip: n2ip,
	splitList: data.splitList,
	isMainTable: data.isMainTable,
	quiet: quiet,
	SEC_NAME: SEC_NAME,

	WAN_PROTO, VPN_PROTO, TUNNEL_PROTO, isLocalProto, EDITABLE_PROTO, PROTO_LABEL,
	WAN_ZONE, ZONE_NAME_MAX, SAVED_OPT, DHCP_DEFAULTS, VLAN_MIN, VLAN_MAX, MTU_MIN, MTU_MAX, ADMIN_PW_MIN,
	PERSONAL_SEC, OPEN_ENC, enc, utf8len,
	personal: (e) => PERSONAL_SEC.indexOf(e) >= 0,
	isOpen: (e) => OPEN_ENC.indexOf(e) >= 0,

	/* WiFi name: 1-32 bytes */
	vSSID: (v) => v && utf8len(v) <= 32 ? null : _('Enter a WiFi name of 1–32 bytes.'),
	/* passphrase: 8-63 bytes, or 64 hex digits where that is a raw PSK */
	vPSK: (v, e) => (RAW_PSK.indexOf(e) >= 0 && /^[a-fA-F0-9]{64}$/.test(v || '')) || (utf8len(v) >= 8 && utf8len(v) <= 63) ? null :
		_('Enter a password of 8–63 bytes.'),
	vVlan: (v) => /^[0-9]+$/.test(String(v ?? '')) && +v >= VLAN_MIN && +v <= VLAN_MAX ? null : _('Enter a VLAN ID from %d to %d.').format(VLAN_MIN, VLAN_MAX),
	vMtu: (v) => !v || (/^[0-9]+$/.test(v) && +v >= MTU_MIN && +v <= MTU_MAX) ? null : _('Enter %d-%d.').format(MTU_MIN, MTU_MAX),
	vAdminPw: (v) => String(v ?? '').length >= ADMIN_PW_MIN ? null : _('Use at least %d characters.').format(ADMIN_PW_MIN),
	vHost: (v, opt) => (opt && !v) || data.HOSTNAME.test(v || '') ? null : _('Letters, digits and hyphens (not at the start or end), up to 63 characters.'),
	/* an ISO 3166 country code; empty is fine unless required */
	vCountry: (v, req) => (!v && !req) || /^[A-Z]{2}$/.test(v || '') ? null : _('Use a two-letter code, e.g. DE.'),

	/* set.css and app.css: resolves once both have loaded (or failed) */
	useStyles() {
		return Promise.all([ data.loadCss('set'), data.useStyles() ]);
	},

	/* luci getTimezones, iwinfo's country list (asked of each radio in
	 * turn: one may list nothing), the admin password and reboot */
	timezones: () => quiet(callTimezones(), {}),
	countries() {
		return quiet(uci.load('wireless'), null).then(() => {
			const radios = uci.sections('wireless', 'wifi-device').map((d) => d['.name']);
			const next = (i) => i >= radios.length ? Promise.resolve([]) :
				quiet(callCountries(radios[i]), []).then((l) => l?.length ? l : next(i + 1));

			return next(0);
		}).then((l) => (l || []).filter((c) => c?.iso3166 && c.iso3166 != '00'));
	},
	/* countries() -> select choices [ code, 'Name (CC)' ] */
	countryChoices: (list) => (list || []).map((x) => [ x.iso3166, `${x.country} (${x.iso3166})` ]),
	setPassword: (user, pw) => callSetPassword(user, pw),
	reboot: () => callReboot(),

	/* data.loadOpt(): optional UCI configs, loaded together */
	loadOpt: (names) => data.loadOpt(names),

	ifaces: () => data.ifaces(),
	leases: () => data.leases(),
	radios: () => data.radios(),
	freqs: (dev) => quiet(callFreqs(dev), []),
	powers: (dev) => quiet(callPowers(dev), []),
	ports: () => data.ports(),

	/* netmask "255.255.255.0" <-> prefix 24 */
	mask2bits(m) {
		const n = ip2n(m);

		return (n == null) ? (/^\d+$/.test(m) ? +m : null) : n.toString(2).replace(/0+$/, '').length;
	},

	bits2mask: (b) => n2ip(b ? (0xffffffff << (32 - b)) >>> 0 : 0),

	/* "a.b.c.d/nn" from an interface's ipaddr/netmask (either style) */
	cidr(s) {
		const ip = L.toArray(s?.ipaddr)[0];

		if (!ip) return null;
		if (ip.indexOf('/') > 0) return ip;

		return `${ip}/${this.mask2bits(s.netmask || '255.255.255.0') ?? 24}`;
	},

	vCidr(v) {
		const m = /^([\d.]+)\/(\d+)$/.exec(v || '');

		return (m && IP4.test(m[1]) && +m[2] >= 8 && +m[2] <= 30) ? null : _('Enter an address with prefix length, e.g. 192.168.10.1/24.');
	},

	vIp: (v, req) => (!v && !req) || IP4.test(v) ? null : _('Enter a valid IPv4 address.'),
	vPort: (v, req) => (!v && !req) || /^\d{1,5}(-\d{1,5})?$/.test(v) && v.split('-').every((p) => +p >= 1 && +p <= 65535) ? null : _('Enter a port or range (1-65535).'),
	vName: vIfName,
	/* a new network's name: vName() and not taken yet */
	vNewNet: (v) => vIfName(v) || (uci.get('network', v) ? _('This name is already in use.') : null),
	/* a network interface name (Linux IFNAMSIZ: 15) */
	vIfName: vIfName,

	/* Bordered box with an optional heading, collapse chevron and link row. */
	box(title, icon, body, links, id) {
		const shut = id && !!data.store(`cortex.box.${id}`);
		const node = E('section', { 'class': `u-sbox${shut ? ' shut' : ''}` });
		const content = E('div', { 'class': 'u-sbox-inner', 'inert': shut ? '' : null }, [].concat(body, [ this.links(links) ]));

		if (title)
			node.appendChild(E('div', { 'class': 'u-sbox-h' }, [
				icon ? data.icon(icon) : '', E('span', {}, [ title ]),
				id ? E('button', { 'type': 'button', 'class': 'u-sbox-fold', 'aria-label': shut ? _('Expand') : _('Collapse'),
					'aria-expanded': String(!shut), 'click': (ev) => {
					const s = node.classList.toggle('shut');
					content.inert = s;
					ev.currentTarget.setAttribute('aria-expanded', String(!s));
					ev.currentTarget.setAttribute('aria-label', s ? _('Expand') : _('Collapse'));
					data.store(`cortex.box.${id}`, s);
				} }, [ data.icon('chevron-up') ]) : ''
			]));

		node.appendChild(E('div', { 'class': 'u-sbox-b' }, [ content ]));

		return node;
	},

	/* "Create New | Manage" */
	links(items) {
		items = (items || []).filter(Boolean);

		return items.length ? E('div', { 'class': 'u-slinks' }, items.map(([ t, fn ]) => typeof fn == 'string' ?
			E('a', { 'href': fn }, [ t ]) : E('button', { 'type': 'button', 'class': 'u-link', 'click': fn }, [ t ]))) : '';
	},

	/* cols: [[title, fn(row) -> node|string, cls]], onclick(row).
	   On a phone set.css shows each row as a card: the first column that is
	   not a switch or a pair of move buttons is its heading (u-lead), the
	   others read "data-label: value"; empty ones (u-nil) are left out. */
	table(cols, rows, onclick, empty) {
		if (!rows.length && empty)
			return E('div', { 'class': 'u-sempty' }, [ empty ]);

		/* "On" beside a Name column is a switch (Settings > Lights has another "On") */
		const sw = (t) => t == _('On') && cols.some((x) => x[0] == _('Name'));
		const lead = cols.findIndex(([ t, , c ]) => c != 'u-mvc' && !sw(t));
		const cell = (r, [ t, fn, c ], i) => {
			const v = fn(r) ?? '-';
			const kind = i == lead ? 'u-lead' : sw(t) ? 'u-corner' : v === '-' || v === '' ? 'u-nil' : null;

			return E('td', { 'class': [ c, kind ].filter(Boolean).join(' ') || null, 'data-label': t || null }, [ v ]);
		};
		/* no column titles: a list of facts, name beside value */
		const facts = cols.every(([ t ]) => !t);

		return E('div', { 'class': 'u-stbl-wrap' }, E('table', { 'class': facts ? 'u-stbl u-facts' : 'u-stbl' }, [
			E('thead', {}, E('tr', {}, cols.map(([ t, , c ]) => E('th', { 'class': c || null }, [ t ])))),
			E('tbody', {}, rows.map((r) => E('tr', { 'class': onclick ? 'u-click' : null, 'tabindex': onclick ? 0 : null,
				'click': onclick ? () => onclick(r) : null,
				'keydown': onclick ? (ev) => { if (ev.key == 'Enter') onclick(r); } : null
			}, cols.map((col, i) => cell(r, col, i)))))
		]));
	},

	chip: data.chip,

	status(on, txt) {
		return E('span', { 'class': 'u-stat' }, [ E('span', { 'class': `u-dot${on ? ' ok' : ''}` }), txt || (on ? _('Enabled') : _('Disabled')) ]);
	},

	/*
	 * Editor page: back link, title, form and the action bar.
	 * o: { back, title, form, creating, setup, saveLabel, save() -> promise (stages UCI), remove() }
	 * o.untilDirty: a new form shows no action until something is entered
	 */
	editor(o) {
		const msg = E('span', { 'class': 'u-ebar-msg', 'role': 'status' });
		const fail = (e) => { dom.content(msg, [ e?.message || String(e) ]); msg.className = 'u-ebar-msg u-bad'; };
		let saving = false;
		let creating = !!o.creating;
		const isPending = () => creating || o.form.dirty();
		/* The bar stays empty while an existing form is untouched and offers
		   Cancel and Save once it differs. A new form offers its primary
		   action at once (o.untilDirty: once edited). */
		const syncActions = () => {
			const dirty = o.form.dirty();
			o.form.node.inert = saving;
			for (const button of [ cancel, headerBack, remove ]) {
				if (button)
					button.disabled = saving;
			}
			for (const [ b, on ] of [ [ cancel, dirty && !creating ], [ save, creating && !o.untilDirty || dirty ] ]) {
				const focused = document.activeElement === b;
				b.hidden = !on;
				b.disabled = saving;
				if (b.hidden && focused)
					headerBack?.focus();
			}
			bar.hidden = cancel.hidden && save.hidden && !msg.firstChild;
		};
		const stage = async (operation) => {
		if (saving)
			return;

			saving = true;
			syncActions();
			try {
				await operation();
			}
			catch (e) {
				fail(e);
			}
			finally {
				saving = false;
				syncActions();
			}
		};
		const refreshChanges = async (leaving) => {
			try {
				await staged();
				return true;
			}
		catch {
				const notice = _('Changes were staged. Reload this page to refresh Unsaved Changes before applying.');
				if (leaving)
					ui.addNotification(null, E('p', {}, [ notice ]), 'warning');
				else
					fail(new Error(notice));
				return false;
			}
		};
		const submit = () => {
			if (saving || !isPending())
				return;
			if (!o.form.validate()) {
				fail(new Error(_('Check the highlighted fields.')));
				return;
			}

			const values = o.form.values();
			return stage(async () => {
				await o.save(values);
				await uci.save();
				const leave = o.saved || (creating ? o.back : null);
				creating = false;
				o.form.markClean(values);

				await refreshChanges(!!leave);
				leave?.();
			});
		};
		const cancel = E('button', { 'type': 'button', 'class': 'btn', 'click': o.back }, [ o.flat ? _('Reset') : _('Cancel') ]);
		const headerBack = o.flat ? null : E('button', { 'type': 'button', 'class': 'u-back', 'click': o.back, 'aria-label': _('Back') }, [ data.icon('chevron-left') ]);
		const save = E('button', { 'type': 'button', 'class': 'btn cbi-button-positive important', 'click': submit }, [ o.saveLabel || _('Save') ]);
		const bar = E('div', { 'class': 'u-ebar' }, [ msg, cancel, save ]);
		const remove = o.remove ? E('button', { 'type': 'button', 'class': 'u-link u-bad', 'click': () => {
			ui.showModal([ o.removeLabel || _('Remove') ], [
				E('p', {}, [ o.removeText || _('Remove this entry?') ]),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
					E('button', { 'class': 'btn cbi-button-negative important', 'click': () => {
						ui.hideModal();
						return stage(async () => {
							await o.remove();
							await uci.save();
							await refreshChanges(true);
							o.back();
						});
					} }, [ o.removeLabel || _('Remove') ])
				])
			]);
		} }, [ o.removeLabel || _('Remove') ]) : null;

		o.form.refresh();
		o.form.node.addEventListener('cortex-form-change', syncActions);
		syncActions();

		return E('div', { 'class': o.setup ? 'u-editor u-setup-editor' : 'u-editor' }, [
			o.title ? E('div', { 'class': 'u-ehead' }, [
				headerBack || '',
				E('h2', {}, [ o.title ])
			]) : '',
			o.note ? E('div', { 'class': 'u-sinfo' }, [ data.icon('info'), E('span', {}, [ o.note ]) ]) : '',
			o.form.node,
			remove ? E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }), remove ]) : '',
			bar
		]);
	},

	/* Network roles, shared by the overview and the editors (firewall
	 * and dhcp must be loaded). */
	zonesOf: zonesOf,
	zoneOf: (n) => zonesOf(n)[0],
	dhcpsOf: dhcpsOf,
	dhcpOf: (n) => dhcpsOf(n)[0],
	/* does DHCP section d give out IPv4 addresses? */
	dhcpOn: (d) => !!d && d.ignore != '1' && d.dhcpv4 != 'disabled',
	wanZone: () => uci.sections('firewall', 'zone').filter((z) => z.name == WAN_ZONE)[0],
	isWanZone: isWanZone,

	/* the local networks: not upstream, VPN or tunnel, not in the wan zone,
	   not a repeater's relay bridge (data.RELAY_PROTO: it has no address) */
	lans() {
		return uci.sections('network', 'interface').filter((s) => s['.name'] != 'loopback' &&
			isLocalProto(s.proto) && s.proto != data.RELAY_PROTO && !isWanZone(zonesOf(s['.name'])[0]));
	},

	/* the Internet connections: wan-zone interfaces with an upstream protocol */
	wans() {
		const zn = L.toArray(this.wanZone()?.network);

		return uci.sections('network', 'interface').filter((s) => zn.indexOf(s['.name']) >= 0 && WAN_PROTO.test(s.proto || ''));
	},

	/* "lan" + the taken names (a Set, an array, or else uci network) -> the
	   first free "lan0", "lan1", ... from start (default 0) */
	nextIfName(prefix, taken, start) {
		const has = (n) => taken ? (taken.has ? taken.has(n) : taken.indexOf(n) >= 0) : !!uci.get('network', n);

		for (let i = start ?? 0; ; i++)
			if (!has(`${prefix}${i}`))
				return `${prefix}${i}`;
	},

	/* DHCP pool of a dhcp section on the network number net:
	 * { first, size, last }. An unset or empty option uses DHCP_DEFAULTS;
	 * a set one is kept, '0' too, as dnsmasq's `config_get start ... 100` does */
	dhcpPool(net, d) {
		const opt = (v, def) => v == null || v === '' || isNaN(+v) ? def : +v;
		const first = net + opt(d?.start, DHCP_DEFAULTS.start), size = opt(d?.limit, DHCP_DEFAULTS.limit);

		return { first, size, last: first + size - 1 };
	},

	isDhcpOpt,

	/* the first value of DHCP option n in a dhcp section, its arguments joined with j ('' when unset) */
	dhcpOpt: (d, n, j) => L.toArray(d?.dhcp_option).filter((e) => isDhcpOpt(n, e)).map((e) => e.split(',').slice(1).join(j || ','))[0] || '',

	/* replace the DHCP options in vals ({ number: value, '' removes }); every other entry stays as it is */
	putDhcpOpt(sid, vals) {
		const ns = Object.keys(vals);

		if (ns.length)
			this.put('dhcp', sid, 'dhcp_option', L.toArray(uci.get('dhcp', sid, 'dhcp_option')).filter((e) => !ns.some((n) => isDhcpOpt(n, e)))
				.concat(ns.filter((n) => vals[n]).map((n) => `${n},${vals[n]}`)));
	},

	/* an address at the same place in another subnet ([ ip, bits ] each), at most
	   its last usable one; an address outside the old subnet stays */
	moveIp(ip, from, to) {
		if (!IP4.test(ip) || !data.inCidr(ip, from.join('/')))
			return ip;

		return n2ip(data.netOf(to[0], +to[1]) + Math.min(ip2n(ip) - data.netOf(from[0], +from[1]), 2 ** (32 - to[1]) - 2));
	},

	/* does address ip of subnet from keep its place in subnet to? (outside from: nothing to keep) */
	fitsIn: (ip, from, to) => !data.inCidr(ip, from.join('/')) || ip2n(ip) - data.netOf(from[0], +from[1]) < 2 ** (32 - to[1]) - 1,

	/* a DHCP range [ first, last ] moved to another subnet, its end cut to fit;
	   one that starts too high for it becomes the upper three quarters of it */
	moveRange(range, from, to) {
		if (!IP4.test(range[0]) || this.fitsIn(range[0], from, to))
			return range.map((ip) => this.moveIp(ip, from, to));

		const net = data.netOf(to[0], +to[1]), size = 2 ** (32 - to[1]);

		return range.map((ip, i) => ip && n2ip(net + (i ? size - 2 : size / 4)));
	},

	/* the form's DHCP range (its two rows) moves along when the subnet changes;
	   subnet(values) -> [ ip, bits ], or null while it is not a valid one */
	rangeFollows(f, rows, subnet) {
		let last = subnet(f.values());

		f.node.addEventListener('cortex-form-change', () => {
			const now = subnet(f.values());

			if (!now || now.join('/') == last?.join('/'))
				return;
			if (last)
				this.moveRange(rows.map((r) => r.get()), last, now).forEach((ip, i) => rows[i].set(ip));
			last = now;
		});
	},

	/*
	 * What names an address of a network that moves from one subnet to another
	 * ([ ip, bits ] each, ip: the router's): fixed addresses, local DNS names
	 * and port forwards keep their place in it. Returns the addresses that
	 * have no place there; with those nothing is staged.
	 */
	stageSubnetMove(from, to) {
		const move = (ip) => ip == from[0] ? to[0] : this.moveIp(ip, from, to);
		const refs = [ [ 'dhcp', 'host', 'ip' ], [ 'dhcp', 'domain', 'ip' ], [ 'firewall', 'redirect', 'dest_ip' ], [ 'firewall', 'redirect', 'src_dip' ] ]
			.flatMap(([ c, t, o ]) => uci.sections(c, t).map((s) => [ c, s['.name'], o, s[o] ]))
			.filter((x) => L.toArray(x[3]).some((ip) => IP4.test(ip) && data.inCidr(ip, from.join('/'))));
		const lost = refs.flatMap((x) => L.toArray(x[3])).filter((ip) => IP4.test(ip) && ip != from[0] && !this.fitsIn(ip, from, to));

		if (!lost.length)
			refs.forEach(([ c, sid, o, v ]) => this.put(c, sid, o, Array.isArray(v) ? v.map(move) : move(v)));

		return lost;
	},

	/* first/last address -> dnsmasq's start and limit options (strings) */
	dhcpOpts(net, startIp, endIp) {
		const a = ip2n(startIp), b = ip2n(endIp);

		return { start: a != null ? String(a - net) : String(DHCP_DEFAULTS.start),
			limit: a != null && b != null ? String(b - a + 1) : String(DHCP_DEFAULTS.limit) };
	},

	/* "192.168.1.0/24" for a static interface */
	subnet(s) {
		const m = /^([\d.]+)\/(\d+)$/.exec(this.cidr(s) || '');

		if (!m) return null;

		const b = +m[2];

		return `${n2ip(b ? (ip2n(m[1]) & ((0xffffffff << (32 - b)) >>> 0)) >>> 0 : 0)}/${b}`;
	},

	/* a file to choose or drop: text(string, file name) gets its contents, fail(message) what went wrong */
	filePick(accept, label, max, text, fail) {
		const name = E('span', {}, [ _('Choose a file, or drop it here') ]);
		const take = (x) => {
			if (!x) return;
			if (x.size > max) return fail(_('This file is too large.'));
			x.text().then((t) => text(t, x.name)).then(() => { name.textContent = x.name; }).catch((e) => { i.value = ''; fail(e.message); });
		};
		const i = E('input', { 'type': 'file', 'accept': accept, 'aria-label': label, 'change': () => take(i.files?.[0]) });
		const over = (on) => (ev) => { ev.preventDefault(); box.classList.toggle('over', on); };
		const box = E('label', { 'class': 'u-ffile', 'dragover': over(true), 'dragleave': over(false),
			'drop': (ev) => { over(false)(ev); take(ev.dataTransfer?.files?.[0]); } }, [ i, data.icon('upload'), name ]);

		return box;
	},

	/* the fields of an on/off schedule in form f: ticked by v[key], then <key>_days, <key>_off, <key>_on */
	timesForm(f, key, t, o) {
		const show = (v) => v[key] && (!o.show || o.show(v));

		f.check(key, _('Schedule'), t.on, o.text, { help: o.help, show: o.show });
		f.multi(`${key}_days`, _('Days'), t.days ? L.toArray(t.days) : WEEKDAYS.map((d) => d[0]), WEEKDAYS, { show, validate: (v) => v.length ? null : _('Choose at least one day.') });
		f.input(`${key}_off`, _('Off At'), t.offAt || '', { type: 'time', show, validate: data.vHHMM });
		f.input(`${key}_on`, _('On At'), t.onAt || '', { type: 'time', show, validate: (v, a) => data.vHHMM(v) || (v == a[`${key}_off`] ? _('Choose a different time than Off At.') : null),
			help: _('Earlier than Off At means the next morning. Times follow the router\'s time zone.') });
	},

	/* uci.set/unset that only records a change when the value differs */
	put(conf, sid, opt, val) {
		const cur = uci.get(conf, sid, opt);
		const empty = val == null || val === '' || (Array.isArray(val) && !val.length);

		if (empty)
			return cur != null ? uci.unset(conf, sid, opt) : null;

		if (cur != null && L.toArray(cur).join('\n') === L.toArray(val).join('\n') && Array.isArray(cur) == Array.isArray(val))
			return null;

		if (cur != null && !Array.isArray(cur) && Array.isArray(val) && val.length == 1 && cur === val[0])
			return null;

		uci.set(conf, sid, opt, val);
	},

	info(text) {
		return E('div', { 'class': 'u-sinfo' }, [ data.icon('info'), E('span', {}, [ text ]) ]);
	},

	/* after uci.save(): show what waits under Unsaved Changes. Nothing is
	   applied until the person confirms it there. */
	staged,

	/* the address rules of safe apply, for the forms: null, or what is wrong */
	checkAddress: (cidr, others) => safe.checkAddress(cidr, others),
	neighbours: (n, ifaces) => safe.neighbours(n, ifaces),

	/* Pending UCI changes for these configs, as a count. */
	pending(configs) {
		return quiet(callChanges(), {}).then((c) => (configs || Object.keys(c)).reduce((n, k) => n + (c[k] || []).length, 0));
	}
});
