// rpcd ucode plugin: object "zentra.vpn" for OpenVPN in Settings > VPN.
//
//   status                 -> { now, installed, max_people, port, vpns: { <if>: { up, since,
//                               ip, server, rx, tx, routes, dns, domains, clash, reason,
//                               user, has_pass, has_keypass, remotes, people, upnp } },
//                               waiting: { <if>: { <rev>: { remotes, needs_user, needs_keypass,
//                               user, has_pass, has_keypass } } } }
//                             waiting: files that were stored and are not applied yet
//   check { text, files }  -> what an uploaded .ovpn file holds (cortex.ovpn parse()),
//                             without its contents, or { error, part }
//   store { iface, rev, text, files, user, pass, keypass } -> { ok, rev } | { ok: false, error }
//       text '' keeps the file of revision rev (the one the page shows), an
//       empty password its password. The files get a new revision and are used
//       once the interface's cortex_rev names it; those in use stay as they are
//   server_keys { iface, port, transport }                  -> { ok }
//   person_keys { iface, person }          -> { ok }
//   person_file { iface, person, host, port, transport } -> { ok, text }
//       port, transport: the server's saved settings, maybe not applied yet
//   reconnect { iface }                    -> { ok }
//
// Passwords and keys never leave the router; a person's own file does, for
// whoever may change the settings.
// Licensed to the public under the Apache License 2.0.
'use strict';

import { readfile, writefile, access, mkdir, rmdir, chmod, rename, unlink, stat, lsdir } from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';
import * as o from 'cortex.ovpn';

const BIN = '/usr/sbin/openvpn';
const CERT = '/usr/libexec/zentra-cert';
const PERSON_DAYS = '7300';
const NET = '/sys/class/net';

const no = (error, part) => ({ ok: false, error, part });
const run = (...a) => system(a) == 0;
const line = (s) => type(s) == 'string' && length(s) <= 512 && !match(s, /[\r\n]/) && index(s, '\x00') < 0;

function secret(path, text) {
	/* never readable by others, not even for a moment */
	const t = `${path}.new`;

	if (writefile(t, '') == null || !chmod(t, 0600) || writefile(t, text) == null) return false;

	return rename(t, path);
}

function parse_json(s) {
	try { return json(s); } catch (e) { return null; }
}

/* a subnet of the VPN that is also a subnet of a local network */
function clash(c, routes) {
	let hit = null;

	c.foreach('network', 'interface', (s) => {
		const ip = s.proto == 'static' && s['.name'] != 'loopback' ? o.list(s.ipaddr)[0] : null;
		const a = ip ? o.subnet(index(ip, '/') > 0 ? ip : `${ip}/${o.mask_bits(s.netmask ?? '255.255.255.0')}`) : null;

		for (let r in a ? routes ?? [] : []) {
			const b = o.subnet(r);

			if (b && b.bits > 0 && a.first < b.first + b.size && b.first < a.first + a.size) hit ??= r;
		}
	});

	return hit;
}

const files_ok = (f) => f == null || (type(f) == 'object' && !length(filter(values(f), (x) => type(x) != 'string' || length(x) > o.MAX_FILE)));

function about(p) {
	return p.error ? { error: p.error, part: p.part } : { remotes: p.remotes, user: p.user, login: !!p.login, keypass: p.keypass, missing: p.missing, refused: p.refused, unused: p.unused, unchecked: p.unchecked, open: p.open };
}

/* what the page may know about the client files in directory d */
function facts(d) {
	const info = parse_json(readfile(`${d}/info.json`) || '{}') ?? {};

	return { remotes: info.remotes ?? [], needs_user: info.user, needs_keypass: info.keypass, user: split(readfile(`${d}/auth`) ?? '', '\n')[0],
		has_pass: !!access(`${d}/auth`), has_keypass: !!access(`${d}/askpass`) };
}

