// OpenVPN of Settings > VPN, the part without side effects: reading an
// uploaded .ovpn file, the configurations OpenVPN runs with, what a
// connection tells netifd, and its status in plain words. Used by
// /usr/libexec/zentra-ovpn and the rpcd plugin zentra.vpn; tests/zentra-vpn.
// Licensed to the public under the Apache License 2.0.
'use strict';

import { access } from 'fs';

/* files that stay: <DIR>/<interface>/; what is running: <RUN>/<interface>/ */
export const DIR = '/etc/openvpn/zentra';
export const RUN = '/var/run/zentra-ovpn';
export const CLI = '/usr/libexec/zentra-ovpn';
export const PROTO = 'openvpn';
export const MAX_FILE = 131072;
export const PORT = 1194;
/* people connected at once: encryption keeps one processor core busy */
export const MAX_PEOPLE = 5;

/* does the whole of s match? ^ and $ also match at line breaks in some
   ucode versions, and these values end up in configuration files */
const whole = (s, re) => type(s) == 'string' && !match(s, /[\r\n]/) && !!match(s, re);

export const is_person = (s) => whole(s, /^p_[0-9a-f]{8}$/);
export const is_iface = (s) => whole(s, /^[A-Za-z][A-Za-z0-9_]{0,10}$/);

export const people_type = (n) => `${PROTO}_${n}`;
export const device = (n) => `ov-${n}`;
/* the clients whose tunnel is kept in use with a ping: many servers end one
   without traffic after some minutes. state(n): what event() wrote, or null
   -> [ [ device, the server's address in the tunnel ] ] */
export const kept = (s) => s.proto == PROTO && s.cortex_role == 'client' && s.cortex_keep == '1' && s.disabled != '1';
export const keep_list = (l, state) => filter(map(filter(l, kept), (s) => [ device(s['.name']), state(s['.name'])?.gw ]), (x) => match(x[1] ?? '', /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/));

/*
 * A client's file and sign-in are saved before the owner confirms the change,
 * maybe much later. So each save has a directory of its own, named by the
 * revision its settings get (cortex_rev), and the connection in use keeps its
 * files until the new revision is applied. Files from before this was so lie
 * in the interface's directory itself.
 */
export const CLIENT_FILES = [ 'profile.ovpn', 'info.json', 'auth', 'askpass' ];
/* seconds that files nobody has used yet wait for Apply Changes */
export const WAIT = 24 * 60 * 60;
export const is_rev = (s) => whole(s, /^[0-9]{1,12}$/);
export const rev_dir = (n, rev) => `${DIR}/${n}/rev-${rev}`;
/* the revision a directory name stands for, or null */
export const rev_of = (f) => substr(f, 0, 4) == 'rev-' && is_rev(substr(f, 4)) ? substr(f, 4) : null;
export const files_dir = (n, rev) => is_rev(rev) && access(rev_dir(n, rev)) ? rev_dir(n, rev) : `${DIR}/${n}`;

const words = (s) => filter(split(replace(s ?? '', /[ \t\r\n]+/g, ' '), ' '), length);
export const list = (v) => type(v) == 'array' ? v : words(v);
export const is_ip4 = (s) => whole(s, /^[0-9.]+$/) && length(iptoarr(s) ?? []) == 4;
export const is_ip6 = (s) => whole(s, /^[0-9A-Fa-f:.]+$/) && length(iptoarr(s) ?? []) == 16;
const is_host = (s) => is_ip4(s) || is_ip6(s) || (whole(s, /^[A-Za-z0-9_]([A-Za-z0-9._-]*[A-Za-z0-9])?$/) && length(s) <= 253);
const is_port = (s) => whole('' + s, /^[0-9]{1,5}$/) && +s >= 1 && +s <= 65535;

