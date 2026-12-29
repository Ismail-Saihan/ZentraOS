'use strict';
'require baseclass';
'require dom';
'require rpc';
'require ui';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.wifiwan as wifiwan';

/*
 * Zentra Lifeline on the Dashboard: a saved WiFi network (a phone's hotspot,
 * or another WiFi) as backup internet. The watcher is /usr/sbin/zentra-lifeline
 * (its switching rules: zentra.lifeline). The card is a window in the middle:
 * what it is doing now, the saved networks, and adding one in two steps
 * (choose it, type its password). Settings are uci zentra-lifeline and come
 * into use from Unsaved Changes, which the card opens; Connect and
 * Disconnect act at once. Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'zentra.lifeline', method: 'status', expect: { '': {} }, reject: true });
const callConnect = rpc.declare({ object: 'zentra.lifeline', method: 'connect', params: [ 'id' ] });
const callDisconnect = rpc.declare({ object: 'zentra.lifeline', method: 'disconnect' });
const callChanges = rpc.declare({ object: 'uci', method: 'changes', expect: { changes: {} } });

const CONF = 'zentra-lifeline';
const MAX_NETWORKS = 8;
/* the watcher warns at this share of a data limit (zentra.lifeline WARN_PCT) */
const WARN_PCT = 80;

const WHY = {
	not_found: _('That network is not in range. Is the hotspot on?'),
	no_join: _('Could not join. Check the password and that the hotspot is on.'),
	no_address: _('Joined, but that network gave no address.'),
	lost: _('The connection was lost.')
};

const usedText = (n) => n.limit
	? (n.period == 'day' ? _('%s of %s today') : _('%s of %s this month')).format(data.fmtBytes(n.bytes), data.fmtBytes(n.limit * 1000000))
	: (n.period == 'day' ? _('%s used today') : _('%s used this month')).format(data.fmtBytes(n.bytes));
const nearLimit = (n) => n.limit > 0 && !n.anyway && n.bytes >= n.limit * 10000 * WARN_PCT;
const button = (label, cls, fn) => E('button', { 'type': 'button', 'class': `btn ${cls || ''}`, 'click': fn }, [ label ]);
const link = (label, cls, fn) => E('button', { 'type': 'button', 'class': `u-link ${cls || ''}`, 'click': fn }, [ label ]);
const current = (st) => (st.networks || []).filter((n) => n.id == st.id)[0];

/* the state as [ colour, headline, explanation ] */
function headline(st) {
	switch (st.phase) {
	case 'active': return [ 'on', _('Internet through %s').format(st.ssid), st.internet === false ? _('Your main connection is down. It switches back by itself.') : _('Connected by hand. Your main connection is working.') ];
	case 'connecting': return [ 'busy', _('Connecting to %s…').format(st.ssid), _('Usually about 10 seconds.') ];
	case 'searching': return [ 'busy', _('Looking for a saved network…'), WHY[st.error] || _('Your main connection is down. Turn your hotspot on.') ];
	case 'limit': return [ 'bad', _('Data limit reached'), _('The backup stays off until the next period.') ];
	case 'standby': return st.error ? [ 'bad', _('Not connected'), WHY[st.error] ]
		: st.held ? [ '', _('Disconnected'), _('Stays off until the main connection has been back.') ]
			: [ 'ok', _('Ready'), _('Your main connection is working.') ];
	}

	return [ '', _('Off'), _('Turn it on to use a saved network when the internet is down.') ];
}

const bars = (signal) => {
	const n = signal >= -55 ? 3 : signal >= -70 ? 2 : 1;

	return E('span', { 'class': 'u-ll-bars', 'title': n == 3 ? _('Strong signal') : n == 2 ? _('Good signal') : _('Weak signal') },
		[ 1, 2, 3 ].map((i) => E('i', { 'class': i <= n ? 'on' : '' })));
};

