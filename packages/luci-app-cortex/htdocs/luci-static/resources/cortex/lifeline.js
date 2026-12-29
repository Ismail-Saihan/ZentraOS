'use strict';
'require baseclass';
'require dom';
'require rpc';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.ui as cui';
'require cortex.wifiwan as wifiwan';

/*
 * Zentra Lifeline on the Dashboard: a saved WiFi network (a phone's hotspot,
 * or another WiFi) as backup internet. The watcher is /usr/sbin/zentra-lifeline;
 * the saved networks are uci zentra-lifeline, which come into use from Unsaved
 * Changes like every other setting. Connect and Disconnect act at once.
 * Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'zentra.lifeline', method: 'status', expect: { '': {} }, reject: true });
const callConnect = rpc.declare({ object: 'zentra.lifeline', method: 'connect', params: [ 'id' ] });
const callDisconnect = rpc.declare({ object: 'zentra.lifeline', method: 'disconnect' });

const CONF = 'zentra-lifeline';
const MAX_NETWORKS = 8;
/* the watcher warns at this share of a data limit (zentra.lifeline WARN_PCT) */
const WARN_PCT = 80;

const WHY = {
	not_found: _('No saved network is in range.'),
	no_join: _('Could not join. Check the password and that the hotspot is on.'),
	no_address: _('Joined, but that network gave no address.'),
	lost: _('The connection was lost.')
};

const periodName = (p) => p == 'day' ? _('a day') : _('a month');
const usedText = (n) => n.limit
	? _('%s of %s %s').format(data.fmtBytes(n.bytes), data.fmtBytes(n.limit * 1000000), periodName(n.period))
	: _('%s used').format(data.fmtBytes(n.bytes));
const nearLimit = (n) => n.limit > 0 && !n.anyway && n.bytes >= n.limit * 10000 * WARN_PCT;

function stateText(st) {
	const cur = (st.networks || []).filter((n) => n.id == st.id)[0];

	switch (st.phase) {
	case 'standby': return WHY[st.error] || (st.held ? _('Disconnected until the internet is back') : _('Ready'));
	case 'searching': return WHY[st.error] ? `${WHY[st.error]} ${_('Looking again…')}` : _('Looking for a saved network…');
	case 'connecting': return _('Connecting to %s…').format(st.ssid);
	case 'active': return _('In use: %s').format(st.ssid) + (cur ? ` · ${usedText(cur)}` : '');
	case 'limit': return _('Stopped: data limit reached');
	}

	return _('Off');
}

