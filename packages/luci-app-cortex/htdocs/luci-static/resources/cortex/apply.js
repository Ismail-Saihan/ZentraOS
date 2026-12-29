'use strict';
'require baseclass';
'require dom';
'require rpc';
'require uci';
'require ui';
'require cortex.data as data';

/*
 * Safe apply, the browser's side. The router (zentra.net, cortex.safeapply)
 * keeps the old settings and puts them back by itself unless the change is
 * confirmed. Here: say what will happen, apply, prove that the router still
 * answers, and follow it when its address or port changes.
 *
 * Loading this module makes it the way every page applies: ui.changes.apply()
 * and the Unsaved Changes dialog run it. A page never applies: it saves with
 * uci.save() and set.staged(), and the person confirms under Unsaved Changes.
 * Only the first setup (view/cortex/setup.js) applies at its end.
 *
 * The proof at the same address is a request there, on a new connection. A new address is another
 * origin, so this page may neither read an answer from it nor hand it the
 * login: it opens /luci-static/zentra/confirm.html there, with the one-time
 * token in the fragment (which is never sent to a server or logged).
 * Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'zentra.net', method: 'status', expect: { '': {} }, reject: true });
const callArm = rpc.declare({ object: 'zentra.net', method: 'arm', params: [ 'configs', 'moved', 'wait' ], expect: { '': {} }, reject: true });
const callUndo = rpc.declare({ object: 'zentra.net', method: 'undo', params: [ 'token' ], expect: { '': {} } });
const callDismiss = rpc.declare({ object: 'zentra.net', method: 'dismiss', expect: { '': {} } });
const callChanges = rpc.declare({ object: 'uci', method: 'changes', expect: { changes: {} } });

/* set by the ZentraOS Cloud on the pages it shows: may they change settings? */
const fromCloud = () => window.zcManage === true;
const CONFIRM = '/cgi-bin/zentra-confirm';
/* longer than the web server keeps an idle connection (http_keepalive, 20 s) */
const IDLE = 22;
const CONFIRM_PAGE = '/luci-static/zentra/confirm.html';

/* what the settings files are called on the pages */
const AREA = {
	network: _('Networks and Internet'), wireless: _('WiFi'), dhcp: _('DHCP and DNS'), firewall: _('Policy Engine'), system: _('System'),
	uhttpd: _('Web access'), dropbear: _('SSH access'), upnpd: _('UPnP'), ddns: _('Dynamic DNS'), sqm: _('Smart Queues'), banip: _('Threat blocking'),
	'adblock-fast': _('Content filter'), 'https-dns-proxy': _('Encrypted DNS'), 'cortex-led': _('Lights'), 'cortex-limit': _('Speed limits'),
	'cortex-multiwan': _('WAN mode'), luci: _('Appearance'), cortex: _('Device names and general options'), 'cortex-tasks': _('Scheduled tasks'),
	'cortex-latency': _('Latency checks'), 'cortex-chanai': _('Channel AI'), 'cortex-speedtest': _('Speed test'), nlbwmon: _('Traffic accounting'),
	'zentra-cloud': _('ZentraOS Cloud'), 'zentra-lifeline': _('Lifeline')
};

const sleep = (ms) => new Promise((r) => window.setTimeout(r, ms));
const cidr = (c) => { const m = /^([0-9.]+)\/([0-9]{1,2})$/.exec(String(c || '')); return m && data.IP4.test(m[1]) && +m[2] <= 32 ? { ip: m[1], bits: +m[2] } : null; };

/* do two "a.b.c.d/n" share addresses? */
function overlaps(a, b) {
	const x = cidr(a), y = cidr(b);

	if (!x || !y) return false;

	const bits = Math.min(x.bits, y.bits);

	return data.netOf(x.ip, bits) == data.netOf(y.ip, bits);
}

/* what is wrong with "a.b.c.d/n" as this router's address on a local network,
 * or null; others: [ { label, cidr } ], the networks it must stay clear of */
