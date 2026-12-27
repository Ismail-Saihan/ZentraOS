// rpcd ucode plugin: object "zentra.wan" for Settings > Internet: Dynamic
// DNS, UPnP and the actions on a connection.
//
//   ddns_status            -> { installed, now, providers: [ { name, v4, v6, user, pass } ],
//                               services: [ { id, provider, host, zone, user, has_pass, url,
//                               iface, family, source, enabled, waiting, running, updated,
//                               next, ip, problem, problem_time } ] }
//       the entries as saved in this session; waiting: saved, but not
//       confirmed yet, so it has no state of its own
//       passwords and tokens never leave the router: has_pass says that one
//       is saved, url is a custom address without its sign-in and query
//   ddns_save { id, provider, host, zone, user, pass, url, iface, family,
//               source, enabled }   -> { ok, id } | { ok: false, field, error }
//       id '' makes a new entry; an empty pass or url keeps the saved one
//   ddns_remove { id }                          -> { ok }
//       both only save in the caller's session, as the pages do with uci:
//       Unsaved Changes applies it (cortex.zentraddns then restarts it)
//   ddns_update { id }, ddns_clear { id }       -> { ok }, at once
//   upnp_status            -> { installed, running, now, mappings: [ ... ] }
//   upnp_remove { proto, port }     -> { ok }
//       takes the mapping out of the daemon's lease file and restarts it,
//       which sets up the remaining ones again, and ends the device's
//       connections, so an open one does not outlive its port
//   connection { iface, action }    -> { ok }
//       action: renew (DHCP: ask for the lease again), release (hang up),
//       connect, reconnect; only for an Internet connection
//
// Licensed to the public under the Apache License 2.0.
'use strict';

import { readfile, writefile, access, lsdir, unlink, popen, mkdir, open } from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';
import * as z from 'cortex.zentrawan';
import * as dd from 'cortex.zentraddns';
import { with_session } from 'cortex.common';

const DDNS_LIB = '/usr/lib/ddns';
const PROVIDERS = '/usr/share/ddns/default';

const UPNP_BIN = '/usr/sbin/miniupnpd';
const UPNP_INIT = '/etc/init.d/miniupnpd';
const UPNP_LEASES = '/var/run/miniupnpd.leases';
const CONNTRACK = '/proc/net/nf_conntrack';

const run = (...cmd) => system(cmd) == 0;
const no = (error, field) => ({ ok: false, error, field });

function output(cmd) {
	const p = popen(cmd, 'r');
	const out = p?.read('all') ?? '';

	p?.close();
	return out;
}

function providers() {
	const out = [];

	for (let f in sort(lsdir(PROVIDERS) ?? [])) {
		if (!match(f, /^[A-Za-z0-9._-]+\.json$/)) continue;

		let d = null;

		try { d = json(readfile(`${PROVIDERS}/${f}`)); } catch (e) { continue; }

		const p = z.provider(d);

		/* one with a script of its own only when that script is here */
		if (p && (!p.script || access(`${DDNS_LIB}/${p.script}`)))
			push(out, p);
	}

	return out;
}

function sections(c) {
	const out = [];

	c.load('ddns');
	c.foreach('ddns', 'service', (s) => {
		if (z.valid_id(s['.name']) && (s.lookup_host != z.EXAMPLE_HOST || s.enabled == '1'))
			push(out, s);
	});

	return out;
}

/* fn(c): c has the settings as the caller's session has them saved */
const bus = connect();
const staged = (req, fn) => with_session(bus, req, [ 'ddns', 'firewall' ], fn);

const find = (c, id) => filter(sections(c), (s) => s['.name'] == id)[0];

const is_wan = (c, iface) => {
	let found = false;

	c.load('firewall');
	c.foreach('firewall', 'zone', (s) => {
		if (s.name == 'wan' && iface in (type(s.network) == 'array' ? s.network : split(s.network ?? '', ' ')))
			found = true;
	});

	return found;
};

const NAMES = { provider: '', host: '', zone: '', user: '', pass: '', url: '', iface: '', family: '4', source: 'network', enabled: true, id: '' };