return baseclass.extend({
	/* the Dashboard's line: hidden where the router cannot tell (cloud view) */
	widget() {
		const state = E('span', {}, [ '' ]);
		const node = E('div', { 'class': 'u-kv', 'hidden': '' }, [
			E('button', { 'type': 'button', 'class': 'u-link', 'click': () => this.open() }, [ _('Lifeline') ]), state ]);
		const poll = () => callStatus().then((st) => {
			const cur = (st.networks || []).filter((n) => n.id == st.id)[0];

			node.hidden = false;
			state.className = st.phase == 'active' ? (cur && nearLimit(cur) ? 'u-dwarn' : 'u-dok') : st.phase == 'limit' ? 'u-bad' : '';
			dom.content(state, [ stateText(st) ]);
		}).catch(() => { node.hidden = true; });

		data.poll(poll, 5);
		poll();

		return { node };
	},

	open() {
		return Promise.all([ uci.load([ CONF, 'wireless' ]), set.useStyles() ]).then(() => callStatus().catch(() => ({ networks: [] }))).then((st) => {
			cui.drawer(_('Zentra Lifeline'), (close) => this.panel(st, close));
		});
	},

	panel(st, close) {
		const saved = uci.sections(CONF, 'network');
		const live = (id) => (st.networks || []).filter((n) => n.id == id)[0];
		const again = () => { close(); this.open(); };
		const act = (p) => p.then(() => window.setTimeout(again, 6000));
		/* a removal or a new order is a setting like the others: saved, then confirmed */
		const stage = () => uci.save().then(again);

		const rows = saved.map((s, i) => {
			const n = live(s['.name']);
			const active = st.id == s['.name'] && (st.phase == 'active' || st.phase == 'connecting');

			return E('div', { 'class': 'u-kv' }, [
				E('span', {}, [ E('strong', {}, [ s.ssid || '?' ]), E('div', { 'class': 'u-muted' }, [ n ? usedText(n) : _('Waits under Unsaved Changes') ]) ]),
				E('span', { 'class': 'button-row' }, [
					!n ? '' : active ? E('button', { 'type': 'button', 'class': 'btn', 'click': (ev) => { ev.target.disabled = true; act(callDisconnect()); } }, [ _('Disconnect') ])
						: E('button', { 'type': 'button', 'class': 'btn', 'click': (ev) => { ev.target.disabled = true; act(callConnect(s['.name'])); } },
							[ n.limit && n.bytes >= n.limit * 1000000 ? _('Connect anyway') : _('Connect now') ]),
					i ? E('button', { 'type': 'button', 'class': 'u-link', 'click': () => { uci.move(CONF, s['.name'], saved[i - 1]['.name'], false); stage(); } }, [ _('Move up') ]) : '',
					E('button', { 'type': 'button', 'class': 'u-link u-bad', 'click': () => { uci.remove(CONF, s['.name']); stage(); } }, [ _('Remove') ])
				])
			]);
		});

		const f = new set.Form();
		const names = E('datalist', { 'id': 'u-lifeline-names' });
		const found = {};
		const scanMsg = E('span', { 'class': 'u-muted', 'role': 'status' });
		const scanBtn = E('button', { 'type': 'button', 'class': 'btn', 'click': () => {
			scanBtn.disabled = true;
			dom.content(scanMsg, [ _('Looking…') ]);
			/* as Settings > Internet searches, on every radio that is on */
			Promise.all(wifiwan.radios().filter((r) => !r.disabled).map((r) => wifiwan.scan(r.name))).then((all) => {
				all.flat().forEach((x) => {
					if (x.enc && (!found[x.ssid] || x.signal > found[x.ssid].signal)) found[x.ssid] = x;
				});

				const l = Object.values(found);
				dom.content(names, l.map((x) => E('option', { 'value': x.ssid }, [ `${x.band == '2g' ? '2.4' : String(x.band).replace('g', '')} GHz` ])));
				dom.content(scanMsg, [ l.length ? _('%d networks found. Choose one in the name box.').format(l.length) : _('Nothing found. Is the hotspot on?') ]);
			}, () => dom.content(scanMsg, [ _('The router could not search.') ])).finally(() => scanBtn.disabled = false);
		} }, [ _('Search for networks') ]);

		f.check('enabled', _('Lifeline'), uci.get(CONF, 'main', 'enabled') == '1', _('Use a saved network when the internet is down'), { toggle: true });

		const full = saved.length >= MAX_NETWORKS;

		if (!full) {
			const name = f.input('ssid', _('Add a network: its name'), '', { trim: false, placeholder: _('Your hotspot\'s name'),
				validate: (v) => v ? set.vSSID(v) : null });

			name.ctl.setAttribute('list', 'u-lifeline-names');
			f.input('key', _('Its password'), '', { password: true, trim: false,
				help: _('Leave empty for a network without a password.'),
				validate: (v, all) => all.ssid && v ? set.vPSK(v, 'psk2') : null });
			f.input('limit', _('Data limit in GB (optional)'), '', { placeholder: _('No limit'),
				validate: (v) => !v || (/^[0-9]{1,4}(\.[0-9]{1,2})?$/.test(v) && +v > 0) ? null : _('Enter a number such as 2 or 0.5.') });
			f.select('period', _('The limit counts'), 'month', [ [ 'month', _('each month') ], [ 'day', _('each day') ] ]);
		}

		const editor = set.editor({ flat: true, form: f, back: again, saved: again, save: (v) => {
			if (uci.get(CONF, 'main') == null)
				uci.add(CONF, 'lifeline', 'main');
			set.put(CONF, 'main', 'enabled', v.enabled ? '1' : '0');
			if (v.ssid) {
				const sid = uci.add(CONF, 'network');
				const seen = found[v.ssid];

				uci.set(CONF, sid, 'ssid', v.ssid);
				uci.set(CONF, sid, 'encryption', !v.key ? 'none' : seen && seen.enc != 'none' ? seen.enc : 'psk2');
				if (v.key) uci.set(CONF, sid, 'key', v.key);
				if (v.limit) {
					uci.set(CONF, sid, 'limit_mb', String(Math.round(+v.limit * 1000)));
					uci.set(CONF, sid, 'period', v.period);
				}
			}
		} });

		return E('div', {}, [
			set.info(_('When the internet is down, the router joins a saved network in range and uses it until the main connection is back. Turn the hotspot on yourself; on an iPhone, keep the Personal Hotspot screen open while it connects.')),
			E('div', { 'class': 'u-kv' }, [ E('span', {}, [ _('Now') ]), E('span', {}, [ stateText(st) ]) ]),
			...rows,
			full ? '' : E('div', { 'class': 'button-row' }, [ scanBtn, scanMsg ]),
			names,
			editor
		]);
	}
});
