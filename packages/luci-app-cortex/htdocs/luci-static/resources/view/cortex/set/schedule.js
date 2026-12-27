'use strict';
'require view';
'require dom';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.system as sys';
'require cortex.zwan as zwan';
'require uci';

/*
 * Settings > System > Scheduled Tasks: the config cortex-tasks, which
 * /etc/init.d/cortex-tasks writes into the crontab once it is applied. The
 * router checks a task before it is saved (zentra.system task_check); crontab
 * lines of services and lines it does not understand are only shown.
 * Licensed to the public under the Apache License 2.0.
 */

const TASK = {
	restart: _('Restart the router'),
	reconnect: _('Reconnect the Internet'),
	wifi_off: _('Turn WiFi off'),
	wifi_on: _('Turn WiFi on')
};
/* WiFi has its own schedule under Settings > WiFi: tasks made before that
 * still show and can be changed, new ones are not offered */
const OLD = [ 'wifi_off', 'wifi_on' ];
const DAYS = set.WEEKDAYS;
const pad = (n) => String(n).padStart(2, '0');

/* "MIN HOUR DAY MONTH WEEKDAY" -> the form's fields; anything the form
 * cannot say is { how: 'custom' } */
function read(when) {
	const [ mi, h, d, mo, w ] = when.split(' ');
	const num = (x) => /^\d{1,2}$/.test(x);
	const at = num(mi) && num(h) ? `${pad(h)}:${pad(mi)}` : '03:00';
	const o = { how: 'custom', at, days: [ '1' ], day: '1', minute: '0', every: '15', when };

	if (mo != '*') return o;
	if (num(mi) && num(h) && d == '*' && w == '*') return Object.assign(o, { how: 'daily' });
	if (num(mi) && num(h) && d == '*' && /^[0-7](,[0-7])*$/.test(w)) return Object.assign(o, { how: 'weekly', days: w.split(',').map((x) => x == '7' ? '0' : x) });
	if (num(mi) && num(h) && num(d) && w == '*') return Object.assign(o, { how: 'monthly', day: d });
	if (num(mi) && h == '*' && d == '*' && w == '*') return Object.assign(o, { how: 'hourly', minute: mi });
	if (/^\*\/(5|10|15|20|30)$/.test(mi) && h == '*' && d == '*' && w == '*') return Object.assign(o, { how: 'minutes', every: mi.slice(2) });

	return o;
}

function write(v) {
	const [ h, m ] = v.at.split(':').map(Number);

	switch (v.how) {
	case 'daily': return `${m} ${h} * * *`;
	case 'weekly': return `${m} ${h} * * ${v.days.join(',')}`;
	case 'monthly': return `${m} ${h} ${v.day} * *`;
	case 'hourly': return `${v.minute} * * * *`;
	case 'minutes': return `*/${v.every} * * * *`;
	default: return v.when.trim().split(/\s+/).join(' ');
	}
}

function words(when) {
	const o = read(when);

	switch (o.how) {
	case 'daily': return _('Every day at %s').format(o.at);
	case 'weekly': return _('%s at %s').format(DAYS.filter(([ d ]) => o.days.includes(d)).map((d) => d[1]).join(', '), o.at);
	case 'monthly': return _('Day %d of the month at %s').format(o.day, o.at);
	case 'hourly': return _('Every hour at minute %d').format(o.minute);
	case 'minutes': return _('Every %d minutes').format(o.every);
	default: return when == '* * * * *' ? _('Every minute') : when;
	}
}

const CONF = 'cortex-tasks';
const tasks = () => uci.sections(CONF, 'task').map((s) => ({ sid: s['.name'], on: s.on != '0', when: s.when || '', task: s.task || '', command: s.command || '', name: s.name || '' }));

