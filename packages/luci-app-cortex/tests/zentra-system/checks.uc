// Host test of zentra.system and zentra.lights (no router needed).
'use strict';
import * as z from 'zentra.system';
import * as l from 'zentra.lights';

let ok = 0, bad = 0;

function eq(what, a, b) {
	if (sprintf('%J', a) == sprintf('%J', b)) {
		ok++;
		return;
	}
	bad++;
	printf('FAIL %s: %J, not %J\n', what, a, b);
}

/* lights */
eq('minutes', map([ '23:00', '7:05', '24:00', '', null ], (t) => l.minutes(t)), [ 1380, 425, null, null, null ]);
eq('night over midnight', map([ 1379, 1380, 0, 419, 420 ], (m) => l.is_night('23:00', '07:00', m)), [ false, true, true, true, false ]);
eq('night in one day', map([ 59, 60, 119, 120 ], (m) => l.is_night('01:00', '02:00', m)), [ false, true, true, false ]);
eq('night same or bad', [ l.is_night('01:00', '01:00', 60), l.is_night('x', '01:00', 60) ], [ false, false ]);
eq('lit', [ l.is_lit(true, false, null), l.is_lit(true, true, null), l.is_lit(false, false, null) ], [ true, false, false ]);
eq('button holds', l.is_lit(true, true, { lit: true, night: true }), true);
eq('button ends with the schedule', l.is_lit(true, false, { lit: false, night: true }), true);
const on = { lit: true, lan: true, wlan: true, wan: true, down: false };
eq('all on', l.state(on), { 'green:power': true, 'green:lan': true, 'green:wlan': true, 'green:wan': true, 'red:wan': false });
eq('internet down', l.state({ ...on, down: true })['red:wan'], true);
eq('internet down, not green', l.state({ ...on, down: true })['green:wan'], false);
eq('no cable is down: red', l.state({ ...on, wan: false })['red:wan'], true);
eq('on the backup: pulsing', l.state({ ...on, backup: true })['red:wan'], 'pulse');
eq('on the backup without a cable: pulsing', l.state({ ...on, wan: false, down: true, backup: true })['red:wan'], 'pulse');
eq('on the backup: not green', l.state({ ...on, backup: true })['green:wan'], false);
eq('dark', length(filter(values(l.state({ ...on, lit: false, down: true })), (v) => v)), 0);

/* services */
eq('service', [ z.service_problem('dropbear', 'stop'), z.service_problem('network', 'stop'), z.service_problem('network', 'restart'), z.service_problem('uhttpd', 'disable'),
	z.service_problem('../x', 'start'), z.service_problem('cron', 'x') ], [ null, 'essential', null, 'essential', 'unknown', 'action' ]);

/* a service that is off in its own settings */
const conf = { banip: { global: { ban_enabled: "0" } }, upnpd: { config: { enabled: "1" } }, ddns: { a: { enabled: "0" }, b: { enabled: "1" } } };
const cur = { get: (c, s, o) => conf[c]?.[s]?.[o], foreach: (c, t, f) => { for (let k, x in conf[c] ?? {}) f(x); } };
eq('service used', map([ 'banip', 'miniupnpd', 'ddns', 'cron' ], (n) => z.service_used(filter(z.SERVICES, (s) => s.name == n)[0], cur)), [ false, true, true, true ]);

/* hosts and tests */
for (let h in [ '192.0.2.1', '2001:db8::1', 'example.net', 'router', 'a-b.example.net.', '_dmarc.example.net' ])
	eq(`host ${h}`, z.is_host(h), true);
for (let h in [ '', null, '-c', 'a b', 'a;b', '$(id)', 'a..b', 'x/y', '-x.net', 'a\nb', 5 ])
	eq(`host ${h}`, z.is_host(h), false);
eq('ping', z.diag_argv({ tool: 'ping', host: 'example.net', count: 3, family: 6 }, 'eth1').argv, [ '/bin/ping', '-6', '-c', '3', '-W', '2', '-I', 'eth1', 'example.net' ]);
eq('ping count', map([ 0, 101, 'x', -1 ], (count) => z.diag_argv({ tool: 'ping', host: 'router', count }).error), [ 'count', 'count', 'count', 'count' ]);
eq('trace', z.diag_argv({ tool: 'traceroute', host: '192.0.2.1' }).argv[-1], '192.0.2.1');
eq('dns', z.diag_argv({ tool: 'dns', host: 'example.net', type: 'MX', server: '192.0.2.53' }).argv, [ '/usr/bin/nslookup', '-type=mx', 'example.net', '192.0.2.53' ]);
eq('dns refusals', [ z.diag_argv({ tool: 'dns', host: 'router', type: 'x' }).error, z.diag_argv({ tool: 'dns', host: 'router', server: '-x' }).error, z.diag_argv({ tool: 'sh', host: 'router' }).error,
	z.diag_argv({ tool: 'ping', host: 'router' }, '-x').error ], [ 'type', 'server', 'tool', 'wan' ]);
