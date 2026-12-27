// Host test of the rpcd plugin cortex.multiwan (status and set) on stub
// uci and fs modules (tests/stubs): what the web UI gets.
'use strict';

import * as mw from 'cortex.multiwan';

let fails = 0, n = 0;

function eq(name, got, want) {
	n++;
	if (sprintf('%J', got) != sprintf('%J', want)) {
		fails++;
		print(`FAIL ${name}\n  got:  ${sprintf('%J', got)}\n  want: ${sprintf('%J', want)}\n`);
	}
}

global.UCI = {
	'cortex-multiwan': {
		main: { '.type': 'settings', '.index': 0, mode: 'failover' },
		wan: { '.type': 'wan', '.index': 1, priority: '1' }
	},
	network: {
		wan: { '.type': 'interface', proto: 'pppoe' },
		usb: { '.type': 'interface', proto: 'dhcp' },
		voip: { '.type': 'interface', proto: 'dhcp', ip4table: 'voip' },
		wan6: { '.type': 'interface', proto: 'dhcpv6' }
	},
	firewall: {
		z1: { '.type': 'zone', name: 'lan', network: [ 'lan' ] },
		z2: { '.type': 'zone', name: 'wan', network: [ 'wan', 'usb', 'voip', 'wan6' ] }
	}
};
global.UCI_SET = [];
global.FILES = {};
global.COMMITS = 0;
global.RUNS = [];
global.system = (cmd) => { push(global.RUNS, cmd); return 0; };

const obj = loadfile(ARGV[0])()['cortex.multiwan'];
const SID = '0123456789abcdef0123456789abcdef';
const ask = (method, args) => { let out; obj[method].call({ args, reply: (r) => { out = r; } }); return out; };
const st = ask('status', {});

eq('status defaults', [ st.mode, st.targets, st.interval, st.down, st.up, st.running ], [ 'failover', [ '1.1.1.1', '8.8.8.8' ], 10, 3, 3, false ]);
eq('status weight default', st.wans[0].weight, 50);
eq('status candidates', st.candidates, [ 'usb' ]);
eq('status limits', st.limits, mw.limits());

global.FILES[mw.STATUS_FILE] = sprintf('%J', { updated: time(), steering: true, active: 'wan', wans: [ { name: 'wan', up: true, share: 100 } ] });
eq('status from the daemon file', [ ask('status', {}).running, ask('status', {}).wans[0].share ], [ true, 100 ]);

const set = (a) => ask('set', { ...a, ubus_rpc_session: SID });

eq('set 5 targets', set({ targets: [ '192.0.2.1', '192.0.2.2', '192.0.2.3', '192.0.2.4', '192.0.2.5' ] }), { ok: false, error: 'targets: 1 to 4 IPv4 addresses' });
eq('set interval', set({ interval: 7 }).ok, false);
eq('set weight 101', set({ wans: [ { name: 'wan', weight: 101 } ] }), { ok: false, error: 'wans: wan: weight 0-100' });
global.UCI_SET = [];
eq('set ok', set({ targets: [ '192.0.2.1' ], interval: 30, wans: [ { name: 'wan', weight: 100 } ] }), { ok: true });
eq('set writes', global.UCI_SET, [ [ 'set', 'main', { interval: '30' } ], [ 'set', 'main', { target: [ '192.0.2.1' ] } ], [ 'set', 'wan', { weight: '100' } ] ]);
eq('only in the session', [ global.SESSION['cortex-multiwan'].main.interval, global.UCI['cortex-multiwan'].main.interval ], [ '30', null ]);

eq('set only saves: no commit, no restart', [ global.COMMITS, global.RUNS ], [ 0, [] ]);
eq('nothing waits', [ st.staged, st.wans[0].known ], [ false, true ]);

/* what a session saved: shown to it, marked as not in use yet */
global.SESSION = { ...global.UCI, 'cortex-multiwan': {
	main: { '.type': 'settings', '.index': 0, mode: 'balance', interval: '60' },
	wan: { '.type': 'wan', '.index': 1, priority: '1' },
	usb: { '.type': 'wan', '.index': 2, priority: '2' }
} };
const mine = ask('status', { ubus_rpc_session: SID });
eq('saved in the session', [ mine.staged, mine.mode, mine.interval, mine.candidates ], [ true, 'balance', 60, [] ]);
eq('a new member is not known to the monitor', map(mine.wans, (w) => [ w.name, w.known ]), [ [ 'wan', true ], [ 'usb', false ] ]);
eq('others see the settings in use', [ ask('status', {}).mode, ask('status', {}).staged ], [ 'failover', false ]);

print(`${n - fails}/${n} passed\n`);
if (fails) exit(1);