const methods = {
	ddns_status: {
		call: function(req) {
			const installed = !!access(dd.INIT);

			if (!installed) return { installed, providers: [], services: [] };

			return staged(req, (c) => {
				const used = dd.entries(cursor());
				const now = time(), up = int(split(readfile('/proc/uptime') ?? '0', ' ')[0]);
				const log = output('logread -t -e ddns-scripts 2>/dev/null');
				const file = (id, x) => readfile(`${dd.RUN}/${id}.${x}`);

				return {
					installed, now, providers: map(providers(), (p) => ({ name: p.name, v4: p.v4, v6: p.v6, user: p.user, pass: p.pass })),
					services: map(sections(c), (s) => {
						const id = s['.name'], cf = s.service_name == z.CLOUDFLARE;
						const pid = trim(file(id, 'pid') ?? '');
						const updated = z.from_uptime(file(id, 'update'), up, now);
						const cleared = +trim(readfile(`${dd.DIR}/${id}`) ?? '0');
						const p = z.ddns_problem(log, id);
						const ip = trim(file(id, 'ip') ?? '');

						const entry = {
							id, provider: s.service_name ?? '', host: s.lookup_host ?? s.domain ?? '',
							zone: cf ? split(s.domain ?? '', '@')[1] ?? '' : '', user: cf ? '' : s.username ?? '',
							has_pass: length(s.password) > 0, url: s.service_name ? null : z.url_label(s.update_url),
							iface: s.interface ?? '', family: s.use_ipv6 == '1' ? '6' : '4',
							source: s.ip_source == 'web' ? 'web' : 'network', enabled: s.enabled == '1',
							waiting: used[id] != dd.text_of(s)
						};

						/* the updater still runs the entry from before, or none */
						return entry.waiting ? entry : {
							...entry,
							running: match(pid, /^[0-9]+$/) != null && !!access(`/proc/${pid}`),
							updated, next: z.from_uptime(file(id, 'nextcheck'), up, now),
							ip: iptoarr(ip) ? ip : null,
							...(p && p.time > cleared && p.time > (updated ?? 0) ? { problem: p.text, problem_time: p.time } : {})
						};
					})
				};
			});
		}
	},

	ddns_save: {
		args: NAMES,
		call: function(req) {
			if (!access(dd.INIT)) return no('Dynamic DNS is not installed on this router.');

			const a = { ...NAMES, ...(req.args ?? {}) };
			return staged(req, (c) => {
				const old = a.id != '' ? find(c, a.id) : null;

				if (a.id != '' && !old) return no('This entry does not exist any more.');

				const prov = filter(providers(), (p) => p.name == a.provider)[0];
				const r = z.ddns_options(a, old, prov);

				if (r.error) return no(r.error, r.field);
				if (!is_wan(c, a.iface)) return no('Choose an Internet connection.', 'iface');

				let id = a.id;

				if (!old) {
					for (let i = 1; ; i++)
						if (c.get('ddns', id = `ddns${i}`) == null) break;
					c.set('ddns', id, 'service');
				}

				for (let k, v in r.set)
					if (v != null) c.set('ddns', id, k, v);
					else if (old?.[k] != null) c.delete('ddns', id, k);

				dd.remember();

				return { ok: true, id };
			});
		}
	},

	ddns_remove: {
		args: { id: '' },
		call: function(req) {
			const id = req.args?.id;

			return staged(req, (c) => {
				if (!z.valid_id(id) || !find(c, id)) return no('This entry does not exist any more.');

				dd.remember();
				c.delete('ddns', id);

				return { ok: true };
			});
		}
	},

	ddns_update: {
		args: { id: '' },
		call: function(req) {
			const c = cursor(), id = req.args?.id;
			const s = z.valid_id(id) ? find(c, id) : null;

			if (!s) return no('This entry does not exist any more.');
			if (s.enabled != '1') return no('Turn the entry on first.');

			return dd.restart(id, true) ? { ok: true } : no('Dynamic DNS did not start.');
		}
	},

	ddns_clear: {
		args: { id: '' },
		call: function(req) {
			const id = req.args?.id;

			if (!z.valid_id(id) || !find(cursor(), id)) return no('This entry does not exist any more.');

			mkdir(dd.DIR, 0700);
			unlink(`${dd.RUN}/${id}.err`);

			return writefile(`${dd.DIR}/${id}`, `${time()}\n`) ? { ok: true } : no('The router could not clear the error.');
		}
	},

	upnp_status: {
		call: function() {
			const installed = !!access(UPNP_BIN);
			const st = installed ? connect()?.call('service', 'list', { name: 'miniupnpd' }) : null;
			let running = false;

			for (let k, i in st?.miniupnpd?.instances)
				if (i.running) running = true;

			return { installed, running, now: time(), mappings: running ? z.leases(readfile(UPNP_LEASES)) : [] };
		}
	},

	upnp_remove: {
		args: { proto: '', port: 0 },
		call: function(req) {
			const proto = req.args?.proto, port = req.args?.port;

			if (!(proto in [ 'TCP', 'UDP' ]) || type(port) != 'int' || port < 1 || port > 65535)
				return no('Unknown port mapping.');
			if (!access(UPNP_BIN)) return no('UPnP is not installed on this router.');

			/* stopped first: the daemon keeps the file while it runs */
			run(UPNP_INIT, 'stop');

			const r = z.drop_lease(readfile(UPNP_LEASES), proto, port);
			const ok = !r.found || writefile(UPNP_LEASES, r.text) != null;
			const up = run(UPNP_INIT, 'start');

			if (r.found && ok && iptoarr(r.address)) {
				const ct = open(CONNTRACK, 'w');

				ct?.write(`${r.address}\n`);
				ct?.close();
			}

			return !ok ? no('The router could not remove the mapping.') : !up ? no('UPnP did not start again.') :
				r.found ? { ok: true } : no('This mapping is already gone.');
		}
	},

	connection: {
		args: { iface: '', action: '' },
		call: function(req) {
			const iface = req.args?.iface, action = req.args?.action;

			if (!z.valid_id(iface) || !is_wan(cursor(), iface)) return no('Unknown connection.');
			if (!(action in [ 'renew', 'release', 'connect', 'reconnect' ])) return no('Unknown action.');

			const u = connect();
			const st = u?.call('network.interface', 'status', { interface: iface });

			if (!st) return no('Unknown connection.');

			const todo = action == 'renew' ? (st.up && st.proto in [ 'dhcp', 'dhcpv6' ] ? [ 'renew' ] : [ 'down', 'up' ]) :
				action == 'release' ? [ 'down' ] : action == 'connect' ? [ 'up' ] : [ 'down', 'up' ];

			for (let m in todo) {
				u.call('network.interface', m, { interface: iface });
				if (u.error()) return no('The router did not accept the action.');
			}

			return { ok: true };
		}
	}
};

return { 'zentra.wan': methods };
