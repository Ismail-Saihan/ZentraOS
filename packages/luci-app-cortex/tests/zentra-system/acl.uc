// The permission files: what they grant without a sign-in, and to a read-only one.
// ucode acl.uc DIR...   (a directory that is not there is skipped)
'use strict';
import * as fs from 'fs';

let bad = 0, access = false;

function fail(msg) { bad++; printf('FAIL %s\n', msg); }

for (let dir in ARGV)
	for (let f in fs.lsdir(dir) ?? []) {
		let groups;

		try { groups = json(fs.readfile(`${dir}/${f}`)); }
		catch (e) { fail(`${f}: not JSON`); continue; }

		for (let name, g in groups) {
			for (let mode in [ 'read', 'write' ]) {
				const s = g[mode]?.ubus?.session ?? [];

				if ('login' in s || '*' in s) fail(`${f}: ${name} grants session.login`);
				if (name == 'luci-app-cortex' && mode == 'read' && 'access' in s) access = true;
			}
			/* the sign-in page asks session.access, and shows "Session expired" when refused */
			if (name == 'unauthenticated' && sprintf('%J', [ g.read, g.write ]) != sprintf('%J', [ { ubus: { session: [ 'access' ] } }, null ]))
				fail(`${f}: without a sign-in there is session.access and nothing else`);
			for (let m in [ 'add', 'set', 'delete', 'order', 'rename', 'revert', 'apply', 'confirm' ])
				if (m in (g.read?.ubus?.uci ?? [])) fail(`${f}: ${name} lets a reader use uci.${m}`);
			for (let p, how in g.read?.file ?? {})
				if ('write' in how) fail(`${f}: ${name} lets a reader write ${p}`);
		}
	}

/* without it a refused call looks like an ended session to the pages */
if (!access) fail('luci-app-cortex: signed-in pages cannot ask session.access');
if (!bad) print('ok   permission files\n');
exit(bad ? 1 : 0);
