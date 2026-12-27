// rpcd ucode plugin: object "zentra.net", safe apply (cortex.safeapply).
//
//   status                      -> { pending: { token, left } | null, notice, addresses, web }
//       addresses: the static IPv4 addresses in force, { network: [ "a.b.c.d/n" ] };
//       web: the web interface's { http: [ ports ], https: [ ports ], redirect }
//   arm { configs, moved, wait } -> { ok, token, timeout, settle } | { ok: false, error, left }
//       copy the configs aside; the caller then applies its changes. moved:
//       the network whose address, the one the browser uses, changes; wait:
//       why the proof may take longer (cortex.safeapply timeout())
//   undo { token }              -> { ok }   put the old settings back now
//   dismiss                     -> { ok }   the notice was read
//   check { options, servers }  -> { ok, error }
//       would dnsmasq start with these dhcp-option and server values? It tests
//       them (--test) and exits; nothing is changed
// The confirmation itself is /www/cgi-bin/zentra-confirm.
'use strict';

import { cursor } from 'uci';
import { connect } from 'ubus';
import { busy } from 'zentra.update';
import { create, router_env, new_token, valid_token, timeout } from 'cortex.safeapply';
import { mkdir, unlink, writefile } from 'fs';

const sa = () => create(router_env(connect()));
const list = (v) => type(v) == 'array' ? v : v != null ? split(v, /[ \t]+/) : [];

function bits(mask) {
	const m = iptoarr(mask ?? '');
	let n = 0;

	for (let b in (m ?? []))
		for (let i = 7; i >= 0 && (b >> i) & 1; i--)
			n++;

	return n;
}

function addresses(c) {
	const out = {};

	c.foreach('network', 'interface', (s) => {
		if (s.proto == 'static' && s['.name'] != 'loopback' && s.disabled != '1')
			out[s['.name']] = map(filter(list(s.ipaddr), length), (a) => index(a, '/') > 0 ? a : `${a}/${s.netmask ? bits(s.netmask) : 24}`);
	});

	return out;
}

function web(c) {
	const ports = (o) => uniq(filter(map(list(c.get('uhttpd', 'main', o)), (l) => +match(l, /([0-9]+)$/)?.[1]), (p) => p > 0));

	return { http: ports('listen_http'), https: ports('listen_https'), redirect: c.get('uhttpd', 'main', 'redirect_https') == '1' };
}

const methods = {
	status: {
		call: function() {
			const a = sa(), p = a.pending(), c = cursor();

			return { pending: p ? { token: p.state.token, left: p.left } : null, notice: a.notice(), addresses: addresses(c), web: web(c) };
		}
	},

	arm: {
		args: { configs: [], moved: '', wait: '' },
		call: function(req) {
			if (busy())
				return { ok: false, error: 'updating' };

			const token = new_token();
			let moved = null;

			if (!token)
				return { ok: false, error: 'token' };
			if (!timeout(req.args.wait))
				return { ok: false, error: 'invalid' };

			if (length(req.args.moved)) {
				const c = cursor(), n = req.args.moved;

				if (!match(n, /^[A-Za-z0-9_]{1,15}$/) || c.get('network', n) != 'interface')
					return { ok: false, error: 'invalid' };
				moved = { net: n, device: c.get('network', n, 'device'), from: addresses(c)[n]?.[0] ?? null };
			}

			mkdir('/etc/zentra', 0700);

			const r = sa().arm({ configs: req.args.configs, token, moved, timeout: timeout(req.args.wait, moved) });

			if (!r.ok)
				return r;

			/* no watcher, no way back: do not let the change go ahead */
			if (system([ '/etc/init.d/zentra-safeapply', 'start' ]) != 0) {
				sa().undo(token);
				return { ok: false, error: 'watch' };
			}

			return { ...r, token };
		}
	},

	check: {
		args: { options: [], servers: [] },
		call: function(req) {
			let conf = '';

			for (let k, name in { options: 'dhcp-option', servers: 'server' })
				for (let v in (req.args[k] ?? [])) {
					/* one printable line each, so that no other setting can follow it */
					if (type(v) != 'string' || !match(v, /^[ -~]{1,250}$/) || length(conf) > 30000)
						return { ok: false, error: 'invalid' };
					conf += `${name}=${v}\n`;
				}

			const f = '/var/run/zentra-dnsmasq-check';

			unlink(f);
			if (writefile(f, conf) != length(conf))
				return { ok: false, error: 'space' };

			const rc = system([ '/usr/sbin/dnsmasq', '--test', `--conf-file=${f}` ]);

			unlink(f);

			return { ok: rc == 0 };
		}
	},

	undo: { args: { token: '' }, call: (req) => valid_token(req.args.token) ? sa().undo(req.args.token) : { ok: false } },
	dismiss: { call: () => { sa().dismiss(); return { ok: true }; } }
};

return { 'zentra.net': methods };
