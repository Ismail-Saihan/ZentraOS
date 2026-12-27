'use strict';
'require view';
'require dom';
'require fs';
'require ui';
'require cortex.data as data';
'require cortex.ui as cui';

/*
 * Logs: four tabs on one page. Events: the system log (logread) as a dense
 * table with a category, the message, a four-step severity bar and the
 * time. System, Kernel (dmesg) and Firewall (the packets the firewall
 * reports to the kernel log): the lines as they are. All four share the
 * search, the severity selector, live follow and the download.
 * Licensed to the public under the Apache License 2.0.
 */

const MAX = 500;

/* syslog priority -> 1 (info) .. 4 (error and worse) */
const LEVEL = { emerg: 4, alert: 4, crit: 4, err: 4, warn: 3, warning: 3, notice: 2, info: 1, debug: 1 };
const LEVEL_NAME = [ null, _('Info'), _('Notice'), _('Warning'), _('Error') ];

const CATEGORY = {
	kern: _('System'), user: _('Programs'), daemon: _('Services'), auth: _('Security'), authpriv: _('Security'),
	cron: _('Scheduler'), syslog: _('Logging'), mail: _('Services'), news: _('Services'), lpr: _('Services')
};

const TABS = [ { id: 'events', label: _('Events') }, { id: 'system', label: _('System') }, { id: 'kernel', label: _('Kernel') }, { id: 'firewall', label: _('Firewall') } ];

const readSystem = () => L.resolveDefault(fs.exec_direct('/sbin/logread'), null);
const readKernel = () => L.resolveDefault(fs.exec_direct('/bin/dmesg', [ '-r' ]), null);

/* a packet the firewall reported: "PREFIX IN=br-lan OUT=eth1 ... SRC=..." */
const PACKET = /\bIN=\S* OUT=\S* .*\bSRC=/;

/* syslog priority number -> 1 (info) .. 4 (error and worse) */
const numLevel = (n) => n <= 3 ? 4 : n == 4 ? 3 : n == 5 ? 2 : 1;

/* log text -> [{ level, text }], oldest first */
function systemLines(text) {
	return String(text || '').split('\n').filter(Boolean).map((l) => ({ level: LEVEL[cui.parseLog(l)?.prio] || 1, text: l }));
}

/* "<6>[   12.345678] message": the priority, seconds since the start */
function kernelLines(text) {
	const out = [];

	String(text || '').split('\n').filter(Boolean).forEach((l) => {
		const m = /^<(\d+)>(.*)$/.exec(l);

		if (m)
			out.push({ level: numLevel(+m[1] & 7), text: m[2] });
		else
			out.push({ level: out[out.length - 1]?.level || 1, text: l });
	});

	return out;
}

const WINDOWS = [ [ 1, '1D' ], [ 3, '3D' ], [ 7, '1W' ], [ 14, '2W' ], [ 30, '1M' ] ];

function eventType(program, msg) {
	if (program === 'netifd') {
		if (/link is down/i.test(msg)) return _('Network link down');
		if (/link is up/i.test(msg)) return _('Network link up');
		return _('Network interface');
	}
	if (program === 'hostapd') return _('WiFi access point');
	if (program === 'dnsmasq-dhcp' || program === 'odhcpd') return _('Address assignment');
	if (program === 'dropbear') return _('SSH');
	return program;
}

function parse(text) {
	const out = [];

	String(text || '').split('\n').forEach((l, i) => {
		/* the logread line format: cortex/ui.js parseLog() */
		const m = cui.parseLog(l);

		if (!m)
			return;

		const program = m.tag.replace(/\[\d+\]$/, '');

		out.push({
			id: i,
			t: m.t,
			facility: m.fac,
			cat: CATEGORY[m.fac] || m.fac,
			level: LEVEL[m.prio] || 1,
			prog: program,
			event: eventType(program, m.msg),
			msg: m.msg
		});
	});

	return out.reverse();
}

function sevBar(n) {
	return E('span', { 'class': `u-sev s${n}`, 'data-tip': LEVEL_NAME[n], 'role': 'img', 'aria-label': LEVEL_NAME[n] }, [ E('i'), E('i'), E('i'), E('i') ]);
}

