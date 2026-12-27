// host tests for cortex.sec and the zentra.sec plugin's validation
'use strict';
import * as sec from 'cortex.sec';

let fail = 0, n = 0;

function eq(a, b, what) {
	n++;
	if (sprintf('%J', a) != sprintf('%J', b)) { fail++; print(`FAIL ${what}: ${sprintf('%J', a)} != ${sprintf('%J', b)}\n`); }
}

for (let ok in [ '192.0.2.1', '192.0.2.0/24', '2001:db8::1', '2001:db8::/32' ]) eq(sec.is_ip(ok), true, ok);
for (let bad in [ '', null, '192.0.2.1/33', '192.0.2.256', '2001:db8::/129', '1/2/3', '192.0.2.1;id', '$(id)', '-h' ]) eq(sec.is_ip(bad), false, `${bad}`);

eq(sec.check_list("192.0.2.1 # printer\r\n\n  # note\n02:00:00:00:00:01 192.0.2.0/24\nexample.net\n2001:db8::/32").text,
	"192.0.2.1 # printer\n# note\n02:00:00:00:00:01 192.0.2.0/24\nexample.net\n2001:db8::/32\n", 'list tidied');
eq(sec.check_list('').text, '', 'empty list');
eq(sec.check_list("example.net\nnot an entry"), { error: 'line', line: 2 }, 'bad line');
eq(sec.check_list("exam\x00ple.net").error, 'line', 'control character');
eq(sec.check_list(5).error, 'type', 'type');

const tcp = "  sl  local_address rem_address   st tx_queue\n   0: 00000000:0016 00000000:0000 0A 00000000:00000000\n   1: 0100007F:0035 00000000:0000 0A 00000000:0\n   2: 00000000:01BB 00000000:0000 01 0\n";
eq(sec.listeners('tcp', tcp), [ { proto: 'tcp', port: 22, name: 'SSH' } ], 'listeners');
eq(sec.listeners('udp', "  5: 00000000000000000000000000000000:0222 00000000000000000000000000000000:0000 07 0\n")[0].port, 546, 'udp6');
eq(sec.countries("af\tAPNIC\tAfghanistan\nbad\n"), [ [ 'af', 'Afghanistan' ] ], 'countries');
eq(sec.feeds({ country: {}, ipsum: { descr: 'x', chain: 'in' }, keyed: { url_4: 'https://example.net/authkey/' } }),
	[ { id: 'ipsum', descr: 'x', dir: 'in', key: false }, { id: 'keyed', descr: 'keyed', dir: 'in', key: true } ], 'feeds');

const wk = { mode: 'weekly', hour: 4, minute: 5, weekday: 1 };
eq(sec.cron_parse("0 1 * * * other\n" + sec.cron_line(wk) + "\n"), { mode: 'weekly', minute: 5, hour: 4, weekday: 1 }, 'schedule round trip');
eq(sec.cron_line({ mode: 'off' }), null, 'schedule off');
for (let bad in [ null, {}, { mode: 'x' }, { mode: 'daily', hour: 24, minute: 0 }, { mode: 'daily', hour: '1; id', minute: 0 }, { mode: 'weekly', hour: 1, minute: 0 } ])
	eq(sec.cron_line(bad), false, 'bad schedule');

/* the schedule as it is kept in uci cortex.lists: text */
eq(sec.cron_line(sec.schedule_of({ mode: 'weekly', hour: '4', minute: '5', weekday: '1' })), sec.cron_line(wk), 'schedule from uci');
eq(sec.cron_line(sec.schedule_of({ mode: 'off', hour: '4', minute: '5', weekday: '1' })), null, 'off from uci');
for (let bad in [ null, {}, { mode: 'daily' }, { mode: 'daily', hour: '1; id', minute: '0' }, { mode: 'daily', hour: '24', minute: '0' } ])
	eq(sec.cron_line(sec.schedule_of(bad)), false, 'bad schedule in uci');

/* the plugin loads, also without the packages it can do without */
const api = loadfile(getenv('PLUGIN'))()['zentra.sec'];

eq(api.threat_search.call({ args: { ip: '192.0.2.1; reboot' } }), { error: 'address' }, 'search refuses text');
eq(api.threat_action.call({ args: { action: 'stop' } }), { error: 'action' }, 'unknown action');
eq(api.schedule_set, null, 'the schedule is a setting: no call writes it past Unsaved Changes');
eq(api.threat_lists_set.call({ args: { allow: 'x y z' } }), { error: 'line', list: 'allow', line: 1 }, 'list refused');
eq(api.routes.call().multiwan, { prio: 2000, span: 100, table: 201, wans: 8 }, 'multi-WAN facts read from its module');
eq(type(api.threat.call().schedule), 'object', 'threat answers without banIP');

print(`${n - fail}/${n} ok\n`);
exit(fail ? 1 : 0);
