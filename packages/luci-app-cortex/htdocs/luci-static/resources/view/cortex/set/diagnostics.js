'use strict';
'require view';
'require dom';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.ui as cui';
'require cortex.system as sys';

/*
 * Settings > System > Diagnostics: ping, route and name tests with live
 * output, the running processes, and the active connections. Tests run as
 * jobs of zentra.system, which checks every input and ends each one after
 * two minutes at the latest.
 * Licensed to the public under the Apache License 2.0.
 */

const TABS = [ { id: 'tests', label: _('Tests') }, { id: 'processes', label: _('Processes') }, { id: 'connections', label: _('Connections') } ];
const MAX_OUT = 60000;

return view.extend({
	load: () => Promise.all([ sys.status().catch(() => ({})), sys.useStyles(), set.loadOpt([ 'network', 'firewall' ]) ]),

	render([ status ]) {
		const hash = location.hash.slice(1);

		this.status = status || {};
		this.tab = TABS.some((t) => t.id == hash) ? hash : 'tests';
		this.body = E('div');
		this.show();
		data.poll(() => this.refresh?.() ?? Promise.resolve(), 5);
		window.addEventListener('pagehide', () => { if (this.running) sys.diagStop(this.running); });

		return sys.page([ cui.cap(TABS, this.tab, (id) => { this.tab = id; history.replaceState(null, '', `#${id}`); this.show(); }), this.body ]);
	},

	show() {
		this.refresh = null;
		if (this.tab == 'tests')
			dom.content(this.body, this.testPage ??= this.tests());
		else
			this[this.tab]();
	},

	tests() {
		const f = new set.Form();
		const wans = sys.wanChoices();
		const out = E('pre', { 'class': 'u-slot-out', 'role': 'log', 'aria-label': _('Result'), 'tabindex': 0, 'hidden': '' });
		const msg = sys.message();
		const max = this.status.ping_max || 100;

		f.radios('tool', _('Test'), 'ping', [ [ 'ping', _('Ping') ], [ 'traceroute', _('Trace Route') ], [ 'dns', _('DNS Lookup') ] ]);
		f.input('host', _('Address or Name'), '', { placeholder: 'example.net', validate: (v) => v && !/[\s]/.test(v) && v[0] != '-' ? null : _('Enter an address or a name.') });
		f.input('count', _('Number of Pings'), '5', { show: (v) => v.tool == 'ping', validate: (v) => /^\d+$/.test(v) && +v >= 1 && +v <= max ? null : _('Enter a number from 1 to %d.').format(max) });
		f.select('family', _('IP Version'), '0', [ [ '0', _('Automatic') ], [ '4', 'IPv4' ], [ '6', 'IPv6' ] ], { show: (v) => v.tool != 'dns' });
		f.select('type', _('Record Type'), 'A', (this.status.dns_types || [ 'A' ]).map((t) => [ t, t ]), { show: (v) => v.tool == 'dns' });
		f.input('server', _('DNS Server'), '', { placeholder: _('This router'), show: (v) => v.tool == 'dns', validate: (v) => !v || set.isIp(v) ? null : _('Enter an IP address.') });
		if (wans.length > 1)
			f.select('wan', _('Internet Connection'), '', [ [ '', _('Automatic') ] ].concat(wans));

		const start = sys.button(_('Start'), async () => {
			if (!f.validate() || this.running) return;

			const v = f.values();

			start.hidden = true;
			stop.hidden = false;
			out.hidden = false;
			out.textContent = '';
			msg.say(_('Running…'));
			try {
				const { id } = await sys.answer(sys.diagStart(v.tool, v.host, +v.family, +v.count || 5, v.type, v.server, v.wan || ''));

				this.running = id;
				const r = await sys.follow(id, (t) => {
					const end = out.scrollHeight - out.scrollTop - out.clientHeight < 30;

					out.textContent = (out.textContent + t).slice(-MAX_OUT);
					if (end) out.scrollTop = out.scrollHeight;
				});

				if (r.code == 143) msg.say(_('Stopped.'));
				else if (r.code == 124) msg.say(_('Ended after two minutes.'));
				else msg.say(r.code == 0 ? _('Done.') : _('No answer, or the test failed.'), r.code != 0);
			}
			catch (e) { msg.say(e.message, true); }
			this.running = null;
			start.hidden = false;
			stop.hidden = true;
			stop.disabled = false;
		}, 'cbi-button-positive');
		const stop = sys.button(_('Stop'), () => { if (this.running) { stop.disabled = true; sys.diagStop(this.running).catch(() => { stop.disabled = false; }); } });

		stop.hidden = true;
		f.text('', E('span', {}, [ start, stop ]));
		f.node.addEventListener('keydown', (ev) => { if (ev.key == 'Enter' && ev.target.matches('input[type="text"]')) start.click(); });
		f.refresh();

		return E('div', {}, [ f.node, msg.node, out ]);
	},

	/* a live table over an answer of the router */
	live(table, call, use, extra) {
		const note = E('p', { 'class': 'u-tbl-note', 'role': 'status' });
		let q = '', rows = [];
		const draw = () => table.update(rows.filter((r) => !q || r.find.indexOf(q) >= 0), !!q);
		const load = () => sys.answer(call()).then((r) => { rows = use(r); note.textContent = ''; draw(); }, () => {
			note.textContent = _('The router did not answer. Showing the last values.');
		});

		/* u-list: app.css shows the rows as cards on a phone */
		const list = E('div', { 'class': window.matchMedia('(max-width: 768px)').matches ? 'u-list' : null }, [ table.node, E('div', { 'class': 'u-tbl-bar' }, [ table.foot, note ]) ]);

		dom.content(this.body, [ cui.search(_('Search'), (s) => { q = s; draw(); }), extra || '', list ]);
		this.refresh = load;
		load();
	},

	processes() {
		this.live(new cui.Table([
			{ key: 'cmd', title: _('Process'), fixed: true, m: 'name' },
			{ key: 'cpu', title: _('CPU'), m: 'sub', value: (r) => r.cpu, render: (r) => `${r.cpu}%` },
			{ key: 'mem', title: _('Memory'), m: 'sub', value: (r) => r.mem, render: (r) => `${r.mem}%` },
			{ key: 'user', title: _('User') },
			{ key: 'pid', title: _('ID') }
		], { id: 'processes', rowKey: 'pid', noun: _('Processes') }), sys.processes,
			(r) => r.processes.map(([ pid, user, cpu, mem, cmd ]) => ({ pid, user, cpu, mem, cmd, find: `${cmd} ${user} ${pid}`.toLowerCase() })).sort((a, b) => b.cpu - a.cpu));
	},

	connections() {
		const top = E('div'), end = (a, p) => p ? `${String(a).includes(':') ? `[${a}]` : a}:${p}` : a;

		this.live(new cui.Table([
			{ key: 'src', title: _('From'), fixed: true, m: 'name' },
			{ key: 'dst', title: _('To'), m: 'sub' },
			{ key: 'proto', title: _('Protocol') },
			{ key: 'bytes', title: _('Traffic'), m: 'sub', value: (r) => r.bytes, render: (r) => data.fmtBytes(r.bytes) },
			{ key: 'left', title: _('Expires In'), value: (r) => r.left, render: (r) => data.fmtDuration(r.left) }
		], { id: 'connections', rowKey: 'id', noun: _('Connections') }), sys.connections, (r) => {
			dom.content(top, set.box(_('Most Active'), 'activity', [
				sys.help(r.total > r.list.length ? _('%d connections. The list below shows the %d with the most traffic.').format(r.total, r.list.length) : _('%d connections.').format(r.total)),
				set.table([ [ _('Address'), (t) => t.src ], [ _('Connections'), (t) => String(t.count) ], [ _('Traffic'), (t) => data.fmtBytes(t.bytes) ] ], r.talkers.slice(0, 8), null, _('No connections.'))
			], null, 'diag-top'));

			return r.list.map(([ proto, a, ap, b, bp, bytes, left ]) => ({ id: [ proto, a, ap, b, bp ].join(' '), proto: String(proto || '').toUpperCase(), src: end(a, ap), dst: end(b, bp), bytes: bytes || 0, left: left || 0,
				find: `${end(a, ap)} ${end(b, bp)} ${proto}`.toLowerCase() }));
		}, top);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
