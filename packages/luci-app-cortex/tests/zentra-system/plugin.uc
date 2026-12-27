// Host test of the rpcd plugin zentra-system.uc over a made-up root (stubs/).
// ucode plugin.uc path/to/zentra-system.uc
'use strict';
import * as fs from 'fs';
import { tasks_merge } from 'zentra.system';

let ran = [], ok = 0, bad = 0;
/* nothing is started: what would be is noted */
global.system = (argv) => { push(ran, argv); return 0; };
const m = loadfile(ARGV[0], { raw_mode: true })()['zentra.system'];
const call = (name, args) => m[name].call({ args: args ?? {} });

function eq(what, a, b) {
	if (sprintf('%J', a) == sprintf('%J', b)) {
		ok++;
		return;
	}
	bad++;
	printf('FAIL %s: %J, not %J\n', what, a, b);
}


eq('task may be saved', call('task_check', { on: true, when: '0 4 * * *', task: 'restart', command: '', name: '' }), { ok: true });
eq('task refused', call('task_check', { on: true, when: 'x', task: 'restart' }), { error: 'when' });

/* the task list: settings -> crontab */
const DONE = '/etc/cortex-tasks.done', health = '3 * * * * /usr/libexec/cortex-health', mine = '0 1 * * * /root/my.sh', night = '0 4 * * * /usr/libexec/zentra-task restart';
let r = tasks_merge(`${health}\n${mine}\n`, [], [ night ]);
eq('a line typed by hand is taken over', [ r.text, map(r.adopt, (t) => t.line) ], [ `${health}\n${mine}\n${night}\n`, [ mine ] ]);
r = tasks_merge(r.text, [ mine, night ], [ night ]);
eq('a removed task goes, a service stays', [ r.text, r.adopt ], [ `${health}\n${night}\n`, [] ]);
eq('nothing to do', tasks_merge(r.text, [ night ], [ night ]).text, r.text);
eq('empty', tasks_merge('', [], []), { text: '', adopt: [] });
const long = `0 1 * * * /root/x ${join('', map(split("0123456789", ""), () => '0123456789012345678901234567890123456789012345678901234567890'))}`;
eq('one the list cannot write again is left alone', tasks_merge(`${long}\n`, [], []), { text: `${long}\n`, adopt: [] });

eq('no keys', call('ssh_keys'), { keys: [] });
eq('bad key', call('ssh_key_add', { key: 'x' }), { error: 'invalid' });
eq('remove nothing', call('ssh_key_remove', { data: '' }), { error: 'gone' });

ran = [];
eq('bad host', call('diag_start', { tool: 'ping', host: '$(id)', count: 5 }), { error: 'host' });
eq('connection down', call('diag_start', { tool: 'ping', host: 'router', count: 5, wan: 'wan2' }), { error: 'down' });
eq('connection name', call('diag_start', { tool: 'ping', host: 'router', count: 5, wan: 'a;b' }), { error: 'wan' });
eq('nothing ran', ran, []);
eq('job id', !!match(call('diag_start', { tool: 'dns', host: 'router', wan: 'wan' }).id, /^diag-[0-9a-f]{8}$/), true);
eq('own dns server', slice(ran[-1], -1), [ '192.0.2.53' ]);
eq('stop only tests', call('diag_stop', { id: 'sys-00000000' }), { error: 'gone' });

fs.writefile('/var/run/zentra-job/diag-00000001.out', 'hello');
eq('job runs', call('job', { id: 'diag-00000001', offset: 0 }), { out: 'hello', next: 5, done: false, code: null });
fs.writefile('/var/run/zentra-job/diag-00000001.rc', '0\n');
eq('job done', call('job', { id: 'diag-00000001', offset: 5 }), { out: '', next: 5, done: true, code: 0 });
eq('job path', call('job', { id: '../../etc/passwd', offset: 0 }), { error: 'gone' });

ran = [];
eq('reset asks', [ call('factory_reset', { confirm: '' }), call('factory_reset', { confirm: 'reset' }), length(ran) ], [ { error: 'confirm' }, { error: 'confirm' }, 0 ]);
eq('essential', call('service', { name: 'network', action: 'stop' }), { error: 'essential' });
eq('service', [ call('service', { name: 'dropbear', action: 'restart' }).id != null, slice(ran[-1], -3) ], [ true, [ 'service', 'dropbear', 'restart' ] ]);
eq('discard', [ call('discard', { kind: '../x' }), call('discard', { kind: 'image' }) ], [ { error: 'kind' }, { ok: true } ]);
eq('processes', call('processes'), { processes: [ [ 7, 'root', 3, 1, 'x y' ] ] });
eq('connections', call('connections').total, 1);

printf('zentra-system plugin: %d ok, %d failed\n', ok, bad);
exit(bad ? 1 : 0);