/* revisions nobody has used yet: { interface: { revision: facts } } */
function waiting() {
	const out = {};

	for (let i in lsdir(o.DIR) ?? [])
		for (let f in o.is_iface(i) ? lsdir(`${o.DIR}/${i}`) ?? [] : []) {
			const rev = o.rev_of(f), d = `${o.DIR}/${i}/${f}`;

			if (rev && !access(`${d}/used`)) (out[i] ??= {})[rev] = facts(d);
		}

	return out;
}

const methods = {
	status: {
		call: function() {
			const c = cursor(), vpns = {}, up = clock(true)[0], now = time();

			c.load('network');
			c.foreach('network', 'interface', (s) => {
				if (s.proto != o.PROTO) return;

				const n = s['.name'], r = `${o.RUN}/${n}`;
				const st = parse_json(readfile(`${r}/state`) || 'null');
				const count = (k) => +(readfile(`${NET}/${o.device(n)}/statistics/${k}`) ?? 0);
				const v = { up: !!st, since: st ? now - (up - st.since) : null, rx: count('rx_bytes'), tx: count('tx_bytes') };

				if (s.cortex_role == 'server') {
					v.people = {};
					for (let p, x in o.people_online(readfile(`${r}/status`))) v.people[p] = x;
					v.upnp = parse_json(readfile(`${r}/upnp`) || 'null');
				}
				else {
					for (let k in [ 'ip', 'server', 'routes', 'dns', 'domains' ]) v[k] = st?.[k];
					v.clash = clash(c, st?.routes);
					for (let k, x in facts(o.files_dir(n, s.cortex_rev))) v[k] = x;
				}
				if (!st) v.reason = o.reason(readfile(`${r}/log`), s.cortex_role == 'server');
				vpns[n] = v;
			});

			return { now, installed: !!access(BIN), max_people: o.MAX_PEOPLE, port: o.PORT, vpns, waiting: waiting() };
		}
	},

	check: {
		args: { text: '', files: {} },
		call: function(req) {
			return files_ok(req.args.files) ? about(o.parse(req.args.text, req.args.files)) : { error: 'This file is too large for an OpenVPN profile.' };
		}
	},

	store: {
		args: { iface: '', rev: '', text: '', files: {}, user: '', pass: '', keypass: '' },
		call: function(req) {
			const a = req.args, d = `${o.DIR}/${a.iface}`;

			if (!o.is_iface(a.iface)) return no('This name is not valid.');
			for (let k in [ 'user', 'pass', 'keypass' ])
				if (!line(a[k] ?? '')) return no('This password or user name has a character OpenVPN cannot use.');
			if (!files_ok(a.files)) return no('This file is too large for an OpenVPN profile.');

			const used = cursor().get_all('network', a.iface);
			const from = o.files_dir(a.iface, o.is_rev(a.rev) ? a.rev : used?.cortex_rev);
			let p = null, info = parse_json(readfile(`${from}/info.json`) || 'null');

			if (length(a.text)) {
				p = o.parse(a.text, a.files);
				if (p.error) return no(p.error, p.part);
				if (length(p.missing)) return no('A file the profile needs is missing.', p.missing[0]);
				info = { remotes: p.remotes, user: p.user, keypass: p.keypass };
			}
			else if (!info) return no('Upload the .ovpn file first.');

			const old = split(readfile(`${from}/auth`) ?? '', '\n');
			const user = length(a.user) ? a.user : p?.login?.user ?? old[0];
			const pass = length(a.pass) ? a.pass : p?.login?.pass ?? (user == old[0] ? old[1] : null);

			if (info.user && (!length(user) || !length(pass))) return no('Enter the user name and the password of this VPN.', 'user');
			if (info.keypass && !length(a.keypass) && !access(`${from}/askpass`)) return no('Enter the password of the key.', 'keypass');

			const profile = p?.text ?? readfile(`${from}/profile.ovpn`);
			const askpass = length(a.keypass) ? `${a.keypass}\n` : readfile(`${from}/askpass`);

			if (!length(profile)) return no('Upload the .ovpn file first.');
			mkdir('/etc/openvpn', 0755); mkdir(o.DIR, 0700); mkdir(d, 0700);
			/* the name of a removed VPN: its files may not be deleted any more */
			if (!used) unlink(`${d}/used`);

			let rev = time();

			while (stat(o.rev_dir(a.iface, rev)) || '' + rev == used?.cortex_rev) rev++;

			const to = o.rev_dir(a.iface, rev);
			let ok = mkdir(to, 0700);

			ok = ok && secret(`${to}/profile.ovpn`, profile) && secret(`${to}/info.json`, sprintf('%J', info));
			if (info.user) ok = ok && secret(`${to}/auth`, `${user}\n${pass}\n`);
			if (info.keypass) ok = ok && secret(`${to}/askpass`, askpass);
			if (ok) return { ok: true, rev: '' + rev };

			for (let f in lsdir(to) ?? []) unlink(`${to}/${f}`);
			rmdir(to);

			return no('The router could not save the file. Is its storage full?');
		}
	},

	/* before a server is saved: its certificates, and whether port is free */
	server_keys: {
		args: { iface: '', port: '', transport: '' },
		call: function(req) {
			const a = req.args, cur = cursor().get_all('network', a.iface ?? ''), t = a.transport == 'tcp' ? 'tcp' : 'udp';
			const own = cur?.proto == o.PROTO && cur.disabled != '1' && cur.cortex_port == a.port && cur.cortex_transport == t;

			if (!o.is_iface(a.iface)) return no('This name is not valid.');
			if (length(a.port) && !own && o.port_busy([ readfile(`/proc/net/${t}`), readfile(`/proc/net/${t}6`) ], a.port))
				return no('This router itself already uses this port. Choose another one.', 'port');

			return run(o.CLI, 'keys', a.iface) ? { ok: true } : no('The router could not make the certificates.');
		}
	},

	person_keys: {
		args: { iface: '', person: '' },
		call: function(req) {
			const iface = req.args.iface, person = req.args.person, d = `${o.DIR}/${iface}`;

			if (!o.is_iface(iface) || !o.is_person(person) || !run(o.CLI, 'keys', iface)) return no('The router could not make the certificates.');
			if (access(`${d}/people/${person}.crt`)) return { ok: true };

			return run(CERT, 'issue', `${d}/ca.key`, `${d}/ca.crt`, `${d}/people/${person}.key`, `${d}/people/${person}.crt`, person, 'client', PERSON_DAYS)
				? { ok: true } : no('The router could not make the certificates.');
		}
	},

	person_file: {
		args: { iface: '', person: '', host: '', port: '', transport: '' },
		call: function(req) {
			const iface = req.args.iface, person = req.args.person, host = req.args.host, d = `${o.DIR}/${iface}`;

			if (!o.is_iface(iface) || !o.is_person(person)) return no('This name is not valid.');

			const used = cursor().get_all('network', iface);
			const s = { cortex_port: length(req.args.port) ? req.args.port : used?.cortex_port, cortex_transport: length(req.args.transport) ? req.args.transport : used?.cortex_transport };
			const f = { ca: readfile(`${d}/ca.crt`), cert: readfile(`${d}/people/${person}.crt`), key: readfile(`${d}/people/${person}.key`), tc: readfile(`${d}/tc.key`) };

			if (used && used.proto != o.PROTO) return no('This name is not valid.');
			if (length(filter(values(f), (x) => !x))) return no('The router no longer has the key of this device. Remove this entry and create it again.');

			const text = o.person_file(s, f, host);

			return text ? { ok: true, text } : no('Enter the public address of this router in the server\'s settings first.');
		}
	},

	reconnect: {
		args: { iface: '' },
		call: function(req) {
			const n = req.args.iface ?? '';

			if (!o.is_iface(n) || cursor().get('network', n, 'proto') != o.PROTO) return no('This name is not valid.');
			connect()?.call(`network.interface.${n}`, 'down');
			connect()?.call(`network.interface.${n}`, 'up');

			return { ok: true };
		}
	}
};

return { 'zentra.vpn': methods };