/* "255.255.255.0" -> 24, null when it is no netmask */
export function mask_bits(mask) {
	let bits = 0, end = false;

	if (!is_ip4(mask)) return null;
	for (let b in iptoarr(mask))
		for (let i = 7; i >= 0; i--) {
			const one = (b >> i) & 1;

			if (one && end) return null;
			if (one) bits++; else end = true;
		}

	return bits;
}

export function bits_mask(bits) {
	return join('.', map([ 0, 1, 2, 3 ], (i) => {
		const n = max(0, min(8, bits - 8 * i));

		return 256 - (1 << (8 - n));
	}));
}

/* "10.8.0.1/24" -> { ip, net, bits, mask, first, size }, or null */
export function subnet(s) {
	const m = match(s ?? '', /^([0-9.]+)\/([0-9]{1,2})$/);

	if (!m || !is_ip4(m[1]) || +m[2] > 32) return null;

	const bits = +m[2], size = 1 << (32 - bits);
	const a = iptoarr(m[1]);
	const n = a[0] * 16777216 + a[1] * 65536 + a[2] * 256 + a[3];
	const first = n - (n % size);
	const txt = (x) => join('.', [ int(x / 16777216), int(x / 65536) % 256, int(x / 256) % 256, x % 256 ]);

	return { ip: m[1], net: txt(first), bits, mask: bits_mask(bits), first, size, has: (ip) => {
		const b = iptoarr(ip), x = b ? b[0] * 16777216 + b[1] * 65536 + b[2] * 256 + b[3] : -1;

		return is_ip4(ip) && x > first && x < first + size - 1;
	} };
}

/* ------------------------------------------------ reading a .ovpn file */

/* settings that are taken over as they are */
const KEEP = {};
for (let k in [ 'proto', 'proto-force', 'remote', 'remote-random', 'remote-random-hostname', 'port', 'rport', 'connect-timeout', 'server-poll-timeout',
	'cipher', 'ncp-ciphers', 'data-ciphers', 'data-ciphers-fallback', 'auth', 'comp-lzo', 'compress', 'allow-compression', 'key-direction',
	'remote-cert-tls', 'remote-cert-ku', 'remote-cert-eku', 'verify-x509-name', 'tls-version-min', 'tls-version-max', 'tls-cipher', 'tls-ciphersuites',
	'tls-groups', 'tls-cert-profile', 'reneg-sec', 'reneg-bytes', 'reneg-pkts', 'hand-window', 'tran-window', 'tls-timeout', 'tun-mtu', 'fragment',
	'mssfix', 'sndbuf', 'rcvbuf', 'ping', 'ping-restart', 'keepalive', 'replay-window', 'explicit-exit-notify', 'topology', 'redirect-gateway',
	'redirect-private', 'route', 'route-ipv6', 'route-gateway', 'route-metric', 'dhcp-option', 'pull-filter', 'push-peer-info', 'auth-retry' ])
	KEEP[k] = true;

/* nothing to tell about: the router decides these itself */
const QUIET = {};
for (let k in [ 'client', 'tls-client', 'pull', 'dev', 'dev-type', 'dev-node', 'nobind', 'bind', 'lport', 'local', 'float', 'persist-tun', 'persist-key', 'persist-local-ip',
	'persist-remote-ip', 'verb', 'mute', 'mute-replay-warnings', 'resolv-retry', 'connect-retry', 'connect-retry-max', 'auth-nocache', 'user', 'group',
	'route-method', 'route-delay', 'ip-win32', 'tap-sleep', 'windows-driver', 'disable-dco', 'nice', 'register-dns', 'block-outside-dns', 'script-security',
	'ecdh-curve', 'dh', 'fast-io', 'txqueuelen', 'setenv', 'setenv-safe', 'ignore-unknown-option', 'auth-token', 'static-challenge', 'suppress-timestamps' ])
	QUIET[k] = true;