function checkAddress(v, others) {
	const c = cidr(v);

	if (!c || c.bits < 8 || c.bits > 30)
		return _('Enter an address with prefix length, e.g. 192.168.10.1/24.');

	const n = data.ip2n(c.ip), first = n >>> 24, net = data.netOf(n, c.bits);

	if (first == 0 || first == 127 || first >= 224 || data.inCidr(n, '169.254.0.0/16'))
		return _('%s is reserved and cannot be a router address.').format(c.ip);
	if (n == net)
		return _('%s is the name of the network itself. Use an address inside it, such as %s.').format(c.ip, data.n2ip(net + 1));
	if (n == net + 2 ** (32 - c.bits) - 1)
		return _('%s is the broadcast address of its network. Use an address inside it, such as %s.').format(c.ip, data.n2ip(net + 1));

	const hit = (others || []).filter((o) => overlaps(v, o.cidr))[0];

	return hit ? _('This range is already used by %s (%s). Two networks cannot share addresses.').format(hit.label, hit.cidr) : null;
}

/* the static IPv4 addresses in uci, { network: [ "a.b.c.d/n" ] } (as zentra.net status sends the ones in force) */
function addresses() {
	const out = {};

	uci.sections('network', 'interface').forEach((s) => {
		if (s.proto != 'static' || s['.name'] == 'loopback' || s.disabled == '1')
			return;

		const mask = data.ip2n(s.netmask);

		out[s['.name']] = L.toArray(s.ipaddr).map((a) => a.indexOf('/') > 0 ? a : `${a}/${mask != null ? mask.toString(2).replace(/0+$/, '').length : 24}`);
	});

	return out;
}

/* the networks that address range of network n must stay clear of: the other static ones as staged, the rest as they are now */
function neighbours(n, ifaces) {
	const at = addresses();
	const out = Object.keys(at).filter((k) => k != n).flatMap((k) => at[k].map((c) => ({ label: data.netLabel(k), cidr: c })));

	(ifaces || []).forEach((i) => {
		if (i.interface == n || i.interface == 'loopback' || at[i.interface])
			return;
		(i['ipv4-address'] || []).forEach((a) => out.push({ label: data.netLabel(i.interface), cidr: `${a.address}/${a.mask}` }));
	});

	return out;
}

/* the web interface's ports in uci */
function web() {
	const ports = (o) => L.toArray(uci.get('uhttpd', 'main', o)).map((l) => +(/([0-9]+)$/.exec(l) || [])[1]).filter((p, i, a) => p > 0 && a.indexOf(p) == i);

	return { http: ports('listen_http'), https: ports('listen_https'), redirect: uci.get('uhttpd', 'main', 'redirect_https') == '1' };
}

/* where the web interface answers on host, as close as possible to how loc reaches it now; null: nowhere */
function origin(host, w, loc) {
	const std = { http: 80, https: 443 };
	let proto = loc.protocol.replace(':', '');

	if (proto == 'http' && w.redirect && w.https.length || !w[proto]?.length)
		proto = proto == 'http' ? 'https' : 'http';
	if (!w[proto]?.length)
		return null;

	const cur = +(loc.port || std[loc.protocol.replace(':', '')]);
	const port = w[proto].indexOf(cur) >= 0 ? cur : w[proto][0];

	return `${proto}://${host}${port == std[proto] ? '' : `:${port}`}`;
}

/*
 * What the staged changes mean for this browser. was: zentra.net status,
 * now: { addresses, web } as staged, loc: window.location.
 * { changed: [ network ]  their address changes
 *   net                   the one to renew addresses on, or null
 *   targets: [ origin ]   where to go on; empty: stay here
 *   lost                  this address goes away and nothing takes its place }
 */
function plan(was, now, loc) {
	const ip = (c) => c.split('/')[0];
	const a = was.addresses || {}, b = now.addresses || {};
	const changed = Object.keys(b).filter((n) => a[n] && a[n].join() != b[n].join());
	const all = Object.values(b).flat().map(ip);
	const here = loc.hostname;
	const mine = Object.keys(a).filter((n) => a[n].map(ip).indexOf(here) >= 0)[0];
	const sameWeb = (o) => o == null || o == `${loc.protocol}//${loc.host}`;
	const known = (now.web.http.length + now.web.https.length) > 0;
	const at = (h) => known ? origin(h, now.web, loc) : `${loc.protocol}//${h}${loc.port ? `:${loc.port}` : ''}`;
	let hosts = [], lost = false;

	if (mine && all.indexOf(here) < 0) {
		hosts = (b[mine] || []).map(ip);
		lost = !hosts.length;
		if (lost) hosts = all;
	}
	else if (!data.IP4.test(here) && here.indexOf(':') < 0 && changed.indexOf('lan') >= 0) {
		/* reached by name: the name follows, but not before this computer asks for it again */
		hosts = b.lan.map(ip);
	}
	else if (!sameWeb(at(here))) {
		hosts = [ here ];
	}

	return { changed, net: changed.indexOf(mine) >= 0 ? mine : changed[0] || null, targets: hosts.map(at).filter(Boolean), lost };
}

