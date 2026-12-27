// Host test of the cortex.hw rpcd plugin (root/usr/share/rpcd/ucode/
// cortex-hw.uc): what forwards traffic. Fake files under $HW_TEST_ROOT
// (stubs/fs.uc maps the plugin's paths there). ARGV: plugin.
'use strict';

import * as fs from 'realfs';

let plugin = ARGV[0];
let root = getenv('HW_TEST_ROOT');
let passed = 0, failed = 0;

if (length(root ?? '') < 8 || substr(root, 0, 1) != '/')
	die('HW_TEST_ROOT: a fresh directory, please\n');

function eq(a, b, what) {
	if (sprintf('%J', a) == sprintf('%J', b)) passed++;
	else { failed++; warn(`FAIL: ${what}: got ${sprintf('%J', a)}, want ${sprintf('%J', b)}\n`); }
}

function put(path, text) {
	let p = root;

	for (let c in split(substr(path, 1, rindex(path, '/') - 1), '/')) {
		p += '/' + c;
		fs.mkdir(p);
	}
	fs.writefile(root + path, text);
}

function call() {
	return loadfile(plugin, { raw_mode: true })()['cortex.hw'].offload.call();
}

/* nothing there: no engine, no flowtable */
let o = call();
eq([ o.software, o.hardware, o.hardware_driver, o.active ], [ false, false, false, 'off' ], 'nothing there');
eq(o.flows, { total: 0, software: 0, hardware: 0 }, 'no connections');

/* the packet engine and connections in each state */
put('/sys/module/nf_flow_table/x', '');
put('/sys/kernel/debug/ppe0/entries', '');
put('/proc/sys/net/netfilter/nf_conntrack_count', '4\n');
put('/proc/net/nf_conntrack', 'ipv4 2 tcp 6 [HW_OFFLOAD] mark=0\nipv4 2 tcp 6 [OFFLOAD] mark=0\nipv4 2 udp 17 [HW_OFFLOAD] mark=0\nipv4 2 udp 17 [ASSURED] mark=0\n');
put('/nft', 'table inet fw4 {\n\tflowtable ft {\n\t\tflags offload;\n\t}\n}\n');
o = call();
eq([ o.software, o.hardware, o.hardware_driver, o.active ], [ true, true, true, 'hardware' ], 'packet engine in use');
eq(o.flows, { total: 4, software: 1, hardware: 2 }, 'connections by how they are forwarded');

put('/nft', 'table inet fw4 {\n\tflowtable ft {\n\t}\n}\n');
eq(call().active, 'software', 'a flowtable without the offload flag');

print(`cortex.hw: ${passed} passed, ${failed} failed\n`);
exit(failed ? 1 : 0);