/* lines that would run commands or reach files on the router: refused, and shown */
const DANGER = /^(up|down|down-pre|route-up|route-pre-down|ipchange|tls-verify|tls-export-cert|auth-user-pass-verify|client-connect|client-disconnect|client-crresponse|learn-address|iproute|plugin|dns-updown|config|cd|chroot|writepid|log|log-append|status|daemon|inetd|syslog|management.*|tmp-dir|setcon|providers|engine|askpass|http-proxy-user-pass|replay-persist|capath|x509-track)$/;

/* files: in the file itself as <block>, or beside it */
const PARTS = { ca: 1, cert: 1, key: 1, 'extra-certs': 1, 'tls-auth': 1, 'tls-crypt': 1, 'tls-crypt-v2': 1, 'crl-verify': 1 };

/* one line into words, with the quotes of the .ovpn format; null: unbalanced */
export function tokens(line) {
	const out = [];
	let cur = null, quote = null;

	for (let i = 0; i < length(line); i++) {
		const c = substr(line, i, 1);

		if (quote) {
			if (c == quote) quote = null;
			else if (c == '\\' && quote == '"') cur += substr(line, ++i, 1);
			else cur += c;
		}
		else if (c == '"' || c == "'") { quote = c; cur ??= ''; }
		else if (c == '\\') cur = (cur ?? '') + substr(line, ++i, 1);
		else if (c == ' ' || c == '\t') { if (cur != null) push(out, cur); cur = null; }
		else if ((c == '#' || c == ';') && cur == null) break;
		else cur = (cur ?? '') + c;
	}

	if (quote) return null;
	if (cur != null) push(out, cur);

	return out;
}

/* a word as OpenVPN reads it back, whatever is in it */
const quoted = (w) => match(w, /^[A-Za-z0-9_.:,\/@+=-]+$/) ? w : `"${replace(replace(w, /\\/g, '\\\\'), /"/g, '\\"')}"`;
export const line_of = (w) => join(' ', map(w, quoted));

/* only the -----BEGIN x----- ... -----END x----- parts of a text */
export function pem(text) {
	const out = [];
	let on = false;

	for (let l in split(text ?? '', '\n')) {
		l = trim(l);
		if (match(l, /^-----BEGIN [A-Za-z0-9 ]+-----$/)) on = true;
		if (on) {
			/* base64, hex, and the two headers of an old encrypted key */
			if (length(l) && !match(l, /^[A-Za-z0-9+\/=]+$/) && !match(l, /^-----(BEGIN|END) [A-Za-z0-9 ]+-----$/) &&
			    !match(l, /^(Proc-Type|DEK-Info): [A-Za-z0-9,-]+$/))
				return null;
			push(out, l);
		}
		if (match(l, /^-----END [A-Za-z0-9 ]+-----$/)) on = false;
	}

	return length(out) && !on ? join('\n', out) : null;
}

const no = (error) => ({ error });

/*
 * An uploaded file -> { text, remotes: [ { host, port, proto } ], user, keypass,
 * missing: [ part ], refused: [ name ], unused: [ name ], login }
 * or { error }. text is written new from what was understood, so nothing
 * else of the file reaches OpenVPN. files: { part: text } for parts the
 * file only names.
 */
