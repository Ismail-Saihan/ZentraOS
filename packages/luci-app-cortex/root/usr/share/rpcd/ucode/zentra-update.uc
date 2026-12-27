// rpcd ucode plugin: object "zentra.update", online updates for the pages.
//   status           -> { current, available, version, date, size, notes, checked, error, auto, skipped, busy, progress }
//   check            -> { ok }  look for a new version now (in the background)
//   skip { version } -> { ok }  do not offer this version again
//   install { version } -> { ok } | { error: busy | none | failed }
// Licensed to the public under the Apache License 2.0.
'use strict';

import * as fs from 'fs';
import { cursor } from 'uci';
import { RELEASE, DIR, version_of, newer, busy, AUTO_OFF, INSTALL_SECONDS, unconfirmed } from 'zentra.update';

const HELPER = '/usr/libexec/zentra-update';
const RUNNER = '/usr/libexec/zentra-job';

function read(name) {
	try { return json(fs.readfile(`${DIR}/${name}`)); }
	catch (e) { return null; }
}

function status() {
	const c = cursor(), s = read('status.json') ?? {}, current = version_of(trim(fs.readfile(RELEASE) ?? ''));
	const skipped = c.get('zentra-update', 'main', 'skip') ?? '';

	return { current, available: !!s.version && newer(s.version, current), version: s.version, date: s.date, size: s.size, notes: s.notes,
		checked: s.checked, error: s.error, auto: c.get('zentra-update', 'main', 'auto') != AUTO_OFF, skipped: !!s.version && skipped == s.version,
		busy: busy(), progress: read('progress.json') };
}

const methods = {
	status: {
		call: status
	},

	check: {
		call: () => (system([ '/bin/sh', '-c', `${HELPER} check >/dev/null 2>&1 &` ]), { ok: true })
	},

	skip: {
		args: { version: '' },
		call: function(req) {
			const v = req.args.version, c = cursor();

			if (length(v) && version_of(v) != v)
				return { error: 'none' };
			c.set('zentra-update', 'main', 'zentra-update');
			c.set('zentra-update', 'main', 'skip', v);

			return c.commit('zentra-update') ? { ok: true } : { error: 'failed' };
		}
	},

	install: {
		args: { version: '' },
		call: function(req) {
			const s = status();

			if (s.busy)
				return { error: 'busy' };
			if (!s.available || req.args.version != s.version)
				return { error: 'none' };
			if (unconfirmed())
				return { error: 'pending' };
			/* the last attempt's progress is not this one's */
			fs.unlink(`${DIR}/progress.json`);

			return system([ RUNNER, 'run', 'sys-update', `${INSTALL_SECONDS}`, HELPER, 'install', s.version ]) == 0 ? { ok: true } : { error: 'failed' };
		}
	}
};

return { 'zentra.update': methods };
