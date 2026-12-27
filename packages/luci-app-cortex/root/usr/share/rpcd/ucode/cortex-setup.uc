// rpcd ucode plugin: object "cortex.setup", the parts of the Cortex setup
// wizard (view cortex/setup) that the system's own calls do not cover.
//
//   status   -> { done, how, reason, password_set, hwnat }
//     done:         setup is finished (cortex.setup.done = 1)
//     how:          completed | skipped (set by set_done), else null
//     reason:       why /etc/uci-defaults/82_luci-cortex-setup marked an
//                   existing router as set up (password, customised)
//     password_set: root has a password (the same test as the theme's
//                   "No password set" banner: an empty shadow field)
//     hwnat:        the chip's packet engine (hardware NAT) is there
//   set_done { state: completed | skipped } -> { ok }
//     writes and commits cortex.setup.done = 1 at once (no Save & Apply):
//     used by "Skip setup". Finishing the wizard stages the same option in
//     the caller's session with everything else instead, so a rollback
//     also undoes it.
//
// No shell command is run, and no argument becomes part of a path or a
// file's contents except through the fixed choices above.
'use strict';

import { readfile, writefile, access } from 'fs';
import { cursor } from 'uci';

/* the host tests point this at a fixture tree; rpcd never sets it */
const ROOT = getenv('CORTEX_SETUP_ROOT') ?? '';
const P = (p) => ROOT + p;

const STATES = { completed: true, skipped: true };

function uci_cursor() {
	return ROOT ? cursor(P('/etc/config'), P('/tmp/.uci')) : cursor();
}

function password_set() {
	for (let l in split(readfile(P('/etc/shadow')) ?? '', '\n')) {
		const f = split(l, ':');

		if (f[0] == 'root')
			return length(f) > 1 && f[1] != '';
	}

	return false;
}

const methods = {
	status: {
		call: function() {
			const c = uci_cursor();
			const s = c.get_all('cortex', 'setup') ?? {};

			return {
				done: s.done == '1',
				how: STATES[s.how] ? s.how : null,
				reason: s.reason ?? null,
				password_set: password_set(),
				hwnat: access(P('/sys/kernel/debug/ppe0')) == true
			};
		}
	},

	set_done: {
		args: { state: 'completed' },
		call: function(req) {
			const state = req.args?.state;

			if (type(state) != 'string' || !STATES[state])
				return { ok: false, error: 'state must be completed or skipped' };

			/* writefile returns the bytes written (0 here), null on error */
			if (!access(P('/etc/config/cortex')) && writefile(P('/etc/config/cortex'), '') == null)
				return { ok: false, error: 'Could not create /etc/config/cortex.' };

			const c = uci_cursor();

			if (c.get('cortex', 'setup') != 'setup')
				c.set('cortex', 'setup', 'setup');

			c.set('cortex', 'setup', 'done', '1');
			c.set('cortex', 'setup', 'how', state);

			return c.commit('cortex') ? { ok: true } : { ok: false, error: 'Could not save the setting.' };
		}
	}
};

return { 'cortex.setup': methods };
