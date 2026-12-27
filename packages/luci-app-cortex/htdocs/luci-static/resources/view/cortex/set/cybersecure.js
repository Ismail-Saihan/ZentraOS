'use strict';
'require view';
'require dom';
'require rpc';
'require ui';
'require uci';
'require cortex.set as set';
'require cortex.data as data';
'require cortex.ui as cui';

/*
 * Settings > CyberSecure (UniFi Network 11.1): Threat Management (banIP),
 * DNS (https-dns-proxy, the firewall's DNS redirect), Content Filter
 * (adblock-fast) and when their lists are refreshed. Settings are staged as
 * UCI through cortex.set's editor; what is no setting (own address lists,
 * which are files that banIP writes to as well, and reports) goes through
 * the zentra.sec rpcd plugin. Licensed to the public under the Apache
 * License 2.0.
 */

const sec = (method, params, expect) => rpc.declare({ object: 'zentra.sec', method, params: params || [], expect: expect || { '': {} } });
const callThreat = sec('threat'), callLists = sec('threat_lists');
const callListsSet = sec('threat_lists_set', [ 'allow', 'block' ]), callAction = sec('threat_action', [ 'action' ]);
const callSearch = sec('threat_search', [ 'ip' ]);

/* the public threat lists behind "Malicious Addresses" */
const BAD_FEEDS = [ 'feodo', 'ipsum' ];
/* lists that also hold services people use on purpose */
const BROAD = [ 'dns', 'doh', 'vpn', 'vpndc', 'proxy', 'tor', 'webclient', 'firehol3', 'firehol4', 'bogon' ];
/* banIP's defaults for its flood limits (packets per second, 0: off) */
const FLOOD = { ban_synlimit: 10, ban_udplimit: 100, ban_icmplimit: 25 };
const BAN_STATUS = { active: _('Active'), processing: _('Loading lists'), stopped: _('Stopped'), disabled: _('Off'), error: _('Failed') };
const PROBLEM = { busy: _('The lists are being loaded right now. Try again in a minute.'), size: _('The list is too long.'), write: _('The router could not store the list.'),
	address: _('Enter one IPv4 or IPv6 address.') };
const problem = (r) => new Error(PROBLEM[r?.error] || _('The router did not answer. Reload this page to try again.'));
/* an answer without ok is a failure */
const done = (p) => p.catch((e) => { console.warn(e); return {}; }).then((r) => { if (!r?.ok) throw problem(r); return r; });

const callStatus = rpc.declare({ object: 'luci.adblock-fast', method: 'getInitStatus', params: [ 'name' ], expect: { 'adblock-fast': {} } });
const callFilter = rpc.declare({ object: 'luci.adblock-fast', method: 'setInitAction', params: [ 'name', 'action' ], expect: { result: false } });
/* procd's view of the DoH proxy: one instance per resolver */
const callDoh = rpc.declare({ object: 'service', method: 'list', params: [ 'name' ], expect: { 'https-dns-proxy': {} } });

/* DoH providers: resolver URL and the IPv4 + IPv6 addresses the proxy
   uses to look up the resolver's own name (bootstrap), so DNS over HTTPS
   works on either IP version */
const PROVIDERS = [
	[ 'cloudflare', 'Cloudflare', 'https://cloudflare-dns.com/dns-query', '1.1.1.1,1.0.0.1,2606:4700:4700::1111,2606:4700:4700::1001' ],
	[ 'cloudflare-security', _('Cloudflare (malware blocking)'), 'https://security.cloudflare-dns.com/dns-query', '1.1.1.2,1.0.0.2,2606:4700:4700::1112,2606:4700:4700::1002' ],
	[ 'cloudflare-family', _('Cloudflare (malware and adult content blocking)'), 'https://family.cloudflare-dns.com/dns-query', '1.1.1.3,1.0.0.3,2606:4700:4700::1113,2606:4700:4700::1003' ],
	[ 'google', 'Google', 'https://dns.google/dns-query', '8.8.8.8,8.8.4.4,2001:4860:4860::8888,2001:4860:4860::8844' ],
	[ 'quad9', _('Quad9 (malware blocking)'), 'https://dns.quad9.net/dns-query', '9.9.9.9,149.112.112.112,2620:fe::fe,2620:fe::9' ],
	[ 'adguard', _('AdGuard (ad blocking)'), 'https://dns.adguard-dns.com/dns-query', '94.140.14.14,94.140.15.15,2a10:50c0::ad1:ff,2a10:50c0::ad2:ff' ],
	[ 'mullvad', 'Mullvad', 'https://dns.mullvad.net/dns-query', '194.242.2.2,2a07:e340::2' ],
	[ 'opendns', 'OpenDNS', 'https://doh.opendns.com/dns-query', '208.67.222.222,208.67.220.220,2620:119:35::35,2620:119:53::53' ]
];
const providerOf = (url) => PROVIDERS.filter((p) => p[2] == url)[0];
const DOMAIN = /^([a-zA-Z0-9_-]+\.)+[a-zA-Z0-9-]+$/;
/* a time of day from a form -> [ hour, minute ], or null */
const hhmm = (v) => { const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(v || ''); return m ? [ +m[1], +m[2] ] : null; };
const hostOf = (url) => (/^https:\/\/([^/:]+)/.exec(url || '') || [])[1] || url || '';
const nameOf = (url) => providerOf(url)?.[1] || hostOf(url);