return baseclass.extend({
	/* the Dashboard's line: hidden where the router cannot tell (cloud view).
	   moved(): the internet changed its way out */
	widget(moved) {
		const state = E('span', {}, [ '' ]);
		const node = E('div', { 'class': 'u-kv', 'hidden': '' }, [ link(_('Lifeline'), '', () => this.open()), state ]);
		let was = null;
		const poll = () => callStatus().then((st) => {
			const cur = current(st);
			const on = st.phase == 'active';

			node.hidden = false;
			state.className = on ? (cur && nearLimit(cur) ? 'u-dwarn' : 'u-dok') : st.phase == 'limit' ? 'u-bad' : '';
			dom.content(state, [ on ? [ st.ssid, cur ? ` · ${data.fmtBytes(cur.bytes)}` : '' ].join('') : headline(st)[1] ]);
			if (was != null && was != on)
				moved?.();
			was = on;
		}).catch(() => { node.hidden = true; });

		data.poll(poll, 3);
		poll();

		return { node };
	},

	open() {
		return Promise.all([ uci.load([ CONF, 'wireless' ]), set.useStyles() ]).then(() => {
			this.body = E('div', { 'class': 'u-ll' });
			this.view = 'home';
			ui.showModal(_('Zentra Lifeline'), [ this.body ], 'u-ll-modal');

			return this.refresh().then(() => this.watch(this.body));
		});
	},

	/* the state again every other second, while this window is open */
	watch(body) {
		window.setTimeout(() => {
			if (!body.isConnected || this.body != body)
				return;
			(this.view == 'home' ? this.refresh() : Promise.resolve()).then(() => this.watch(body));
		}, 2000);
	},

	refresh() {
		return Promise.all([ callStatus().catch(() => ({ phase: 'off', networks: [] })), callChanges().catch(() => ({})) ]).then(([ st, changes ]) => {
			if (this.view != 'home')
				return;

			const seen = JSON.stringify([ st, changes ]);

			/* nothing new: leave the window as it is, so nothing flickers */
			if (seen != this.seen || !this.body.firstChild) {
				this.seen = seen;
				dom.content(this.body, this.home(st, changes));
			}
		});
	},

	show(view, nodes) {
		this.view = view;
		this.seen = null;
		dom.content(this.body, nodes || []);
		if (view == 'home')
			this.refresh();
	},

	/* saved, then shown with its Apply button: nothing is in use before that */
	stage() {
		return uci.save().then(() => this.show('home'));
	},

	home(st, changes) {
		const saved = uci.sections(CONF, 'network');
		const enabled = uci.get(CONF, 'main', 'enabled') == '1';
		const waiting = (changes[CONF] || []).length > 0;
		const others = Object.keys(changes).filter((c) => c != CONF && changes[c].length).length > 0;
		const [ tone, title, text ] = headline(st);

		const rows = saved.map((s, i) => {
			const n = (st.networks || []).filter((x) => x.id == s['.name'])[0];
			const active = st.id == s['.name'] && (st.phase == 'active' || st.phase == 'connecting');
			const full = n?.limit && n.bytes >= n.limit * 1000000;
			const act = (p) => (ev) => { ev.target.disabled = true; p(); };

			return E('li', { 'class': active ? 'on' : '' }, [
				E('div', { 'class': 'u-ll-net' }, [
					E('strong', {}, [ s.ssid || '?' ]),
					E('span', { 'class': n && nearLimit(n) ? 'u-dwarn' : 'u-muted' }, [ n ? usedText(n) : _('Not in use yet') ]),
					n?.limit ? E('span', { 'class': 'u-ll-meter' }, [ E('i', { 'style': `width:${Math.min(100, n.bytes / (n.limit * 10000))}%` }) ]) : ''
				]),
				E('div', { 'class': 'u-ll-acts' }, [
					!n ? '' : active ? button(_('Disconnect'), '', act(() => callDisconnect()))
						: button(full ? _('Connect anyway') : _('Connect'), 'cbi-button-action', act(() => callConnect(s['.name']))),
					E('span', {}, [
						i ? link(_('Move up'), '', () => { uci.move(CONF, s['.name'], saved[i - 1]['.name'], false); this.stage(); }) : '',
						link(_('Remove'), 'u-bad', () => { uci.remove(CONF, s['.name']); this.stage(); })
					])
				])
			]);
		});

		const toggle = E('input', { 'type': 'checkbox', 'class': 'u-toggle', 'role': 'switch', 'checked': enabled ? '' : null, 'change': (ev) => {
			this.putEnabled(ev.target.checked);
			this.stage();
		} });

		return [
			E('div', { 'class': `u-ll-state ${tone}` }, [ E('i'), E('div', {}, [ E('strong', {}, [ title ]), E('span', {}, [ text ]) ]) ]),
			waiting ? E('div', { 'class': 'u-ll-apply' }, [
				E('span', {}, [ others ? _('Saved, not in use yet. Applying also applies your other unsaved changes.') : _('Saved, not in use yet.') ]),
				button(_('Review and apply'), 'cbi-button-positive important', () => { ui.hideModal(); ui.changes.init().then(() => ui.changes.displayChanges()); })
			]) : '',
			saved.length ? E('label', { 'class': 'u-ll-switch' }, [ E('span', {}, [ _('Switch automatically when the internet is down') ]), toggle ]) : '',
			saved.length ? E('ul', { 'class': 'u-ll-list' }, [ ...rows ]) : E('p', { 'class': 'u-muted' }, [ _('Add your phone\'s hotspot or another WiFi. The router uses it when your internet is down.') ]),
			saved.length < MAX_NETWORKS ? button(_('+ Add a network'), saved.length ? 'u-ll-add' : 'u-ll-add cbi-button-positive important', () => this.choose()) : '',
			E('details', { 'class': 'u-ll-how' }, [
				E('summary', {}, [ _('How it switches, and the front light') ]),
				E('ul', {}, [
					E('li', {}, [ _('To the backup: about 5 seconds after the cable is out, or 15 seconds after the internet stops answering. Joining takes about 10 seconds more.') ]),
					E('li', {}, [ _('Back: when the main internet has worked for a minute without a break. A line that keeps failing has to prove itself longer, up to 5 minutes.') ]),
					E('li', {}, [ _('Networks are tried from the top. One that cannot be joined is left for 5 minutes; one at its data limit is skipped.') ]),
					E('li', {}, [ _('Front Internet light: green means your main internet works, pulsing red means Lifeline is in use, steady red means no internet.') ]),
					E('li', {}, [ _('WiFi devices may drop for a few seconds at each switch. On an iPhone, keep the Personal Hotspot screen open while it connects.') ])
				])
			]),
			E('div', { 'class': 'u-ll-foot' }, [ button(_('Close'), '', ui.hideModal) ])
		];
	},

	putEnabled(on) {
		if (uci.get(CONF, 'main') == null)
			uci.add(CONF, 'lifeline', 'main');
		set.put(CONF, 'main', 'enabled', on ? '1' : '0');
	},

	/* step 1: which network */
	choose() {
		const list = E('ul', { 'class': 'u-ll-pick' });
		const msg = E('p', { 'class': 'spinning' }, [ _('Looking for networks. Turn your hotspot on…') ]);
		const again = button(_('Search again'), '', () => this.choose());

		this.show('choose', [
			E('h5', {}, [ _('Choose a network') ]), msg, list,
			E('div', { 'class': 'u-ll-foot' }, [ link(_('Type the name instead'), '', () => this.password(null)), again, button(_('Back'), '', () => this.show('home')) ])
		]);
		again.disabled = true;

		/* as Settings > Internet searches, on every radio that is on */
		Promise.all(wifiwan.radios().filter((r) => !r.disabled).map((r) => wifiwan.scan(r.name))).then((all) => {
			const found = {};

			all.flat().forEach((x) => {
				if (x.enc && (!found[x.ssid] || x.signal > found[x.ssid].signal)) found[x.ssid] = x;
			});

			const nets = Object.values(found).sort((a, b) => b.signal - a.signal);

			msg.classList.remove('spinning');
			dom.content(msg, [ nets.length ? '' : _('Nothing found. Is the hotspot on?') ]);
			dom.content(list, nets.map((x) => E('li', {}, [ E('button', { 'type': 'button', 'click': () => this.password(x) }, [
				bars(x.signal), E('strong', {}, [ x.ssid ]),
				E('span', { 'class': 'u-muted' }, [ `${String(x.band).replace('g', '').replace(/^2$/, '2.4')} GHz${x.enc == 'none' ? ` · ${_('Open')}` : ''}` ])
			]) ])));
		}, () => {
			msg.classList.remove('spinning');
			dom.content(msg, [ _('The router could not search.') ]);
		}).finally(() => again.disabled = false);
	},

	/* step 2: its password, and a data limit if wanted. net: a found network, or null to type the name */
	password(net) {
		const f = new set.Form();
		const open = net?.enc == 'none';

		if (!net)
			f.input('ssid', _('Network name'), '', { trim: false, validate: (v) => set.vSSID(v) });
		if (!open)
			f.input('key', _('Password'), '', { password: true, trim: false,
				validate: (v) => !net && !v ? null : set.vPSK(v, net?.enc || 'psk2') });
		f.input('limit', _('Data limit in GB (optional)'), '', { placeholder: _('No limit'),
			validate: (v) => !v || (/^[0-9]{1,4}(\.[0-9]{1,2})?$/.test(v) && +v > 0) ? null : _('Enter a number such as 2 or 0.5.') });
		f.select('period', _('The limit counts'), 'month', [ [ 'month', _('each month') ], [ 'day', _('each day') ] ]);

		const save = () => {
			if (!f.validate())
				return;

			const v = f.values();
			const first = !uci.sections(CONF, 'network').length;
			const sid = uci.add(CONF, 'network');

			uci.set(CONF, sid, 'ssid', net ? net.ssid : v.ssid);
			uci.set(CONF, sid, 'encryption', open || !v.key ? 'none' : net?.enc || 'psk2');
			if (v.key) uci.set(CONF, sid, 'key', v.key);
			if (v.limit) {
				uci.set(CONF, sid, 'limit_mb', String(Math.round(+v.limit * 1000)));
				uci.set(CONF, sid, 'period', v.period);
			}
			/* the first network is added to be used */
			if (first) this.putEnabled(true);
			this.stage();
		};

		this.show('password', [
			E('h5', {}, [ net ? _('Join %s').format(net.ssid) : _('Add a network') ]),
			f.node,
			E('div', { 'class': 'u-ll-foot' }, [ button(_('Back'), '', () => this.choose()), button(_('Save'), 'cbi-button-positive important', save) ])
		]);
		f.node.querySelector('input')?.focus();
	}
});