export function parse(text, files) {
	const out = [], blocks = {}, refused = {}, unused = {}, missing = {}, remotes = [];
	let user = false, login = null, block = null, body = [], inner = null, port = null, proto = 'udp', direction = null, client = false, checked = false, open = false;

	text = replace(text ?? '', /\r/g, '');
	if (ord(text) == 0xef) text = substr(text, 3);
	if (length(text) > MAX_FILE) return no('This file is too large for an OpenVPN profile.');
	if (index(text, '\x00') >= 0) return no('This is not an OpenVPN profile.');

	for (let raw in split(text, '\n')) {
		const l = trim(raw);

		if (block) {
			if (l != `</${block}>`) { push(body, raw); continue; }

			if (PARTS[block]) {
				const p = pem(join('\n', body));

				if (!p) return no(`The part <${block}> of this file is damaged.`);
				blocks[block] = p;
			}
			else if (block == 'auth-user-pass') {
				user = true;
				if (length(trim(body[0] ?? '')) && length(trim(body[1] ?? '')))
					login = { user: trim(body[0]), pass: trim(body[1]) };
			}
			else if (block == 'peer-fingerprint') {
				const f = filter(map(body, trim), length);

				if (!length(f) || length(filter(f, (x) => !match(x, /^[0-9A-Fa-f:]{95}$/)))) return no(`The part <${block}> of this file is damaged.`);
				push(out, '<peer-fingerprint>', ...f, '</peer-fingerprint>');
				blocks.ca ??= '';
			}
			else if (block == 'pkcs12' || block == 'secret') return no(block == 'secret'
				? 'This profile uses a fixed key instead of certificates. OpenVPN no longer supports that: ask for a profile with certificates.'
				: 'This profile holds its certificate in PKCS #12 form, which this router cannot read. Ask for a profile with separate certificate and key.');
			else unused[block] = true;
			block = null; body = [];
			continue;
		}

		if (!length(l) || match(l, /^[#;]/)) continue;

		const b = match(l, /^<([a-z0-9-]+)>$/);

		if (b && b[1] == 'connection') { if (inner) return no('This is not an OpenVPN profile.'); inner = []; continue; }
		if (b) { block = b[1]; continue; }
		if (l == '</connection>' && inner) {
			if (length(inner)) push(out, '<connection>', ...inner, '</connection>');
			inner = null;
			continue;
		}

		const w = tokens(l);

		if (!w || !length(w) || !match(w[0], /^(--)?[A-Za-z0-9-]+$/)) return no('This is not an OpenVPN profile.');
		w[0] = replace(w[0], /^--/, '');

		const k = w[0], add = (x) => push(inner ?? out, line_of(x));

		if (k == 'client' || k == 'tls-client') client = true;
		if ((k == 'dev' || k == 'dev-type') && match(w[1] ?? '', /^tap/)) return no('This profile uses a bridged (TAP) connection, which this router does not support. Ask for a TUN profile.');
		if (k == 'secret') return no('This profile uses a fixed key instead of certificates. OpenVPN no longer supports that: ask for a profile with certificates.');
		if (k == 'pkcs12') return no('This profile holds its certificate in PKCS #12 form, which this router cannot read. Ask for a profile with separate certificate and key.');
		if (k == 'server' || k == 'mode' || k == 'tls-server') return no('This is the configuration of a server. Ask for the file for clients.');
		if (k == 'http-proxy' || k == 'socks-proxy') { unused[k] = true; continue; }

		if (k == 'auth-user-pass') { user = true; continue; }
		if (PARTS[k]) {
			if (w[1] && w[1] != '[inline]') missing[k] = true;
			if (k == 'tls-auth' && w[2]) direction = w[2];
			continue;
		}
		if (match(k, DANGER)) { refused[k] = true; continue; }
		if (QUIET[k]) continue;
		if (!KEEP[k]) { unused[k] = true; continue; }

		if (k == 'remote') {
			if (!is_host(w[1] ?? '') || (w[2] != null && !is_port(w[2])) || (w[3] != null && !match(w[3], /^(udp|tcp)(-client)?[46]?(-client)?$/)))
				return no('The server\'s address in this file is not valid.');
			push(remotes, { host: w[1], port: w[2], proto: w[3] });
		}
		if (match(k, /^(remote-cert-(tls|ku|eku)|verify-x509-name)$/)) checked = true;
		if (k == 'cipher' && lc(w[1] ?? '') == 'none') open = true;
		if (k == 'port' || k == 'rport') port = w[1];
		if (k == 'proto') proto = w[1] ?? 'udp';
		if (k == 'key-direction') { direction = w[1]; continue; }
		add(w);
	}

	if (block || inner) return no('This file is incomplete: a part is not closed.');
	if (!client && !length(remotes)) return no('This is not an OpenVPN profile for clients.');
	if (!length(remotes)) return no('The file does not name a server.');

	for (let k in keys(PARTS)) {
		if (files?.[k] != null) {
			const p = pem(files[k]);

			if (!p) return { error: 'This file is not the one the profile asks for.', part: k };
			blocks[k] = p;
		}
		if (blocks[k] != null) delete missing[k];
	}
	/* a list of revoked servers is an extra check nobody has to have */
	if (missing['crl-verify']) { delete missing['crl-verify']; unused['crl-verify'] = true; }
	if (blocks.ca == null && !missing.ca) missing.ca = true;
	if (blocks.cert != null && blocks.key == null) missing.key = true;
	if (blocks.key != null && blocks.cert == null) missing.cert = true;
	if (blocks.key == null && blocks.cert == null && !missing.key && !missing.cert && !user)
		return no('The file has neither a certificate nor a sign-in, so it cannot connect.');

	if (direction != null && match(direction, /^[01]$/)) push(out, `key-direction ${direction}`);
	for (let k in keys(PARTS))
		if (length(blocks[k])) push(out, `<${k}>`, blocks[k], `</${k}>`);

	return {
		text: join('\n', out) + '\n',
		remotes: map(remotes, (r) => ({ host: r.host, port: +(r.port ?? port ?? PORT), proto: match(r.proto ?? proto, /^tcp/) ? 'tcp' : 'udp' })),
		user, login, keypass: !!match(blocks.key ?? '', /ENCRYPTED/),
		/* anyone with a certificate of this VPN could pose as its server; nothing is encrypted */
		unchecked: !checked && blocks.ca != '', open,
		missing: keys(missing), refused: keys(refused), unused: keys(unused)
	};
}

/* ------------------------------------------- what OpenVPN runs with */

const running = (n) => [
	`dev ${device(n)}`, 'dev-type tun', 'script-security 2', 'dns-updown disable',
	`route-up "${CLI} event ${n}"`, `down "${CLI} event ${n}"`,
	`log-append ${RUN}/${n}/log`, `status ${RUN}/${n}/status 10`, 'status-version 3', 'verb 3', 'mute-replay-warnings'
];

/* the client: profile is the text parse() made; has: which files exist in
   directory dir */
export function client_conf(n, profile, has, dir) {
	return join('\n', [
		'client', 'nobind', 'persist-key', 'route-noexec', 'ifconfig-noexec', 'resolv-retry infinite', 'connect-retry 5 60',
		...(has.auth ? [ `auth-user-pass ${dir}/auth` ] : []),
		...(has.askpass ? [ `askpass ${dir}/askpass` ] : []),
		...running(n)
	]) + '\n' + profile;
}

/*
 * The server. s: its interface section; lans: subnets people may reach;
 * -> text or null when an option is not valid
 */
export function server_conf(n, s, lans) {
	const net = subnet(s.cortex_subnet), d = `${DIR}/${n}`;
	const dns = filter(list(s.cortex_dns), is_ip4);

	if (!net || net.bits < 16 || net.bits > 29 || !is_port(s.cortex_port)) return null;

	return join('\n', [
		'mode server', 'tls-server', `proto ${s.cortex_transport == 'tcp' ? 'tcp-server' : 'udp'}`, `port ${+s.cortex_port}`,
		'topology subnet', 'push "topology subnet"', `ifconfig ${net.ip} ${net.mask}`, `push "route-gateway ${net.ip}"`,
		`ca ${d}/ca.crt`, `cert ${d}/server.crt`, `key ${d}/server.key`, 'dh none', `tls-crypt ${d}/tc.key`, 'remote-cert-tls client',
		'tls-version-min 1.2', `client-config-dir ${RUN}/${n}/people`, 'ccd-exclusive', `max-clients ${MAX_PEOPLE}`,
		'keepalive 10 60', 'persist-key', ...(s.cortex_transport == 'tcp' ? [] : [ 'explicit-exit-notify 1' ]),
		...(s.cortex_scope == 'all' ? [ 'push "redirect-gateway def1"', 'push "block-ipv6"' ] :
			map(filter(map(lans, subnet), (x) => x), (x) => `push "route ${x.net} ${x.mask}"`)),
		...map(length(dns) ? dns : [ net.ip ], (x) => `push "dhcp-option DNS ${x}"`),
		...running(n)
	]) + '\n';
}

/* a person's part of the server: their fixed address; null: not allowed in */
export function person_conf(s, p) {
	const net = subnet(s.cortex_subnet);

	return p.disabled != '1' && net?.has(p.cortex_ip) && p.cortex_ip != net.ip ? `ifconfig-push ${p.cortex_ip} ${net.mask}\n` : null;
}

/* the .ovpn file of a person; f: { ca, cert, key, tc } */
export function person_file(s, f, host) {
	if (!is_host(host ?? '') || !is_port(s.cortex_port)) return null;

	return join('\n', [
		'client', 'dev tun', `proto ${s.cortex_transport == 'tcp' ? 'tcp-client' : 'udp'}`, `remote ${host} ${+s.cortex_port}`,
		'resolv-retry infinite', 'nobind', 'persist-key', 'persist-tun', 'remote-cert-tls server', 'verify-x509-name server name', 'tls-version-min 1.2', 'verb 3',
		'<ca>', trim(f.ca), '</ca>', '<cert>', trim(f.cert), '</cert>', '<key>', trim(f.key), '</key>', '<tls-crypt>', pem(f.tc), '</tls-crypt>'
	]) + '\n';
}

/* ---------------------------------------- what a connection announces */

export function is_domain(s) {
	return length(s) <= 253 && whole(s, /^[A-Za-z0-9_]([A-Za-z0-9_-]*[A-Za-z0-9])?(\.[A-Za-z0-9_]([A-Za-z0-9_-]*[A-Za-z0-9])?)*$/);
}

/* the environment OpenVPN gives its script -> what the other side sent */
export function announced(env) {
	const r = { ip: env.ifconfig_local, routes: [], routes6: [], dns: [], domains: [], all: false, all6: false,
		ip6: is_ip6(env.ifconfig_ipv6_local) ? env.ifconfig_ipv6_local : null };
	const local = env.ifconfig_netmask ? mask_bits(env.ifconfig_netmask) : null;

	if (local != null && local < 32 && is_ip4(r.ip)) {
		const s = subnet(`${r.ip}/${local}`);

		push(r.routes, `${s.net}/${s.bits}`);
	}
	/* topology net30 and p2p name the other end instead of a netmask */
	else if (is_ip4(env.ifconfig_remote)) push(r.routes, `${env.ifconfig_remote}/32`);

	for (let i = 1; env[`route_network_${i}`]; i++) {
		const s = subnet(`${env[`route_network_${i}`]}/${mask_bits(env[`route_netmask_${i}`] ?? '255.255.255.255') ?? 'x'}`);

		if (!s) continue;
		if (s.bits <= 1) r.all = true;
		else push(r.routes, `${s.net}/${s.bits}`);
	}
	for (let i = 1; env[`route_ipv6_network_${i}`]; i++) {
		const m = match(env[`route_ipv6_network_${i}`], /^([0-9A-Fa-f:.]+)\/([0-9]{1,3})$/);

		if (!m || !is_ip6(m[1]) || +m[2] > 128) continue;
		/* 2000::/3 and wider: the whole Internet */
		if (+m[2] <= 3) r.all6 = true;
		else push(r.routes6, m[0]);
	}
	/* OpenVPN 2.7 has a name per protocol, 2.6 and older the first one */
	if (env.redirect_gateway == '1' || +env.route_redirect_gateway_ipv4 > 0) r.all = true;
	if (+env.route_redirect_gateway_ipv6 > 0) r.all6 = true;
	for (let i = 1; env[`foreign_option_${i}`]; i++) {
		const w = words(env[`foreign_option_${i}`]);

		if (w[0] != 'dhcp-option') continue;
		if (w[1] == 'DNS' && is_ip4(w[2])) push(r.dns, w[2]);
		if (match(w[1] ?? '', /^(DOMAIN|DOMAIN-SEARCH|ADAPTER_DOMAIN_SUFFIX)$/) && is_domain(w[2])) push(r.domains, lc(w[2]));
	}

	return r;
}

/* the subnets that go through client s, as "net/bits" */
export function through(s, a) {
	if (s.cortex_scope == 'all') return [ '0.0.0.0/0' ];
	if (s.cortex_scope == 'own') return map(filter(map(list(s.cortex_subnets), (x) => subnet(index(x, '/') > 0 ? x : `${x}/32`)), (x) => x), (x) => `${x.net}/${x.bits}`);

	return a.all ? [ '0.0.0.0/0' ] : a.routes;
}

/* the same for IPv6. A VPN that takes all of IPv4 but has no IPv6: none for
   its devices, or they would go around the VPN with it */
function through6(s, a) {
	const to = (x) => { const m = split(x, '/'); return { target: m[0], netmask: m[1] }; };

	if (s.cortex_scope == 'own') return [];
	if (!a.ip6) return s.cortex_scope != 'all' && a.all ? [ { ...to('::/0'), type: 'unreachable' } ] : [];

	return map(s.cortex_scope == 'all' || a.all || a.all6 ? [ '::/0' ] : a.routes6, to);
}

/*
 * netifd's message for a client that is connected. who: { zones: [ { name,
 * macs, subnets } ] }: whose questions for names go to the VPN's DNS server.
 */
export function client_up(n, s, a, who) {
	const nets = through(s, a);
	const dns = filter(s.cortex_dns_mode == 'usual' ? [] : length(list(s.cortex_dns_server)) ? list(s.cortex_dns_server) : a.dns, is_ip4);
	const to = (x) => { const m = split(x, '/'); return { target: m[0], netmask: m[1] }; };
	const routes = map(nets, (x) => to(x));
	const fw = [];

	/* the names' server is asked through the VPN, also when no route to it
	   was announced */
	for (let d in dns)
		if (!(`${d}/32` in nets)) push(routes, to(`${d}/32`));

	if (s.cortex_dns_mode == 'vpn' && length(dns))
		for (let z in who) {
			const r = { type: 'redirect', src: z.name, dest: n, family: 'ipv4', proto: 'tcp udp', src_dport: '53', dest_ip: dns[0], dest_port: '53', target: 'DNAT', reflection: '0' };

			if (length(z.macs)) push(fw, { ...r, src_mac: z.macs });
			for (let x in z.subnets) push(fw, { ...r, src_ip: x });
		}

	return {
		action: 0, interface: n, ifname: device(n), 'link-up': true, keep: false,
		ipaddr: [ { ipaddr: a.ip, mask: '32' } ],
		...(a.ip6 ? { ip6addr: [ { ipaddr: a.ip6, mask: '128' } ] } : {}),
		routes, routes6: through6(s, a),
		data: { firewall: fw }
	};
}

export function server_up(n, s) {
	const net = subnet(s.cortex_subnet);

	return { action: 0, interface: n, ifname: device(n), 'link-up': true, keep: false, ipaddr: [ { ipaddr: net.ip, mask: '' + net.bits } ] };
}

/* dnsmasq lines: the domains that are asked at the DNS server of VPN n. The
   router itself does not use the VPN's routes, so the device is named */
export function dns_lines(n, s, a) {
	const dns = filter(length(list(s.cortex_dns_server)) ? list(s.cortex_dns_server) : a.dns, is_ip4);
	const doms = filter(length(list(s.cortex_dns_domains)) ? list(s.cortex_dns_domains) : a.domains, is_domain);
	const out = [];

	if (s.cortex_dns_mode != 'domains') return '';
	for (let d in doms) {
		for (let x in dns) push(out, `server=/${lc(d)}/${x}@${device(n)}`);
		if (length(dns)) push(out, `rebind-domain-ok=/${lc(d)}/`);
	}

	return length(out) ? join('\n', out) + '\n' : '';
}

/* ---------------------------------------------------------- status */

/* the newest thing in the log that explains why there is no connection.
   stop: trying again would not help (or lock the account); the last column:
   also for a server, whose log is full of what other people's devices did */
const REASONS = [
	[ /AUTH_FAILED|auth-failure/, 'user', 'The other side refused the username or password.', true ],
	[ /private key password verification failed|Error: private key password|PKCS5 - Requested|Password mismatch|Bad password/i, 'keypass', 'The password of the key is wrong.', true ],
	[ /Cannot load private key|Cannot load certificate|Cannot load CA/i, 'file', 'A certificate or key in the file cannot be used.', true, true ],
	[ /does not match|parsing certificate/i, 'file', 'A certificate or key in the file cannot be used.', true ],
	[ /Socket bind failed|Address (already )?in use/, 'busy', 'Another service of this router already uses this port.', true, true ],
	[ /Options error: (.*)$/, 'file', 'The file has a setting that OpenVPN on this router does not support.', true, true ],
	[ /certificate has expired|has expired|expired/i, 'cert', 'A certificate has expired.', false ],
	[ /VERIFY ERROR|VERIFY KU ERROR|VERIFY EKU ERROR|VERIFY X509NAME ERROR|certificate verif/i, 'cert', 'The certificate of the other side was not accepted.', false ],
	[ /failed to negotiate cipher|no common cipher|OPTIONS ERROR/i, 'cipher', 'The two sides have no encryption method in common.', false ],
	[ /Cannot resolve host/, 'name', 'The name of the server cannot be found.', false ],
	[ /Connection refused|ECONNREFUSED/, 'refused', 'The server is there but refuses the connection.', false ],
	[ /TLS key negotiation failed|TLS handshake failed|Connection timed out|No route to host|Network unreachable|Inactivity timeout|server_poll|server-poll/i, 'silent', 'The server does not answer.', false ]
];

export function reason(log, server) {
	const lines = split(log ?? '', '\n');

	for (let i = length(lines) - 1; i >= 0; i--) {
		if (index(lines[i], 'Initialization Sequence Completed') >= 0) return null;
		for (let r in REASONS) {
			const m = !server || r[4] ? match(lines[i], r[0]) : null;

			if (m) return { code: r[1], text: r[2], stop: r[3], detail: r[1] == 'file' && m[1] ? m[1] : null };
		}
	}

	return null;
}

/* does a program of the router listen on this port? tables: /proc/net/tcp
   and tcp6, or udp and udp6; one that only the router itself reaches (127.0.0.1) counts not */
export function port_busy(tables, port) {
	const want = sprintf('%04X', +port);

	for (let l in split(join('\n', tables), '\n')) {
		const m = match(l, /^ *[0-9]+: ([0-9A-F]+):([0-9A-F]{4}) [0-9A-F]+:0000 (0A|07) /);

		if (m && m[2] == want && m[1] != '0100007F') return true;
	}

	return false;
}

/* the server's status file (version 3) -> { person: { from, ip, rx, tx, since } } */
export function people_online(text) {
	const out = {};

	for (let l in split(text ?? '', '\n')) {
		const f = split(l, '\t');

		if (f[0] != 'CLIENT_LIST' || !is_person(f[1])) continue;
		out[f[1]] = { from: replace(replace(f[2], /^(udp|tcp)[46]?(-server)?:/, ''), /:[0-9]+$/, ''), ip: f[3], rx: +f[5] || 0, tx: +f[6] || 0, since: +f[8] || 0 };
	}

	return out;
}

/* ------------------------------------------------------ on/off times */

/* the schedule of interface s as cortex.zentrawan wifi_off() reads it */
export const times = (s) => ({ enabled: s.cortex_times == '1' ? '1' : '0', off: s.cortex_time_off, on: s.cortex_time_on, days: s.cortex_time_days });
