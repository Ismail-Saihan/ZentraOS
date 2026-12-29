// Host tests of Zentra Lifeline's decisions (zentra.lifeline).
'use strict';

import * as ll from 'zentra.lifeline';

let failed = 0, passed = 0;
function ok(cond, what) {
	if (cond) passed++;
	else { failed++; warn(`FAIL: ${what}\n`); }
}

const T = { year: 2026, mon: 12, mday: 29 };
const cfg = ll.parse({ enabled: '1' }, [
	{ '.name': 'phone', ssid: 'Phone', key: 'password123', limit_mb: '100', period: 'day' },
	{ '.name': 'office', ssid: 'Office', key: 'password456' },
	{ '.name': 'bad', ssid: 'x\ny', key: 'password123' },
	{ '.name': 'short', ssid: 'Short', key: 'abc' }
]);

ok(cfg.enabled && length(cfg.networks) == 2, 'bad names and keys are left out');
ok(cfg.networks[0].limit == 100 && cfg.networks[0].period == 'day' && cfg.networks[1].period == 'month', 'limits read');
ok(ll.encryption_of({ enabled: false }) == 'none', 'open');
ok(ll.encryption_of({ enabled: true, wpa: [ 2 ], authentication: [ 'psk' ] }) == 'psk2', 'wpa2');
ok(ll.encryption_of({ enabled: true, wpa: [ 2, 3 ], authentication: [ 'psk', 'sae' ] }) == 'sae-mixed', 'wpa2/3');
ok(ll.encryption_of({ enabled: true, wpa: [ 2 ], authentication: [ '802.1x' ] }) == null, 'enterprise refused');

/* the main internet is down only after four silent rounds, back after a steady minute */
let s = ll.start_state();
s = ll.ping_result(s, false, 0); s = ll.ping_result(s, false, 10);
ok(!s.down, 'two misses are not down');
s = ll.ping_result(s, false, 13); s = ll.ping_result(s, false, 16);
ok(s.down, 'four misses are');
let u = ll.ping_result(ll.start_state(), false, 0, false);
ok(!u.down, 'one look without a link is not enough');
ok(ll.ping_result(u, false, 3, false).down, 'a cable that is out counts after two');
s = ll.ping_result(s, true, 30); s = ll.ping_result(s, true, 60);
ok(s.down, 'not back at once');
s = ll.ping_result(s, true, 90);
ok(!s.down, 'back after a minute');

/* a line that fails again soon has to prove itself longer */
let f = ll.ping_result(s, false, 100, false); f = ll.ping_result(f, false, 103, false);
ok(f.down && f.wait == 120, 'failing again soon doubles the wait');
f = ll.ping_result(f, true, 110); f = ll.ping_result(f, true, 180);
ok(f.down, 'a minute is not enough then');
ok(!ll.ping_result(f, true, 231).down, 'two minutes are');

const SEEN = [ { ssid: 'Office', radio: 'radio1', signal: -40, encryption: 'psk2' },
	{ ssid: 'Phone', radio: 'radio0', signal: -70, encryption: 'psk2' }, { ssid: 'Phone', radio: 'radio1', signal: -50, encryption: 'sae' } ];
const run = (state, o) => ll.step(cfg, state, { now: 0, t: T, usage: {}, associated: false, address: false, seen: null, command: null, ...o });

let r = run(ll.start_state(), {});
ok(r.state.phase == 'standby' && !length(r.actions), 'standby while the internet works');
r = run({ ...r.state, down: true }, { now: 100 });
ok(r.state.phase == 'searching' && 'scan' in r.actions, 'down: look for a saved network');
r = run(r.state, { now: 105, seen: SEEN });
ok(r.state.phase == 'connecting' && r.state.net == 'phone' && r.state.radio == 'radio1' && r.state.encryption == 'sae' && 'sta_up' in r.actions,
	'the first saved network, on its strongest radio');
const joining = r.state;
r = run(joining, { now: 110, associated: true, address: true });
ok(r.state.phase == 'active' && 'route_on' in r.actions, 'connected: use it');
const active = r.state;
r = run({ ...active, down: false }, { now: 200, associated: true, address: true });
ok(r.state.phase == 'standby' && 'route_off' in r.actions && 'sta_down' in r.actions, 'main back: switch back');
r = run(joining, { now: 160 });
ok(r.state.phase == 'searching' && r.state.error == 'no_join' && 'sta_down' in r.actions, 'gives up joining after 45 s');
r = run(r.state, { now: 200, seen: SEEN });
ok(r.state.net == 'office', 'the one that failed is left alone for a while');
r = run(active, { now: 120, associated: false });
r = run(r.state, { now: 151, associated: false });
ok(r.state.phase == 'searching' && r.state.error == 'lost', 'a lost connection is let go');

/* the data limit */
const full = { Phone: { key: '2026-12-29', bytes: 100000000, anyway: false } };
ok(ll.over_limit(full, cfg.networks[0], T), 'at the limit');
ok(!ll.over_limit(full, cfg.networks[0], { ...T, mday: 30 }), 'a new day starts at zero');
r = run(active, { now: 120, usage: full, associated: true, address: true });
ok(r.state.phase == 'limit' && 'sta_down' in r.actions, 'the limit disconnects');
r = run({ ...ll.start_state(), phase: 'searching', down: true }, { now: 5, usage: full, seen: SEEN });
ok(r.state.net == 'office', 'a full network is passed over');
r = run({ ...ll.start_state(), phase: 'standby', down: true }, { usage: { ...full, Office: { key: '2026-12', bytes: 1, anyway: false } } });
ok(r.state.phase == 'searching', 'another network still has room');

/* by hand */
r = run(active, { now: 120, command: { op: 'disconnect' } });
ok(r.state.phase == 'standby' && 'sta_down' in r.actions, 'disconnect');
r = run({ ...r.state, down: true }, { now: 130 });
ok(r.state.phase == 'standby', 'and stays off while the internet is still down');
r = run(ll.start_state(), { command: { op: 'connect', id: 'office' } });
ok(r.state.phase == 'searching' && 'scan' in r.actions, 'connect now scans at once');
r = run(r.state, { now: 5, seen: SEEN });
ok(r.state.phase == 'connecting' && r.state.net == 'office', 'and joins the one asked for');
r = run(r.state, { now: 10, associated: true, address: true });
r = run(r.state, { now: 100, associated: true, address: true });
ok(r.state.phase == 'active', 'a connection made by hand stays while the main one works');
r = ll.step(ll.parse({ enabled: '0' }, []), r.state, { now: 105, t: T, usage: {}, command: null });
ok(r.state.phase == 'off' && 'sta_down' in r.actions && 'route_off' in r.actions, 'turning it off disconnects');

printf('zentra-lifeline: %d passed, %d failed\n', passed, failed);
exit(failed ? 1 : 0);