/*
 * How long the WiFi may stay silent after the staged changes, as zentra.net arm
 * wants it: 'radar' when a 5 GHz radio starts on another channel, width or
 * country (it listens for radar for a minute first), 'weather' when its block
 * covers channels 120-128 (weather radar: up to ten minutes), else ''.
 * wireless: uci changes of that config, [ [ command, section, option, value ] ].
 */
function radar(wireless) {
	const hit = (wireless || []).filter((c) => [ 'channel', 'htmode', 'country', 'band', 'disabled' ].indexOf(c[2]) >= 0).map((c) => c[1]);
	const radios = uci.sections('wireless', 'wifi-device').filter((r) => hit.indexOf(r['.name']) >= 0 && r.disabled != '1' && data.bandOf(r) == '5g');
	const weather = (r) => {
		const b = +r.channel > 0 ? data.block5(+r.channel, (/([0-9]+)$/.exec(r.htmode || '') || [])[1]) || [ +r.channel, +r.channel ] : null;

		return !!b && b[0] <= 128 && b[1] >= 120;
	};

	return radios.some(weather) ? 'weather' : radios.length ? 'radar' : '';
}

/* seconds in words, minutes when there are many */
const span = (s) => s > 120 ? _('%d minutes').format(Math.ceil(s / 60)) : _('%d seconds').format(s);

/* the confirm page at a target */
const confirmUrl = (o, token) => `${o}${CONFIRM_PAGE}#t=${token}&b=${encodeURIComponent(L.url('admin'))}`;

/* one confirmation request to this origin; { ok, wait, again } or null without an answer.
   No login in it, so it works after the web server or the session is gone */
function prove(token) {
	const ctl = new AbortController();
	const t = window.setTimeout(() => ctl.abort(), 4000);

	return fetch(CONFIRM, { method: 'POST', cache: 'no-store', credentials: 'omit', signal: ctl.signal, body: token })
		.then((r) => r.json()).catch(() => null).finally(() => window.clearTimeout(t));
}

/*
 * The router wants the proof on a new connection (again), which a page cannot
 * ask for: the browser keeps idle ones. The web server closes one that brings
 * a body to a plain file; if that did not do it, it closes one left idle for
 * IDLE seconds. n: how often it was asked for already.
 */
const drop = (n) => n < 2 ? fetch(CONFIRM_PAGE, { method: 'POST', cache: 'no-store', credentials: 'omit', body: 'close' }).catch(() => null).then(() => sleep(500)) : sleep(IDLE * 1000);

/* does something answer there? Another origin's answer cannot be read, only that there was one */
function answers(o) {
	const ctl = new AbortController();
	const t = window.setTimeout(() => ctl.abort(), 2500);

	return fetch(`${o}${CONFIRM_PAGE}?${Date.now()}`, { mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: ctl.signal })
		.then(() => true, () => false).finally(() => window.clearTimeout(t));
}

/* from: not before this time. Until ok, or the router no longer waits (false), or no answer by the deadline (null); tick(seconds left, silent seconds) */
async function keep(token, until, tick, from) {
	let heard = Date.now(), old = 0;

	/* asking earlier would only leave an old connection behind */
	while (Date.now() < from) {
		tick?.(Math.ceil((until - Date.now()) / 1000), 0);
		await sleep(1000);
	}
	heard = Date.now();

	while (Date.now() < until) {
		const r = await prove(token);

		if (r?.ok) return true;
		if (r) heard = Date.now();
		if (r && !(r.wait > 0) && !r.again) return false;
		tick?.(Math.ceil((until - Date.now()) / 1000), (Date.now() - heard) / 1000);
		await (r?.again ? drop(old++) : sleep(r?.wait > 0 ? r.wait * 1000 : 1000));
	}

	return null;
}