/* the proxy's listener ports: from upstream's first one up to the last one
   cortex-doh's prune cleans up after (DOH_PORT_FIRST and DOH_PORT_LAST in
   /etc/init.d/cortex-doh; change both together) */
const DOH_PORT_FIRST = 5053, DOH_PORT_LAST = 5099;

const STATUS = {
	statusSuccess: _('Active'), statusStopped: _('Stopped'), statusFail: _('Failed'), statusDownloading: _('Downloading lists'),
	statusProcessing: _('Processing lists'), statusRestarting: _('Restarting'), statusPaused: _('Paused'), statusStarting: _('Starting')
};
/* what the filter reports, in plain words; anything else points to the log */
const FAULT = {
	errorDownloadingList: _('A list could not be downloaded.'), errorParsingList: _('A list could not be read.'), errorNothingToDo: _('No list is switched on.'),
	errorNoWanGateway: _('There was no Internet connection.'), errorTooLittleRam: _('The lists are too big for the router\'s memory. Switch one off.'),
	errorDNSReload: _('DNS did not restart with the new lists.'), errorFailDNSReload: _('DNS did not restart with the new lists.'), errorNoHeartbeat: _('DNS did not answer with the new lists, so they were taken out.'),
	errorSharedMemory: _('The router ran out of memory.'), warningDownloadTimeout: _('A download took too long.')
};
const isCategory = (sid) => /^cortex_/.test(sid);

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), set.loadOpt([ 'adblock-fast', 'firewall', 'https-dns-proxy', 'cortex', 'banip' ]), this.state(), set.quiet(callLists(), {}), this.waiting() ]);
	},

	/* { config: how many of its changes are saved but not in use } */
	waits: {},
	waiting: () => Promise.all([ 'banip', 'adblock-fast', 'https-dns-proxy', 'cortex' ].map((c) => set.pending([ c ]).then((n) => [ c, n ]))).then(Object.fromEntries),

	/* is a service in use, whatever is saved? saved: its switch as saved; conf: where it is; runs: does it run now */
	inUse(conf, saved, runs) { return this.waits[conf] ? runs : saved; },

	/* the three services: [ switch as saved, in use now ] */
	banOn() {
		const on = uci.get('banip', 'global', 'ban_enabled') == '1';

		return [ on, this.inUse('banip', on, !!this.ban.busy || [ 'active', 'processing' ].indexOf(this.ban.status) >= 0) ];
	},

	filterOn() {
		const on = uci.get('adblock-fast', 'config', 'enabled') == '1';

		return [ on, this.inUse('adblock-fast', on, !!this.st.status && this.st.status != 'statusStopped') ];
	},

	/* what the services say about themselves */
	state: () => Promise.all([ set.quiet(callStatus('adblock-fast'), null), set.quiet(callThreat(), null), set.quiet(callDoh('https-dns-proxy'), null) ]),

	render([ , , st, lists, waits ]) {
		this.waits = waits || {};
		this.take(st);
		this.lists = lists || {};
		this.root = E('div', { 'class': 'u-set' });
		this.draw();
		/* only the status lines follow; forms are left alone */
		data.poll(() => this.state().then((x) => { this.take(x); this.stat(); }), 10);

		return this.root;
	},

	take([ st, ban, doh ]) {
		this.st = st || {};
		this.ban = ban || {};
		this.doh = doh;
	},

	/* a form that saves through its own call: Save shows only while something differs */
	own(f, save, label) {
		const msg = E('span', { 'class': 'u-ebar-msg', 'role': 'status' });
		const btn = E('button', { 'type': 'button', 'class': 'btn cbi-button-positive important', 'click': () => {
			if (!f.validate()) return;

			const v = f.values();

			btn.disabled = true;
			dom.content(msg, '');
			msg.className = 'u-ebar-msg';
			Promise.resolve().then(() => save(v)).then((t) => { f.markClean(v); if (typeof t == 'string') dom.content(msg, [ t ]); },
				(e) => { dom.content(msg, [ e.message ]); msg.className = 'u-ebar-msg u-bad'; }).then(() => { btn.disabled = false; sync(); });
		} }, [ label || _('Save') ]);
		const bar = E('div', { 'class': 'u-ebar' }, [ msg, btn ]);
		const sync = () => { btn.hidden = !f.dirty(); bar.hidden = btn.hidden && !msg.firstChild; };

		f.refresh();
		f.node.addEventListener('cortex-form-change', sync);
		sync();

		return E('div', { 'class': 'u-editor' }, [ f.node, bar ]);
	},

	/* a button that starts something; its outcome shows as a notice */
	act(p, text) {
		return p.then(() => ui.addNotification(null, E('p', {}, [ text ]), 'info'), (e) => ui.addNotification(null, E('p', {}, [ e.message ]), 'warning'))
			.then(() => this.state()).then((x) => { this.take(x); this.stat(); });
	},

	/* resolver sections of https-dns-proxy */
	dohServers() {
		return uci.sections('https-dns-proxy', 'https-dns-proxy');
	},

	/* Encrypted DNS (https-dns-proxy): the switch, its state and the
	   servers. The switch is cortex.doh.enabled, applied by
	   /etc/init.d/cortex-doh (see there why not in https-dns-proxy). */
	encDns() {
		const redir = uci.get('firewall', 'cortex_dns_redirect');
		const redirect = (f) => {
			if (!redir) return;
			f.check('redirect', _('Redirect DNS'), redir.enabled == '1', _('Answer every device\'s DNS from the router'), { toggle: true,
				help: _('Devices with a hard-coded DNS server (8.8.8.8, say) are answered by the router instead, over IPv4 and IPv6, so Encrypted DNS and Ad Blocking cover them too. DNS over TLS (port 853) is blocked so they fall back to normal DNS. Apps that use DNS over HTTPS are not affected.') });
		};
		const saveRedirect = (v) => {
			if (!redir || v.redirect == null) return;
			set.put('firewall', 'cortex_dns_redirect', 'enabled', v.redirect ? '1' : '0');
			if (uci.get('firewall', 'cortex_dot_block'))
				set.put('firewall', 'cortex_dot_block', 'enabled', v.redirect ? '1' : '0');
		};

		if (!uci.get('https-dns-proxy', 'config')) {
			const f = new set.Form();

			redirect(f);

			return [ redir ? set.editor({ flat: true, form: f, back: () => this.reload(), saved: () => this.reload(), save: saveRedirect })
				: set.info(_('The DNS settings could not be read. Reload this page to try again.')) ];
		}

		const on = uci.get('cortex', 'doh', 'enabled') != '0';
		const servers = this.dohServers();
		const all = Object.values(this.doh?.instances || {});
		const up = all.filter((i) => i.running).length;
		/* switched, but not confirmed yet */
		const dohWaits = this.waits.cortex && on != up > 0;
		const f = new set.Form();

		f.check('doh', _('Encrypted DNS'), on, _('Send DNS lookups over HTTPS'), { toggle: true,
			help: _('The router answers every device\'s DNS queries and forwards them encrypted (DNS over HTTPS), over IPv4 and IPv6, so the ISP cannot read or change them. Off: lookups go in plain text to the DNS servers the ISP hands out.') });
		f.text(_('Status'), set.status(up > 0 && (on || dohWaits), dohWaits ? _('Not applied yet') : !on ? _('Off') : up == 0 ? _('Stopped') :
			up < all.length ? _('Active (%d of %d servers)').format(up, all.length) : _('Active')));
		if (on && !servers.length)
			f.text('', set.info(_('No DoH server is configured: add one, or DNS stops working.')));
		redirect(f);

		return [
			set.editor({
				flat: true,
				form: f,
				back: () => this.reload(),
				saved: () => this.reload(),
				save: (v) => {
					if (!uci.get('cortex', 'doh'))
						uci.add('cortex', 'doh', 'doh');
					set.put('cortex', 'doh', 'enabled', v.doh ? '1' : '0');
					saveRedirect(v);
				}
			}),
			E('div', { 'class': 'u-doh-list' }, [
				set.table([
					[ _('DoH Server'), (s) => E('span', {}, [ E('strong', {}, [ nameOf(s.resolver_url) ]), E('div', { 'class': 'u-muted' }, [ s.resolver_url || '-' ]) ]) ],
					[ _('Bootstrap DNS'), (s) => E('span', { 'class': 'u-addrs' }, data.splitList(s.bootstrap_dns).map((a) => E('span', {}, [ a ]))) ],
					[ _('Status'), (s) => {
						const i = all.filter((x) => (x.command || []).indexOf(s.resolver_url) >= 0)[0];
						return set.status(!!i?.running, dohWaits || (on && !i?.running && this.waits['https-dns-proxy']) ? _('Not applied yet') : !on ? _('Off') : i?.running ? _('Running') : _('Stopped'));
					} ]
				], servers, (s) => this.editServer(s), _('No DoH servers.')),
				E('button', { 'type': 'button', 'class': 'btn u-doh-add', 'click': () => this.editServer(null) }, [ _('Add DoH Server') ])
			])
		];
	},

	/* one resolver section in the drawer: a known provider or a custom URL */
	editServer(s) {
		const f = new set.Form();
		const known = s ? providerOf(s.resolver_url) : PROVIDERS[0];
		const used = this.dohServers().filter((x) => x !== s).map((x) => x.resolver_url);
		const title = s ? nameOf(s.resolver_url) : _('Add DoH Server');

		f.select('provider', _('Provider'), known ? known[0] : 'custom',
			PROVIDERS.map((p) => [ p[0], p[1] ]).concat([ [ 'custom', _('Custom') ] ]), {
				validate: (v) => v != 'custom' && used.indexOf(PROVIDERS.filter((p) => p[0] == v)[0][2]) >= 0 ? _('This server is already in the list.') : null
			});
		f.input('url', _('Server URL'), known ? '' : s?.resolver_url || '', {
			placeholder: 'https://dns.example.com/dns-query',
			show: (v) => v.provider == 'custom',
			validate: (v, a) => {
				if (a.provider != 'custom') return null;
				if (!/^https:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?\/\S*$/.test(v)) return _('Enter an https:// URL, e.g. https://dns.example.com/dns-query.');
				return used.indexOf(v) >= 0 ? _('This server is already in the list.') : null;
			}
		});
		f.input('boot', _('Bootstrap DNS'), known ? '' : s?.bootstrap_dns || '', {
			placeholder: '9.9.9.9, 2620:fe::fe',
			show: (v) => v.provider == 'custom',
			help: _('IPv4 and IPv6 addresses of plain DNS servers, used only to look up the server\'s own name. Separate them with commas. Empty: Cloudflare and Google.'),
			validate: (v, a) => a.provider != 'custom' || !v || data.splitList(v).every(data.isIp) ? null : _('Enter IPv4 or IPv6 addresses, separated by commas.')
		});

		cui.drawer(title, (close) => set.editor({
			title: title, creating: !s, saveLabel: !s ? _('Add') : null, form: f,
			back: () => { close(); this.reload(); },
			saved: () => { close(); this.reload(); },
			save: (v) => {
				const p = PROVIDERS.filter((x) => x[0] == v.provider)[0];
				let sid = s?.['.name'];

				if (!sid) {
					/* the next free listener port (dnsmasq forwards to it) */
					const ports = this.dohServers().map((x) => +x.listen_port).filter(Boolean);
					let port = DOH_PORT_FIRST;
					while (ports.indexOf(port) >= 0) port++;
					if (port > DOH_PORT_LAST)
						throw new Error(_('No free listener port: remove a DoH server first.'));
					sid = uci.add('https-dns-proxy', 'https-dns-proxy');
					set.put('https-dns-proxy', sid, 'listen_port', String(port));
				}
				set.put('https-dns-proxy', sid, 'resolver_url', p ? p[2] : v.url);
				set.put('https-dns-proxy', sid, 'bootstrap_dns', p ? p[3] : data.splitList(v.boot).join(',') || null);
			},
			remove: s ? () => uci.remove('https-dns-proxy', s['.name']) : null,
			removeLabel: _('Remove Server')
		}));
	},

	reload() {
		const conf = [ 'https-dns-proxy', 'cortex', 'firewall', 'banip', 'adblock-fast' ];

		conf.forEach((c) => uci.unload(c));

		return Promise.all([ set.loadOpt(conf), this.state(), set.quiet(callLists(), this.lists), this.waiting() ]).then(([ , st, lists, waits ]) => {
			this.waits = waits;
			this.take(st);
			this.lists = lists || {};
			this.draw();
		});
	},

	/* refresh the two status lines */
	stat() {
		const ban = this.ban, st = this.st;
		const [ savedB, onB ] = this.banOn(), [ savedF, onF ] = this.filterOn();
		const faults = L.toArray(st.errors).concat(L.toArray(st.warnings)).map((e) => FAULT[e?.code || e]);
		const known = [ ...new Set(faults.filter(Boolean)) ];

		if (this.banStat)
			dom.content(this.banStat, [
				set.status(onB && ban.status == 'active', savedB != onB ? _('Not applied yet') : !onB ? _('Off') : ban.status == null ? _('Unknown') : ban.busy && ban.status != 'active' ? BAN_STATUS.processing : BAN_STATUS[ban.status] || _('Starting')),
				onB && ban.status == 'active' && +ban.count ? ` · ${_('%s addresses on the lists').format((+ban.count).toLocaleString())}` : '',
				onB && ban.last ? ` · ${_('updated %s').format(ban.last)}` : ''
			]);

		if (this.adbStat)
			dom.content(this.adbStat, [
				set.status(onF && st.status == 'statusSuccess', savedF != onF ? _('Not applied yet') : !onF ? _('Off') : STATUS[st.status] || _('Unknown')),
				onF && +st.entries ? ` · ${_('%s domains blocked').format((+st.entries).toLocaleString())}` : '',
				onF && faults.length ? E('div', { 'class': 'u-fhelp' }, [ known.join(' ') || _('The filter reported a problem; see Logs.') ]) : ''
			]);
	},

	threats() {
		const g = (k) => uci.get('banip', 'global', k);
		const f = new set.Form();

		if (!uci.get('banip', 'global'))
			return set.info(_('The threat settings could not be read. Reload this page to try again.'));

		const feeds = L.toArray(g('ban_feed'));
		const live = g('ban_enabled') == '1';
		const region = live && feeds.indexOf('country') >= 0;
		const bad = live && BAD_FEEDS.some((x) => feeds.indexOf(x) >= 0);
		const all = (this.lists.feeds || []).filter((x) => !x.key && BAD_FEEDS.indexOf(x.id) < 0);
		const more = live ? feeds.filter((x) => all.some((a) => a.id == x)) : [];
		const picked = L.toArray(g('ban_country'));
		const list = (this.lists.countries || []).map(([ k, t ]) => [ k, `${t} (${k.toUpperCase()})` ]);

		picked.forEach((k) => { if (!list.some((c) => c[0] == k)) list.push([ k, k.toUpperCase() ]); });

		const sel = E('select', { 'class': 'cbi-input-select', 'multiple': '', 'size': 10, 'style': 'height:auto',
			'aria-label': _('Blocked Countries'), 'change': () => { chosen(); f.changed(); } },
			list.map(([ k, t ]) => E('option', { 'value': k, 'selected': picked.indexOf(k) >= 0 ? '' : null }, [ t ])));
		/* spelled out: a long list hides most of what is picked */
		const names = E('span', { 'role': 'status' });
		const chosen = () => dom.content(names, [ Array.from(sel.selectedOptions).map((o) => o.textContent).join(', ') || _('None') ]);
		const any = (v) => v.region || v.bad || v.more.length > 0;
		const flood = (v) => !v || (/^\d{1,5}$/.test(v)) ? null : _('A number from 0 to 99999.');

		f.check('region', _('Region Blocking'), region, _('Block traffic to and from the countries you choose'), { toggle: true });
		f.add({ key: 'countries', ctl: sel, show: (v) => v.region,
			get: () => Array.from(sel.selectedOptions).map((o) => o.value),
			set: (v) => Array.from(sel.options).forEach((o) => { o.selected = (v || []).indexOf(o.value) >= 0; chosen(); }),
			validate: (v, a) => a.region && !v.length ? _('Choose at least one country.') : null,
			help: _('Ctrl+click to choose several.') }, _('Blocked Countries'));
		f.text(_('Chosen'), names, { show: (v) => v.region });
		chosen();
		f.check('bad', _('Malicious Addresses'), bad, _('Block known botnet and attacker addresses'), { toggle: true,
			help: _('Public lists (Feodo Tracker and IPsum), downloaded by the router. If a site you need stops working, switch this off.') });
		this.banStat = E('span', { 'role': 'status' });
		f.text(_('Status'), this.banStat);
		f.text('', set.info(_('Once a change is applied, loading the lists takes up to a minute. Connections already open are not cut. While this is on, floods of new connections from the Internet are slowed down too.')), { show: any });

		f.fold();
		f.multi('more', _('More Threat Lists'), more, all.map((x) => [ x.id, `${x.descr}${BROAD.indexOf(x.id) >= 0 ? ` (${_('can block wanted traffic')})` : ''}` ]), { adv: true, help: _('Each list needs memory. Start with the two lists above.') });
		f.radios('policy', _('Blocked Connections'), g('ban_blockpolicy') || 'drop', [ [ 'drop', _('Block') ], [ 'reject', _('Reject') ] ], { adv: true, show: any, help: _('For connections from outside: Block stays silent, Reject answers with an error.') });
		f.check('count', _('Count Hits'), g('ban_nftcount') == '1', _('Count what is blocked, for the report'), { adv: true, show: any });
		f.check('login', _('Log Incoming'), g('ban_loginbound') == '1', _('Write blocked connections from outside to the log'), { adv: true, show: any });
		f.check('logout', _('Log Outgoing'), g('ban_logoutbound') == '1', _('Write blocked connections from your devices to the log'), { adv: true, show: any });
		f.check('logpre', _('Log Floods'), g('ban_logprerouting') == '1', _('Write slowed-down floods to the log'), { adv: true, show: any });
		[ [ 'ban_synlimit', _('New Connections Limit') ], [ 'ban_udplimit', _('UDP Limit') ], [ 'ban_icmplimit', _('Ping Limit') ] ].forEach(([ k, t ]) =>
			f.input(k, t, g(k) || '', { adv: true, show: any, placeholder: String(FLOOD[k]), validate: flood, help: _('Packets per second from the Internet; 0 switches the limit off. Raise it when you run a busy server.') }));

		return set.editor({
			flat: true,
			form: f,
			back: () => this.reload(),
			saved: () => this.reload(),
			save: (v) => {
				const put = (k, x) => set.put('banip', 'global', k, x);
				const flag = (k, x) => { if (x != (g(k) == '1')) put(k, x ? '1' : '0'); };
				/* lists this page does not know stay */
				const own = (x) => x == 'country' || BAD_FEEDS.indexOf(x) >= 0;
				const next = feeds.filter((x) => !own(x) && !all.some((a) => a.id == x)).concat(v.region ? [ 'country' ] : [], v.bad ? BAD_FEEDS : [], v.more);

				put('ban_feed', next);
				/* both directions for these; the other lists use their own */
				put('ban_feedinout', next.filter(own));
				if (v.region) put('ban_country', v.countries);
				if (v.policy != (g('ban_blockpolicy') || 'drop')) put('ban_blockpolicy', v.policy);
				flag('ban_nftcount', v.count);
				flag('ban_loginbound', v.login);
				flag('ban_logoutbound', v.logout);
				flag('ban_logprerouting', v.logpre);
				Object.keys(FLOOD).forEach((k) => put(k, v[k]));
				put('ban_enabled', any(v) ? '1' : '0');
			}
		});
	},

	/* own allowed and blocked addresses (banIP's list files) */
	editLists() {
		const f = new set.Form();
		const area = (key, label, text, help) => {
			const box = E('textarea', { 'class': 'cbi-input-textarea', 'rows': 10, 'spellcheck': 'false', 'aria-label': label, 'placeholder': '198.51.100.0/24 # note', 'input': () => f.changed() }, [ text || '' ]);

			f.add({ key, ctl: box, get: () => box.value, help }, label);
		};

		area('allow', _('Always Allow'), this.lists.allow, _('Never blocked, whatever the lists say. One entry per line: an address, a subnet, a MAC address or a domain; # starts a note.'));
		area('block', _('Always Block'), this.lists.block, _('Blocked whenever threat blocking is on.'));
		f.text('', set.info(_('Save puts these two lists to use right away. They do not wait under Unsaved Changes.')));

		cui.drawer(_('Own Address Lists'), () => this.own(f, (v) => callListsSet(v.allow, v.block).catch((e) => { console.warn(e); return {}; }).then((r) => {
			if (r.error == 'line')
				throw new Error((r.list == 'allow' ? _('Always Allow, line %d is not an address, subnet, MAC address or domain.') : _('Always Block, line %d is not an address, subnet, MAC address or domain.')).format(r.line));
			if (!r.ok) throw problem(r);

			this.lists.allow = v.allow;
			this.lists.block = v.block;

			if (!this.banOn()[1])
				return _('Saved. The lists are used once threat blocking is on.');

			return done(callAction('reload')).then(() => _('Saved. The router is loading the lists.'), () => _('Saved, but the router is busy. Use Update Now in a minute.'));
		})));
	},

	/* ask until get() has an answer (every 2 s, a minute at most) */
	wait(get) {
		const next = (n) => new Promise((ok) => window.setTimeout(ok, 2000)).then(() => set.quiet(callThreat(), {})).then((t) => get(t) || (n > 0 ? next(n - 1) : Promise.reject(problem({ error: 'busy' }))));

		return next(30);
	},

	/* what was blocked, by list */
	report() {
		const body = E('div', {}, [ E('p', { 'class': 'spinning' }, [ _('Collecting the numbers…') ]) ]);
		const n = (x) => (+x || 0).toLocaleString();
		const label = (x) => (this.lists.feeds || []).filter((q) => q.id == x.replace(/[._]v[46].*$/, ''))[0]?.descr || x.replace(/[._]/g, ' ');

		cui.drawer(_('Blocked Traffic'), () => body);
		done(callAction('report')).then(() => this.wait((t) => t.report)).then((r) => dom.content(body, [
			E('p', { 'class': 'u-muted' }, [ _('Since the lists were last loaded, as of %s.').format(r.time || '-') ]),
			uci.get('banip', 'global', 'ban_nftcount') == '1' ? '' : set.info(_('Count Hits is off, so only floods and invalid packets are counted. Switch it on under Advanced.')),
			set.table([
				[ _('List'), (s) => label(s.name) ],
				[ _('Entries'), (s) => n(s.count) ],
				[ _('In'), (s) => n(s.in) ],
				[ _('Out'), (s) => n(s.out) ]
			], r.sets.slice().sort((a, b) => b.in + b.out - a.in - a.out), null, _('No lists are loaded.')),
			set.table([ [ _('Slowed or Dropped'), (x) => x[0] ], [ _('Packets'), (x) => n(x[1]) ] ],
				[ [ _('Connection floods'), r.syn ], [ _('UDP floods'), r.udp ], [ _('Ping floods'), r.icmp ], [ _('Invalid packets'), r.invalid ] ])
		]), (e) => dom.content(body, E('p', { 'class': 'u-bad' }, [ e.message ])));
	},

	/* is an address on one of the lists? */
	search() {
		const f = new set.Form();
		const out = E('div', { 'role': 'status' });

		f.input('ip', _('IP Address'), '', { placeholder: '198.51.100.7', validate: (v) => data.isIp(v) ? null : PROBLEM.address });

		cui.drawer(_('Check an Address'), () => E('div', {}, [ this.own(f, (v) => {
			dom.content(out, '');

			return done(callSearch(v.ip)).then(() => this.wait((t) => t.search)).then((r) => {
				dom.content(out, set.info(r.sets.length ? _('%s is blocked or allowed by: %s.').format(v.ip, r.sets.join(', ')) : _('%s is on none of the lists.').format(v.ip)));
			});
		}, _('Check')), out ]));
	},

	content() {
		const cfg = uci.get('adblock-fast', 'config');

		if (!cfg)
			return [ set.info(_('The content filter settings could not be read. Reload this page to try again.')) ];

		const on = cfg.enabled == '1';
		const f = new set.Form();
		const cats = [
			[ 'cortex_ads', _('Ads and Trackers'), _('Block advertising and tracking domains') ],
			[ 'cortex_malware', _('Malware and Scams'), _('Block known malicious and phishing domains') ],
			[ 'cortex_adult', _('Adult Content'), _('Block pornography sites') ],
			[ 'cortex_gambling', _('Gambling'), _('Block betting and casino sites') ],
			[ 'cortex_social', _('Social Media'), _('Block Facebook, Instagram, TikTok and similar') ]
		].filter(([ id ]) => uci.get('adblock-fast', id));
		/* one domain per line or separated by spaces */
		const domains = (key, label, opt) => {
			const box = E('textarea', { 'class': 'cbi-input-textarea', 'rows': 3, 'aria-label': label, 'placeholder': 'example.com',
				'input': () => f.changed() }, [ L.toArray(cfg[opt]).join('\n') ]);

			f.add({ key: key, ctl: box, get: () => box.value.trim(), set: (v) => { box.value = v || ''; },
				validate: (v) => v.split(/\s+/).filter(Boolean).every((d) => DOMAIN.test(d)) ? null : _('Enter domain names, such as example.com.') }, label);
		};
		const lists = uci.sections('adblock-fast', 'file_url').filter((s) => !isCategory(s['.name']));

		f.check('adblock', _('Content Filter'), on, _('Filter domains for every device'), { toggle: true,
			help: _('Blocked domains do not resolve. Devices with their own DNS server are covered by Redirect DNS (under DNS). Apps using encrypted DNS or a VPN get around it.') });
		cats.forEach(([ id, label, text ]) => f.check(id, label, uci.get('adblock-fast', id, 'enabled') != '0', text, { toggle: true, show: (v) => v.adblock }));
		domains('block', _('Also Block'), 'blocked_domain');
		domains('allow', _('Always Allow'), 'allowed_domain');
		this.adbStat = E('span', { 'role': 'status' });
		f.text(_('Status'), this.adbStat);
		f.text('', set.info(_('Once a change is applied, the lists reload for about a minute, and DNS pauses briefly. The filter covers every device; single devices cannot be left out.')));

		return [ set.editor({
			flat: true,
			form: f,
			back: () => this.reload(),
			saved: () => this.reload(),
			save: (v) => {
				set.put('adblock-fast', 'config', 'enabled', v.adblock ? '1' : '0');
				if (v.adblock)
					cats.forEach(([ id ]) => set.put('adblock-fast', id, 'enabled', v[id] ? '1' : '0'));
				set.put('adblock-fast', 'config', 'blocked_domain', v.block.split(/\s+/).filter(Boolean));
				set.put('adblock-fast', 'config', 'allowed_domain', v.allow.split(/\s+/).filter(Boolean));
			}
		}), E('div', { 'class': 'u-doh-list' }, [
			set.table([
				[ _('More Lists'), (s) => E('span', {}, [ E('strong', {}, [ s.name || hostOf(s.url) ]), E('div', { 'class': 'u-muted' }, [ hostOf(s.url) || '-' ]) ]) ],
				[ _('Action'), (s) => s.action == 'allow' ? _('Allow') : _('Block') ],
				[ _('Status'), (s) => set.status(s.enabled != '0') ]
			], lists, (s) => this.editList(s), _('No other lists.')),
			E('button', { 'type': 'button', 'class': 'btn u-doh-add', 'click': () => this.editList(null) }, [ _('Add List') ])
		]) ];
	},

	/* a list by its web address: domains to block, or to let through */
	editList(s) {
		const f = new set.Form();
		const taken = uci.sections('adblock-fast', 'file_url').filter((x) => x['.name'] != s?.['.name']).map((x) => x.url);

		f.input('name', _('Name'), s?.name || '', { validate: (v) => v && v.length <= 60 ? null : _('Enter a name of at most 60 characters.') });
		f.input('url', _('List URL'), s?.url || '', { placeholder: 'https://example.com/domains.txt', help: _('A text file with domains, a hosts file or an ad-block list.'),
			validate: (v) => v == s?.url ? null : !/^https:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?\/[^\s'"`$\\;|<>]*$/.test(v) ? _('Enter an https:// address, e.g. https://example.com/domains.txt.') : taken.indexOf(v) >= 0 ? _('This list is already there.') : null });
		f.radios('action', _('Action'), s?.action == 'allow' ? 'allow' : 'block', [ [ 'block', _('Block') ], [ 'allow', _('Allow') ] ]);
		f.check('enabled', _('Enabled'), s ? s.enabled != '0' : true);

		cui.drawer(s ? s.name || _('List') : _('Add List'), (close) => set.editor({
			title: s ? s.name || _('List') : _('Add List'), creating: !s, saveLabel: !s ? _('Add') : null, form: f,
			back: () => { close(); this.reload(); },
			saved: () => { close(); this.reload(); },
			save: (v) => {
				const sid = s ? s['.name'] : uci.add('adblock-fast', 'file_url');
				const put = (k, x) => set.put('adblock-fast', sid, k, x);

				put('name', v.name);
				if (v.url != s?.url) {
					put('url', v.url);
					put('size', null);
				}
				put('action', v.action);
				if (!s || v.enabled != (s.enabled != '0')) put('enabled', v.enabled ? '1' : '0');
			},
			remove: s ? () => uci.remove('adblock-fast', s['.name']) : null,
			removeLabel: _('Remove List'), removeText: s ? _('Remove the list %s?').format(s.name || hostOf(s.url)) : null
		}));
	},

	/* when both kinds of lists are downloaded again */
	updates() {
		const f = new set.Form();
		/* cortex.lists, written to the crontab by /etc/init.d/cortex-filter;
		   without it what the crontab says */
		const u = uci.get('cortex', 'lists');
		const s = u ? { mode: u.mode, hour: +u.hour, minute: +u.minute, weekday: +u.weekday } : this.ban.schedule || { mode: 'off', hour: 4, minute: 30, weekday: 0 };
		const pad = (x) => String(x).padStart(2, '0');
		const days = [ _('Sunday'), _('Monday'), _('Tuesday'), _('Wednesday'), _('Thursday'), _('Friday'), _('Saturday') ];

		f.radios('mode', _('Automatic Update'), s.mode, [ [ 'off', _('Off') ], [ 'daily', _('Daily') ], [ 'weekly', _('Weekly') ] ], { help: _('Without it the lists are only loaded when the router starts and after a change.') });
		f.select('weekday', _('Day'), s.weekday, days.map((t, i) => [ i, t ]), { show: (v) => v.mode == 'weekly' });
		f.input('time', _('Time'), `${pad(s.hour)}:${pad(s.minute)}`, { show: (v) => v.mode != 'off', placeholder: '04:30', validate: (v) => hhmm(v) ? null : _('Use hh:mm.'), help: _('DNS pauses briefly during an update.') });

		return set.editor({
			flat: true,
			form: f,
			back: () => this.reload(),
			saved: () => this.reload(),
			save: (v) => {
				const [ h, m ] = hhmm(v.time) || [ 4, 30 ];

				if (!u)
					uci.add('cortex', 'lists', 'lists');
				Object.entries({ mode: v.mode, hour: h, minute: m, weekday: +v.weekday }).forEach(([ k, x ]) => set.put('cortex', 'lists', k, String(x)));
			}
		});
	},

	draw() {
		/* these act on what is in use */
		const onB = this.banOn()[1], onF = this.filterOn()[1];

		this.banStat = this.adbStat = null;
		dom.content(this.root, [
			set.box(_('Threat Management'), 'shield', [
				E('p', { 'class': 'u-muted' }, [ _('Block countries and known malicious addresses.') ]),
				this.threats()
			], [
				onB ? [ _('Update Now'), () => this.act(done(callAction('reload')), _('The router is loading the lists again.')) ] : null,
				[ _('Own Address Lists'), () => this.editLists() ],
				onB ? [ _('Blocked Traffic'), () => this.report() ] : null,
				onB ? [ _('Check an Address'), () => this.search() ] : null
			]),
			set.box(_('DNS'), 'lock', [
				E('p', { 'class': 'u-muted' }, [ _('Encrypted DNS (DNS over HTTPS) for the router and every device, and DNS redirection for devices with their own DNS server.') ]),
				...this.encDns()
			]),
			set.box(_('Content Filter'), 'ban', [
				E('p', { 'class': 'u-muted' }, [ _('Block categories of websites for every device, with DNS-level lists.') ]),
				...this.content()
			], onF ? [
				[ _('Update Now'), () => this.act(this.filter('dl'), _('The router is downloading the lists again.')) ],
				[ _('Pause for a Minute'), () => this.act(this.filter('pause'), _('The content filter is paused and starts again by itself.')) ]
			] : null),
			set.box(_('List Updates'), 'refresh-cw', [
				E('p', { 'class': 'u-muted' }, [ _('Threat lists and content filter lists change every day. Fetch them again on a schedule.') ]),
				this.updates()
			])
		]);
		this.stat();
	},

	filter: (action) => callFilter('adblock-fast', action).catch((e) => { console.warn(e); return false; }).then((ok) => { if (!ok) throw problem(); }),

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
