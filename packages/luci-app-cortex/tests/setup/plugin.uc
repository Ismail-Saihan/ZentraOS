// Host test for the rpcd plugin cortex.setup
// (root/usr/share/rpcd/ucode/cortex-setup.uc) on a fixture tree.
// Run with tests/setup/run.sh, which sets CORTEX_SETUP_ROOT to a fresh
// temporary directory and passes the plugin path as ARGV[0].
'use strict';

import { writefile, readfile, mkdir } from 'fs';

const R = getenv('CORTEX_SETUP_ROOT');
const plugin = loadfile(ARGV[0])()['cortex.setup'];
let failed = 0, passed = 0;

function check(cond, what) {
	if (cond) {
		passed++;
	}
	else {
		failed++;
		warn(sprintf('FAIL %s\n', what));
	}
}

function put(p, data) {
	let d = '';

	for (let part in slice(split(p, '/'), 1, -1)) {
		d += `/${part}`;
		mkdir(R + d);
	}

	writefile(R + p, data);
}

const call = (m, args) => plugin[m].call({ args: args ?? {} });
const state = () => json(readfile(`${R}/etc/config/state.json`) ?? '{}');

/* a fresh release router: no password, no key, with the packet engine */
put('/etc/shadow', 'root::19000:0:99999:7:::\ndaemon:*:0:0:99999:7:::\n');
check(call('status').hwnat === false, 'no packet engine');
put('/sys/kernel/debug/ppe0/entries', '');

put('/etc/config/system', '');
let s = call('status');
check(s.done === false && s.how === null, 'fresh router is not done');
check(s.password_set === false, 'empty root password detected');
check(s.hwnat === true, 'packet engine found');

/* password set */
put('/etc/shadow', 'root:$5$abc$def:19000:0:99999:7:::\n');
check(call('status').password_set === true, 'hashed root password detected');

/* set_done: refuses unknown states, writes the marker */
check(call('set_done', { state: 'bogus' }).ok === false, 'set_done refuses an unknown state');
check(call('set_done', { state: 7 }).ok === false, 'set_done refuses a non-string');
check(call('set_done', { state: 'skipped' }).ok === true, 'set_done skipped');
let u = state();
check(u.cortex?.setup?.['.type'] == 'setup' && u.cortex.setup.done == '1' && u.cortex.setup.how == 'skipped', 'marker written');
s = call('status');
check(s.done === true && s.how == 'skipped', 'status reports done/skipped');
check(call('set_done', { state: 'completed' }).ok === true && call('status').how == 'completed', 'set_done completed');

printf('cortex.setup plugin: %d passed, %d failed\n', passed, failed);
exit(failed ? 1 : 0);
