// rpcd ucode plugin: object "cortex.wan" for the Internet page: IPv6 through
// the router in front.
//
//   upstream6 { action: status|install|remove, host, user, password }
//       -> { ok, kind, installed, allowed: [..], fingerprint, iaid, zone } | { ok: false, error }
//       lets Internet IPv6 through the router in front (an OpenWrt modem)
//       to this router only, over SSH (/usr/libexec/cortex-upstream6); the
//       password is used for this call and never stored
'use strict';

import { writefile, popen, chmod } from 'fs';

const methods = {
	upstream6: {
		args: { action: '', host: '', user: '', password: '' },
		call: function(req) {
			const a = req.args ?? {};
			const act = a.action ?? 'status';
			const host = trim(a.host ?? ''), user = trim(a.user ?? '') || 'root';

			if (!(act in [ 'status', 'install', 'remove' ]))
				return { ok: false, error: 'Unknown action.' };
			if (!match(host, /^[A-Za-z0-9:][A-Za-z0-9.:-]{0,252}$/) || !match(user, /^[a-z_][a-z0-9_-]{0,31}$/))
				return { ok: false, error: 'Enter the address and user name of the router in front.' };

			/* the password: a 0600 file the helper reads and deletes at once */
			const pw = '/var/run/cortex-upstream6.pw';
			writefile(pw, '');
			chmod(pw, 0o600);
			writefile(pw, a.password ?? '');

			const p = popen(`/usr/libexec/cortex-upstream6 ${act} '${host}' '${user}' 2>/dev/null`);
			const out = p?.read('all') ?? '';
			p?.close();
			system(`rm -f ${pw}`);

			const r = {};
			for (let l in split(out, '\n')) {
				const m = match(l, /^([a-z]+)=(.*)$/);
				if (m) r[m[1]] = m[2];
			}
			if (r.error) return { ok: false, error: r.error, fingerprint: r.fingerprint };
			if (!r.kind) return { ok: false, error: 'No answer from the router.', fingerprint: r.fingerprint };

			return {
				ok: true, kind: r.kind, model: r.model || null, fingerprint: r.fingerprint || null,
				installed: r.installed == '1', iaid: r.iaid || null, zone: r.zone || null,
				allowed: filter(split(trim(r.allowed ?? ''), ' '), (x) => length(x) > 0)
			};
		}
	}
};

return { 'cortex.wan': methods };