const button = (label, cls, fn) => E('button', { 'type': 'button', 'class': `btn ${cls || ''}`, 'click': fn }, [ label ]);
const buttons = (l) => E('div', { 'class': 'button-row' }, l);
/* The page again after a change, on the tab that is open (#client). Any other
   #part of the address is something to do, like #new, and not done twice. */
const place = (hash, open) => hash && open.indexOf(hash.slice(1)) >= 0 ? hash : '';
const reload = () => {
	const loc = window.location, open = Array.from(document.querySelectorAll('.u-cap > .active[data-cap]')).map((b) => b.dataset.cap);

	window.history.replaceState(null, '', loc.pathname + loc.search + place(loc.hash, open));
	loc.reload();
};
const toast = (text) => ui.changes.displayStatus('notice spinning', E('p', {}, [ text ]));
const say = (title, lines) => ui.showModal([ title ], lines.map((l) => E('p', {}, [ l ])).concat([ buttons([ button(_('Close'), '', ui.hideModal) ]) ]));

let running = false;

return baseclass.extend({
	/* pure parts, for the pages' forms and the host tests */
	checkAddress, overlaps, neighbours, addresses, plan, origin, radar, place,

	/* asks before a change that moves the router; resolves true to go on */
	ask(p) {
		return new Promise((done) => {
			const go = (v) => () => { ui.hideModal(); done(v); };
			const to = p.targets[0];

			ui.showModal(p.lost ? _('Remove this address?') : _('Change the router address?'), [
				E('p', {}, [ p.lost ? _('You are using the router at %s. After this change it no longer answers there.').format(window.location.host)
					: _('After this change the router answers at:') ]),
				to && !p.lost ? E('p', {}, [ E('strong', {}, [ to ]) ]) : '',
				E('ul', {}, [
					p.lost ? (p.targets.length ? E('li', {}, [ _('Open it at %s instead.').format(p.targets.join(', ')) ]) : E('li', {}, [ _('No other address of this router is known.') ]))
						: E('li', {}, [ _('This page takes you there as soon as it answers.') ]),
					p.net ? E('li', {}, [ _('Cable and WiFi connections drop for a few seconds, so that your devices ask for a new address. A device with a fixed address has to be changed by hand.') ]) : '',
					E('li', {}, [ _('If you do not open the router there in time, it goes back to %s by itself, even when this page is closed or the power is lost.').format(window.location.host) ])
				]),
				buttons([ button(_('Cancel'), '', go(false)), button(_('Apply Changes'), 'cbi-button-positive important', go(true)) ])
			]);
		});
	},

	/* the same before a channel that needs the long radar check */
	askWeather() {
		return new Promise((done) => {
			const go = (v) => () => { ui.hideModal(); done(v); };

			ui.showModal(_('Use a weather radar channel?'), [
				E('p', {}, [ _('Channels 120 to 128 are shared with weather radar. The router has to listen for up to ten minutes before it may use them, and the 5 GHz WiFi is off during that time.') ]),
				E('ul', {}, [
					E('li', {}, [ _('Use a cable or the 2.4 GHz WiFi until then.') ]),
					E('li', {}, [ _('If the router cannot be reached within 11 minutes, it goes back to the settings from before by itself.') ])
				]),
				buttons([ button(_('Cancel'), '', go(false)), button(_('Apply Changes'), 'cbi-button-positive important', go(true)) ])
			]);
		});
	},

	/* applies the saved changes; resolves true when they were applied, false when not. Shows everything itself */
	async run() {
		if (running)
			return false;
		running = true;

		try {
			return await this.apply();
		}
		catch (e) {
			console.warn('cortex.apply', e);
			ui.changes.displayStatus(false);
			say(_('The changes were not applied'), [ _('The router did not answer. Reload this page to try again.') ]);

			return false;
		}
		finally {
			running = false;
		}
	},

	async apply() {
		const changes = await callChanges();
		const configs = Object.keys(changes).filter((c) => (changes[c] || []).length);

		if (!configs.length) {
			ui.changes.displayStatus('notice', E('p', {}, [ _('There are no changes to apply') ]));
			window.setTimeout(() => ui.changes.displayStatus(false), 1500);

			return false;
		}

		const [ was, ifaces ] = await Promise.all([ callStatus(), data.ifaces(), data.loadOpt([ 'network', 'uhttpd', 'wireless' ]) ]);

		if (was.pending) {
			say(_('One change at a time'), [ _('The last change is still waiting to be confirmed. Try again in %s.').format(span(was.pending.left)) ]);

			return false;
		}

		/* nothing the cloud may change moves the router, and its address there is not the router's */
		const p = fromCloud() ? { changed: [], net: null, targets: [], lost: false }
			: plan(was, { addresses: addresses(), web: web() }, window.location);
		const bad = p.changed.flatMap((n) => addresses()[n].map((a) => checkAddress(a, neighbours(n, ifaces))).filter(Boolean).map((m) => `${data.netLabel(n)}: ${m}`));

		if (bad.length) {
			say(_('These changes cannot work'), bad.concat([ _('Nothing was applied. Correct the address, or discard the change under Unsaved Changes.') ]));

			return false;
		}

		const moves = p.targets.length > 0 || p.lost;

		const air = radar(changes.wireless);

		if (moves && !await this.ask(p) || air == 'weather' && !await this.askWeather())
			return false;

		toast(_('Starting configuration apply…'));

		const a = await callArm(configs, p.net || '', air || (moves ? 'move' : ''));

		if (!a?.ok) {
			ui.changes.displayStatus(false);
			say(_('The changes were not applied'), [ a?.error == 'updating' ? _('An update is being installed. Try again when it is done.')
				: a?.error == 'busy' ? _('Another change is still waiting to be confirmed. Try again in a moment.')
				: a?.error == 'space' ? _('There is no room to keep a copy of the current settings, so the change would have no way back.')
				: _('The router could not prepare the way back to the current settings, so nothing was changed.') ]);

			return false;
		}

		const until = Date.now() + a.timeout * 1000;
		const r = await L.Request.request(L.url('admin/uci/apply_unchecked'), { method: 'post', timeout: 15000, query: { sid: L.env.sessionid, token: L.env.token } }).catch((e) => e);

		/* refused: nothing or only a part was changed. No answer at all can mean that the address is already gone */
		if (r?.status >= 400) {
			await callUndo(a.token).catch(() => null);
			ui.changes.displayStatus(false);
			say(_('The changes were not applied'), [ fromCloud() && r.status == 403 ? _('This cannot be changed from the cloud.')
				: _('The router refused them and kept its settings.') ]);

			return false;
		}

		return moves ? this.follow(p, a, until) : this.stay(a, until);
	},

	/* the router keeps its address: ask it until it has taken the change */
	async stay(a, until) {
		const text = E('p', { 'class': 'spinning' });
		let shown = false;
		const ok = await keep(a.token, until, (left, silent) => {
			if (silent < 15) {
				toast(_('Applying configuration changes… %ds').format(left));
				return;
			}
			dom.content(text, [ _('Waiting for the router. If it cannot be reached within %s, it goes back to the settings from before by itself.').format(span(left)) ]);
			if (!shown) {
				shown = true;
				ui.changes.displayStatus(false);
				ui.showModal(_('The router does not answer yet'), [ text ]);
			}
		}, Date.now() + (a.settle + 2) * 1000);

		if (ok) {
			document.dispatchEvent(new CustomEvent('uci-applied'));
			ui.changes.setIndicator(0);
			ui.hideModal();
			ui.changes.displayStatus('notice', E('p', {}, [ _('Configuration changes applied.') ]));
			window.setTimeout(reload, 1500);

			return true;
		}

		return this.back();
	},

	/* the router moves: watch the new address, and open it there */
	async follow(p, a, until) {
		const text = E('p', { 'class': 'spinning' });
		const auto = window.location.protocol == 'http:' || p.targets.every((t) => t.indexOf('http:') == 0);

		ui.changes.displayStatus(false);
		ui.showModal(_('The router is moving'), [
			text,
			p.targets.length ? E('p', {}, p.targets.map((t) => E('a', { 'class': 'btn cbi-button-positive important', 'href': confirmUrl(t, a.token) }, [ _('Open %s').format(t.replace(/^https?:\/\//, '')) ]))) : '',
			E('p', {}, [ _('If it does not open:') ]),
			E('ul', {}, [
				p.net ? E('li', {}, [ _('Unplug this computer\'s cable and plug it in again, or leave the WiFi and join it again, to get a new address.') ]) : '',
				p.net ? E('li', {}, [ _('Remove a fixed address set by hand on this computer.') ]) : E('li', {}, [ _('Wait a few seconds and use the button above again.') ]),
				p.targets.some((t) => t.indexOf('https:') == 0) ? E('li', {}, [ _('Your browser may warn about the certificate at the new address. Accept it as you did at the old one.') ]) : ''
			]),
			E('p', { 'class': 'u-muted' }, [ _('You can close this page: the router goes back by itself when nobody opens it there.') ])
		]);

		while (Date.now() < until) {
			dom.content(text, [ _('Waiting for the new address. The router goes back to %s in %s unless you open it there.').format(window.location.host, span(Math.ceil((until - Date.now()) / 1000))) ]);

			/* it needs a moment to leave the old address; until then an answer proves nothing */
			if (until - Date.now() < (a.timeout - a.settle) * 1000 && auto) {
				for (const t of p.targets) {
					if (await answers(t)) {
						window.location.href = confirmUrl(t, a.token);

						return true;
					}
				}
			}
			await sleep(1000);
		}

		return this.back();
	},

	/* not confirmed: wait for the router at this address again; the page then says what happened */
	async back() {
		ui.changes.displayStatus(false);
		ui.showModal(_('Going back to the settings from before'), [
			E('p', { 'class': 'spinning' }, [ _('The change was not confirmed in time. Waiting for the router at %s…').format(window.location.host) ]),
			E('p', { 'class': 'u-muted' }, [ _('If this takes longer than a minute, reconnect the cable or WiFi of this computer.') ])
		]);
		await sleep(3000);
		while (!await answers(window.location.origin))
			await sleep(2000);
		reload();

		return false;
	},

	/* on every page: confirm a change when somebody signed in at the address they typed themselves, and say what was put back */
	async greet() {
		const st = L.env.sessionid ? await callStatus().catch(() => null) : null;

		if (!st)
			return;

		if (st.pending && !running) {
			const ok = await keep(st.pending.token, Date.now() + st.pending.left * 1000);

			if (ok) {
				ui.addNotification(null, E('p', {}, [ _('The router can be reached with its new settings, so they are kept.') ]), 'info');
			}
		}

		const n = st.notice;

		if (n && n.reason != 'undo') {
			const from = n.moved?.from?.split('/')[0];

			ui.addNotification(_('The last change was undone'), [
				E('p', {}, [ n.reason == 'power' ? _('The power was lost before the change was confirmed, so the router started with the settings from before.')
					: _('Nobody confirmed the change in time, so the router went back to the settings from before.') ]),
				E('p', {}, [ from ? _('Its address is %s again. Changed: %s.').format(from, this.areas(n.configs)) : _('Changed: %s.').format(this.areas(n.configs)) ]),
				n.failed ? E('p', {}, [ _('Some settings could not be put back. Check them, or restore a backup.') ]) : ''
			], n.failed ? 'danger' : 'warning');
		}
		if (n) callDismiss();
	},

	areas: (configs) => (configs || []).map((c) => AREA[c] || c).join(', '),

	/* Unsaved Changes: what waits, by page name */
	async show() {
		const changes = await callChanges().catch(() => ({}));
		const rows = Object.keys(changes).filter((c) => (changes[c] || []).length);

		ui.showModal(_('Unsaved Changes'), [
			rows.length ? E('p', {}, [ _('Saved, but not in use yet:') ]) : E('p', {}, [ _('There are no changes to apply') ]),
			E('ul', {}, rows.map((c) => E('li', {}, [ (changes[c].length == 1 ? _('%s: %d change') : _('%s: %d changes')).format(AREA[c] || c, changes[c].length) ]))),
			rows.length && fromCloud() ? E('p', { 'class': 'u-muted' }, [ _('Changes cannot be discarded from the cloud. They are dropped when the cloud session ends.') ]) : '',
			buttons([ button(_('Close'), '', ui.hideModal) ].concat(rows.length ? [
				fromCloud() ? '' : button(_('Discard'), 'cbi-button-negative', () => { ui.hideModal(); ui.changes.revert(); }),
				button(_('Apply Changes'), 'cbi-button-positive important', () => { ui.hideModal(); this.run(); }) ] : []))
		]);
	},

	__init__() {
		ui.changes.apply = () => this.run();
		ui.changes.displayChanges = () => this.show();
		/* an indicator drawn before this module loaded opens the old dialog */
		if (ui.changes.changes)
			ui.changes.renderChangeIndicator(ui.changes.changes);
		this.greet();
	}
});