return view.extend({
	load: () => Promise.all([ sys.answer(sys.tasks()).catch(() => null), sys.useStyles(), set.loadOpt([ CONF ]), zwan.loadWaiting() ]),

	render([ r ]) {
		this.root = sys.page([]);
		this.data = r;
		this.list();

		return this.root;
	},

	list() {
		if (!this.data) {
			dom.content(this.root, set.info(sys.SILENT));
			return;
		}

		const own = tasks();
		const managed = this.data.tasks.filter((t) => t.kind == 'managed');
		const other = this.data.tasks.filter((t) => t.kind == 'other');
		const what = (t) => TASK[t.task] || E('code', {}, [ t.command ]);
		const toggle = (t) => E('input', { 'type': 'checkbox', 'class': 'u-toggle', 'role': 'switch', 'aria-label': _('On'), 'checked': t.on ? '' : null,
			'click': (ev) => ev.stopPropagation(), 'keydown': (ev) => ev.stopPropagation(),
			'change': (ev) => { ev.target.disabled = true; this.save(t, Object.assign({}, t, { on: ev.target.checked })).catch(sys.notify).then(() => this.list()); } });

		dom.content(this.root, [
			set.box(_('Your Tasks'), 'calendar-days', [
				set.table([
					[ _('Name'), (t) => t.name || (t.task ? TASK[t.task] : _('No name')) ],
					[ _('Task'), what ],
					[ _('When'), (t) => zwan.waits(CONF, t.sid) ? `${words(t.when)} (${zwan.WAITS})` : words(t.when) ],
					[ _('On'), toggle ]
				], own, (t) => this.edit(t), _('No tasks yet.')),
				E('div', { 'class': 'u-fhelp' }, [ _('WiFi has its own on and off times.'), ' ', E('a', { 'href': L.url('admin/settings/wifi') }, [ _('Open WiFi Schedule') ]) ])
			], [ [ _('Add Task'), () => this.edit(null) ], [ _('Restart Every Night'), () => this.edit(null, { task: 'restart', when: '0 4 * * *', name: _('Nightly restart') }) ] ]),
			managed.length ? set.box(_('Managed by the Router'), 'server-cog', [
				sys.help(_('Services keep these up to date themselves. They cannot be changed here.')),
				set.table([ [ _('Task'), what ], [ _('When'), (t) => words(t.when) ] ], managed)
			], null, 'sched-managed') : '',
			other.length ? set.box(_('Other Lines'), 'info', [
				sys.help(_('This page does not understand these lines of the task list and leaves them as they are.')),
				E('pre', {}, [ other.map((t) => t.line).join('\n') ])
			], null, 'sched-other') : ''
		]);
	},

	save(was, t) {
		return sys.answer(sys.taskCheck(t.on !== false, t.when, t.task || '', t.task ? '' : t.command || '', t.name || '')).then(() => {
			const sid = was?.sid || uci.add(CONF, 'task');

			set.put(CONF, sid, 'on', t.on === false ? '0' : '1');
			set.put(CONF, sid, 'when', t.when);
			set.put(CONF, sid, 'task', t.task || null);
			set.put(CONF, sid, 'command', t.task ? null : t.command.trim());
			set.put(CONF, sid, 'name', (t.name || '').trim() || null);
		}).then(() => this.hold());
	},

	/* nothing runs before it is confirmed under Unsaved Changes */
	hold: () => uci.save().then(() => set.staged()),

	edit(t, preset) {
		const cur = t || preset || { task: 'restart', when: '0 4 * * *' };
		const w = read(cur.when);
		const f = new set.Form();
		const own = (v) => v.task == '';
		const timed = (v) => [ 'daily', 'weekly', 'monthly' ].includes(v.how);

		f.select('task', _('Task'), cur.task || '', this.data.presets.filter((k) => !OLD.includes(k) || k == cur.task).map((k) => [ k, TASK[k] || k ]).concat([ [ '', _('Own command') ] ]));
		f.input('command', _('Command'), cur.task ? '' : cur.command || '', { show: own, help: _('Runs as the administrator, with full rights. A % sign must be written as \\%.'),
			validate: (v) => v && v.length <= 500 ? null : _('Enter one command.') });
		f.input('name', _('Name'), cur.name || '', { placeholder: _('Optional'), validate: (v) => v.length <= 60 ? null : _('Use a name of up to 60 characters.') });
		f.select('how', _('Repeat'), w.how, [ [ 'daily', _('Every day') ], [ 'weekly', _('On weekdays') ], [ 'monthly', _('Every month') ], [ 'hourly', _('Every hour') ],
			[ 'minutes', _('Every few minutes') ], [ 'custom', _('Custom') ] ]);
		f.multi('days', _('Days'), w.days, DAYS, { show: (v) => v.how == 'weekly', validate: (v) => v.length ? null : _('Choose at least one day.') });
		f.input('day', _('Day of the Month'), w.day, { show: (v) => v.how == 'monthly', help: _('Months without this day are skipped.'),
			validate: (v) => /^\d{1,2}$/.test(v) && +v >= 1 && +v <= 31 ? null : _('Enter a day from 1 to 31.') });
		f.input('at', _('Time'), w.at, { type: 'time', show: timed, validate: (v) => data.vHHMM(v) });
		f.input('minute', _('Minute'), w.minute, { show: (v) => v.how == 'hourly', validate: (v) => /^\d{1,2}$/.test(v) && +v <= 59 ? null : _('Enter a minute from 0 to 59.') });
		f.select('every', _('Minutes'), w.every, [ '5', '10', '15', '20', '30' ].map((n) => [ n, n ]), { show: (v) => v.how == 'minutes' });
		f.input('when', _('Schedule'), w.when, { show: (v) => v.how == 'custom', help: _('Five fields: minute, hour, day of the month, month, day of the week. An asterisk means every.'),
			validate: (v) => v.trim().split(/\s+/).length == 5 ? null : _('Enter five fields, e.g. 0 4 * * 1.') });
		f.check('on', _('Status'), cur.on !== false, _('On'));

		/* like set.editor, but the router checks the task first */
		const msg = sys.message();
		const submit = () => {
			const v = f.values();

			if (!f.validate())
				return;
			if (v.task == 'restart' && ![ 'daily', 'weekly', 'monthly' ].includes(v.how)) {
				msg.say(_('Choose a time of day for a restart, so the router does not restart again and again.'), true);
				return;
			}
			this.save(t, { on: v.on, when: write(v), task: v.task, command: v.command, name: v.name }).then(() => this.list(), (e) => msg.say(e.message, true));
		};
		const save = sys.button(t ? _('Save') : _('Add Task'), submit, 'cbi-button-positive important');

		if (t) {
			save.hidden = true;
			f.node.addEventListener('cortex-form-change', () => { save.hidden = !f.dirty(); });
		}
		f.refresh();
		dom.content(this.root, E('div', { 'class': 'u-editor' }, [
			E('div', { 'class': 'u-ehead' }, [
				E('button', { 'type': 'button', 'class': 'u-back', 'aria-label': _('Back'), 'click': () => this.list() }, [ data.icon('chevron-left') ]),
				E('h2', {}, [ t ? _('Edit Task') : _('Add Task') ]) ]),
			f.node,
			t ? sys.row('', E('button', { 'type': 'button', 'class': 'u-link u-bad', 'click': async () => {
				if (await sys.ask({ title: _('Delete this task?'), body: _('Once this is applied, it no longer runs.'), ok: _('Delete'), danger: true }))
					Promise.resolve(uci.remove(CONF, t.sid)).then(() => this.hold()).then(() => this.list()).catch(sys.notify);
			} }, [ _('Delete Task') ])) : '',
			msg.node,
			E('div', { 'class': 'u-ebar' }, [ sys.button(_('Cancel'), () => this.list()), save ])
		]));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