eq('job ids', map([ 'diag-0123abcd', 'sys-00000000', '../x', 'x/../../\ndiag-0123abcd', null ], (i) => z.job_ok(i)), [ true, true, false, false, false ]);

/* connections */
const c = z.connections([ { src: '192.0.2.5', bytes: 5 }, { src: '192.0.2.6', bytes: 50 }, { src: '192.0.2.5', bytes: 10 } ], 2);
eq('connections', [ c.total, length(c.list), c.list[0][1], c.talkers[1] ], [ 3, 2, '192.0.2.6', { src: '192.0.2.5', count: 2, bytes: 15 } ]);

/* keys: made of one repeated byte, so none belongs to anybody */
const field = (s) => chr(0, 0, int(length(s) / 256), length(s) % 256) + s;
function filler(n) {
	let s = '';

	while (length(s) < n)
		s += chr(1);

	return s;
}
const ed = 'ssh-ed25519 ' + b64enc(field('ssh-ed25519') + field(filler(32)));
const rsa = (n) => 'ssh-rsa ' + b64enc(field('ssh-rsa') + field(chr(1)) + field(filler(n)));
eq('ed25519', [ z.parse_key(`${ed} me at home`)?.name, z.key_problem(`${ed} x`, '') ], [ 'me at home', null ]);
eq('rsa', [ z.parse_key(rsa(256))?.bits, z.key_problem(rsa(256), ''), z.key_problem(rsa(128), '') ], [ 2048, null, 'short' ]);
eq('key twice', z.key_problem(ed, `# note\n${ed} other name\n`), 'exists');
eq('bad keys', map([ '', 'ssh-ed25519 AAAA', `command="x" ${ed}`, `${ed}\n${ed}`, replace(ed, 'ssh-ed25519 ', 'ssh-rsa '), substr(ed, 0, 50) ], (k) => z.key_problem(k, '')),
	[ 'invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'invalid' ]);
eq('private key', z.key_problem('-----BEGIN OPENSSH PRIVATE KEY-----', ''), 'private');
eq('drop', z.key_drop(`# note\n${ed} a\nodd\n`, z.parse_key(ed).data), '# note\nodd\n');

/* schedule */
for (let w in [ '* * * * *', '*/5 0 1 1 7', '0-10/2 4 * jan mon-fri', '1,2,3 23 31 12 0' ])
	eq(`when ${w}`, z.when_ok(w), true);
for (let w in [ '', '* * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', '*/0 * * * *', '5-1 * * * *', '@reboot', 'a * * * *', '*  * * *' ])
	eq(`when ${w}`, z.when_ok(w), false);
const t = z.task_line({ on: true, when: '0 4 * * *', task: 'restart', name: 'Nightly restart' });
eq('task line', t.line, '0 4 * * * /usr/libexec/zentra-task restart # zentra: Nightly restart');
const back = z.parse_task(t.line);
eq('task back', [ back.kind, back.on, back.task, back.name, back.when ], [ 'task', true, 'restart', 'Nightly restart', '0 4 * * *' ]);
const off = z.task_line({ on: false, when: '0 4 * * *', command: 'echo a # b', name: '' }).line;
eq('task off', [ z.parse_task(off).on, z.parse_task(off).command, z.parse_task(off).kind ], [ false, 'echo a # b', 'task' ]);
eq('kinds', map([ '3 * * * * /usr/libexec/cortex-health', '# note', 'PATH=/bin', '0 1 * * * /root/my.sh', '@reboot x', '# 0 1 * * * /root/my.sh' ], (x) => z.parse_task(x).kind),
	[ 'managed', 'other', 'other', 'task', 'other', 'other' ]);
eq('task refusals', [ z.task_line({ when: 'x', command: 'a' }).error, z.task_line({ when: '* * * * *', command: '' }).error, z.task_line({ when: '* * * * *', command: 'a\n* * * * * b' }).error,
	z.task_line({ when: '* * * * *', command: 'a', name: 'x\ny' }).error, z.task_line({ when: '* * * * *', command: '/usr/sbin/cortex-x' }).error ], [ 'when', 'command', 'command', 'name', 'managed' ]);

/* archives */
eq('archive', z.archive_files('etc/config/\netc/config/network\netc/passwd\n').files, [ 'etc/config/network', 'etc/passwd' ]);
eq('archive refusals', [ z.archive_files('etc/passwd\n').error, z.archive_files('etc/config/network\n../x\n').error, z.archive_files('/etc/config/network\n').error, z.archive_files('').error ],
	[ 'nobackup', 'unsafe', 'unsafe', 'nobackup' ]);
eq('flash size', [ z.flash_size((p) => match(p, /total/) ? '10\n' : '1000\n'), z.flash_size(() => null) ], [ 10000, null ]);

printf('zentra-system checks: %d ok, %d failed\n', ok, bad);
exit(bad ? 1 : 0);