function when(d) {
	const now = new Date();
	const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
	const diff = Math.round((day(now) - day(d)) / 86400000);
	const time = data.fmtDateTime(d.getTime() / 1000, { format: Object.assign({ second: '2-digit' }, data.TIMEOFDAY) });

	if (diff == 0) return `${_('Today at')} ${time}`;
	if (diff == 1) return `${_('Yesterday at')} ${time}`;

	return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`;
}

/* 10.6: the categories (no heading), then Events; severity is the
   four-bar selector above */
const GROUPS = [
	[ 'cat', _('Category'), (r) => r.cat ],
	[ 'event', _('Events'), (r) => r.event ]
];

return view.extend({
	load() {
		return Promise.all([ data.loadCss('system'), data.useStyles(), readSystem() ]).then((r) => r[2]);
	},

	render(text) {
		const hash = location.hash.slice(1);

		this.rows = parse(text);
		this.lines = systemLines(text);
		this.ok = text != null;
		this.query = '';
		this.filters = {};
		this.minLevel = 0;
		this.days = 1;
		this.follow = true;
		this.tab = TABS.some((t) => t.id == hash) ? hash : 'events';

		this.table = new cui.Table([
			{ key: 'cat', title: _('Category'), cls: 'u-c-cat' },
			{ key: 'event', m: 'sub', title: _('Event'), cls: 'u-c-prog' },
			/* LG05: one dense line per event; on phones the row wraps */
			{ key: 'msg', title: _('Description'), fixed: true, m: 'name', action: true, cls: 'u-c-msg' },
			{ key: 'level', title: _('Severity'), m: 'sub', render: (r) => sevBar(r.level) },
			{ key: 't', title: _('Date / Time'), m: 'sub', value: (r) => r.t.getTime(), render: (r) => when(r.t) }
		], { id: 'logs', rowKey: 'id', noun: _('Events'), onclick: (r) => this.detail(r),
			noData: [ _('No events yet'), _('The system log is empty.') ],
			unavailable: () => this.ok || this.rows.length ? null : [ _('Log unavailable'), _('The system log could not be read.') ] });

		this.groupsBox = E('div');
		this.failure = E('span', { 'role': 'status' });
		this.note = E('span');
		this.sev = E('div', { 'class': 'u-sevsel', 'role': 'group', 'aria-label': _('Minimum severity') }, [ 1, 2, 3, 4 ].map((n) =>
			E('button', { 'type': 'button', 'aria-label': `${LEVEL_NAME[n]}+`, 'data-tip': `${LEVEL_NAME[n]}+`,
				'click': () => { this.minLevel = (this.minLevel == n) ? 0 : n; this.draw(); } }, [ sevBar(n) ])));
		const search = cui.search(_('Search'), (q) => { this.query = q; this.draw(); });
		const ranges = E('div');
		const drawRanges = () => dom.content(ranges, cui.cap(WINDOWS.map(([ id, label ]) => ({ id, label })), this.days, (days) => {
			this.days = days;
			this.draw();
		}, 'u-cap-sm'));
		drawRanges();

		/* only for the table of events */
		this.eventTools = E('div', {}, [ ranges, this.groupsBox ]);
		this.columns = cui.links([ [ _('Customize Columns'), () => this.table.customize(), false, null, 'u-wide-only' ] ]);
		this.raw = E('pre', { 'class': 'u-logs-raw', 'role': 'log', 'tabindex': 0, 'aria-label': _('Log lines') });

		const side = cui.side([
			E('div', { 'class': 'u-logs-search' }, [ search,
				E('button', { 'type': 'button', 'class': 'u-iconbtn', 'aria-label': _('Refresh'), 'data-tip': _('Refresh'), 'click': () => this.refresh() }, [ data.icon('refresh-cw') ]) ]),
			this.sev,
			cui.toggle(_('Live'), true, (on) => { this.follow = on; if (on) this.refresh(); }),
			this.eventTools,
			cui.links([
				[ _('Download'), () => this.download() ],
				[ _('Clear Filters'), () => {
					search.querySelector('input').value = '';
					this.query = '';
					this.filters = {};
					this.minLevel = 0;
					this.days = 1;
					drawRanges();
					this.draw();
				} ]
			]),
			this.columns
		]);

		if (this.tab == 'events' || this.tab == 'system')
			this.draw();
		else
			this.refresh();
		data.poll(() => this.follow ? this.refresh() : Promise.resolve(), 5);

		return E('div', { 'class': 'u-list u-logs' }, [ side,
			cui.cap(TABS, this.tab, (id) => {
				this.tab = id;
				this.lines = [];
				history.replaceState(null, '', `#${id}`);
				this.refresh();
			}),
			this.table.node, this.raw, E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot,
			E('p', { 'class': 'u-tbl-note' }, [ this.failure, ' ', this.note ]) ]) ]);
	},

	detail(event) {
		ui.showModal([ event.event ], [
			...cui.kv([ [ _('Program'), event.prog ], [ _('Facility'), event.facility ], [ _('Severity'), LEVEL_NAME[event.level] ],
				[ _('Date / Time'), event.t.toLocaleString() ] ]),
			E('pre', {}, [ event.msg ]),
			E('div', { 'class': 'button-row' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]) ])
		]);
	},

	/* what is shown, as a file */
	download() {
		if (this.tab != 'events') {
			data.download(`${this.tab}-log.txt`, `${(this.shownLines || []).map((l) => l.text).join('\n')}\n`);
			return;
		}

		const header = [ _('Date / Time'), _('Category'), _('Event'), _('Program'), _('Severity'), _('Description') ];
		const rows = (this.filteredRows || []).map((r) => [ r.t.toISOString(), r.cat, r.event, r.prog, LEVEL_NAME[r.level], r.msg ]);
		cui.downloadCSV('events.csv', [ header, ...rows ]);
	},

	refresh() {
		const tab = this.tab;
		const kernel = tab == 'kernel' || tab == 'firewall';

		if (this.pending == tab)
			return Promise.resolve();
		this.pending = tab;

		return (kernel ? readKernel() : readSystem()).then((text) => {
			/* another tab was opened meanwhile */
			if (tab != this.tab)
				return;

			this.ok = text != null;
			if (this.ok && kernel)
				this.lines = kernelLines(text).filter((l) => tab == 'kernel' || PACKET.test(l.text));
			else if (this.ok)
				Object.assign(this, { rows: parse(text), lines: systemLines(text) });
			this.draw();
		}).finally(() => { if (this.pending == tab) this.pending = null; });
	},

	/* the tabs of plain lines; the newest is at the end and stays in view */
	drawLines() {
		const q = this.query;
		const all = this.lines.filter((l) => l.level >= this.minLevel && (!q || l.text.toLowerCase().indexOf(q) >= 0));
		const lines = all.slice(-MAX * 4);
		const text = lines.map((l) => l.text).join('\n');
		const end = this.raw.scrollHeight - this.raw.scrollTop - this.raw.clientHeight < 40;

		this.shownLines = all;
		if (!lines.length)
			dom.content(this.raw, !this.ok ? _('The log could not be read.') : this.lines.length ? _('No line matches the filters.') :
				this.tab == 'firewall' ? _('The firewall has reported no packets. Logging is switched on per zone or rule in the firewall settings.') : _('The log is empty.'));
		else if (this.raw.textContent != text)
			this.raw.textContent = text;
		if (end)
			this.raw.scrollTop = this.raw.scrollHeight;
		this.note.textContent = all.length > lines.length ? _('Newest %d of %d shown').format(lines.length, all.length) : '';
	},

	drawLevel() {
		this.sev.querySelectorAll('button').forEach((b, i) => {
			const on = this.minLevel == i + 1;
			b.classList.toggle('on', on);
			b.setAttribute('aria-pressed', String(on));
		});
	},

	draw() {
		const events = this.tab == 'events';

		this.drawLevel();
		this.table.node.hidden = this.table.foot.hidden = this.eventTools.hidden = this.columns.hidden = !events;
		this.raw.hidden = events;
		if (!events) {
			this.failure.textContent = '';
			this.drawLines();
			return;
		}

		const q = this.query;
		const earliest = Date.now() - this.days * 86400000;
		const available = this.rows;
		const searched = available.filter((r) => r.t.getTime() >= earliest && r.level >= this.minLevel &&
			(!q || [ r.msg, r.prog, r.cat, r.event ].some((v) => String(v).toLowerCase().indexOf(q) >= 0)));
		const rows = searched.filter((r) => GROUPS.every(([ id, , fn ]) => !this.filters[id] || this.filters[id].indexOf(fn(r)) >= 0));

		dom.content(this.groupsBox, GROUPS.map(([ id, title, fn ]) => {
			const counts = {};

			searched.forEach((r) => { const v = fn(r); if (v != null) counts[v] = (counts[v] || 0) + 1; });

			const keys = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);

			return keys.length ? cui.group(`logs.${id}`, title, keys.slice(0, 15).map((k) => cui.check(k, counts[k], (this.filters[id] || []).indexOf(k) >= 0, (on) => {
				const f = (this.filters[id] || []).filter((x) => x != k);

				if (on) f.push(k);
				if (f.length) this.filters[id] = f; else delete this.filters[id];

				this.draw();
			}))) : '';
		}));

		this.filteredRows = rows;
		this.table.update(rows.slice(0, MAX), (available.length && !rows.length) || q || this.minLevel || Object.keys(this.filters).length);

		const failure = !this.ok && available.length ? _('Refresh failed. Showing the last available events.') : '';
		if (this.failure.textContent != failure)
			this.failure.textContent = failure;

		this.note.textContent = rows.length > MAX ? _('Newest %d of %d shown').format(MAX, rows.length) : '';
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
