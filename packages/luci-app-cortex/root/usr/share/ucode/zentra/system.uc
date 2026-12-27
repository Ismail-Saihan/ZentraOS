// zentra.system: the checks and parsers behind the System pages (rpcd
// plugin zentra-system.uc, helpers zentra-system and zentra-job). Everything
// a page sends is checked here. Needs no router, so tests/zentra-system
// runs it on the build host.
// Licensed to the public under the Apache License 2.0.
'use strict';

/* does all of s match? In this router's ucode ^ and $ also match at every
 * line, so a line break is refused first */
function whole(s, re) {
	return type(s) == 'string' && index(s, '\n') < 0 && match(s, re) != null;
}

/* one line of text, without control characters (a tab is fine) */
function one_line(s) {
	for (let i = 0; i < length(s); i++) {
		const c = ord(s, i);

		if ((c < 32 && c != 9) || c == 127)
			return false;
	}

	return true;
}

/* ---- files and jobs ---- */

/* where cgi-upload puts a file (the page's permission names these two), and
 * where the check moves it, out of the page's reach, before looking at it */
export const UPLOAD = { image: '/tmp/firmware.bin', backup: '/tmp/backup.tar.gz' };
export const HELD = { image: '/tmp/zentra-firmware.bin', backup: '/tmp/zentra-backup.tar.gz' };
export const JOBS = '/var/run/zentra-job';

/* job ids: the kind and 8 hex digits, made by the plugin */
export function job_ok(id) {
	return whole(id, /^(diag|sys)-[0-9a-f]{8}$/);
};

/* bytes of flash this router has for the system, null if it cannot tell */
export function flash_size(readfile) {
	const n = +readfile('/sys/class/ubi/ubi0/total_eraseblocks') * +readfile('/sys/class/ubi/ubi0/eraseblock_size');

	return n > 0 ? n : null;
};

/* ---- services ---- */

/*
 * The services page: only these can be named. keep: the router or this page
 * does not work without it, so it can be restarted but not stopped or taken
 * out of the start-up. once: does its work and ends, so "running" means
 * nothing for it. own: the switch in its settings, [ config, section, option ]
 * or [ config, null, option ] for any section; without it starting it does
 * nothing. Order: as shown.
 */
export const SERVICES = [
	{ name: 'network', keep: true, once: true },
	{ name: 'wpad', keep: true },
	{ name: 'dnsmasq', keep: true },
	{ name: 'firewall', keep: true, once: true },
	{ name: 'uhttpd', keep: true },
	{ name: 'rpcd', keep: true },
	{ name: 'odhcpd' },
	{ name: 'dropbear' },
	{ name: 'sysntpd' },
	{ name: 'cron' },
	{ name: 'log' },
	{ name: 'adblock-fast', once: true, own: [ 'adblock-fast', 'config', 'enabled' ] },
	{ name: 'https-dns-proxy' },
	{ name: 'banip', once: true, own: [ 'banip', 'global', 'ban_enabled' ] },
	{ name: 'miniupnpd', own: [ 'upnpd', 'config', 'enabled' ] },
	{ name: 'ddns', own: [ 'ddns', null, 'enabled' ] },
	{ name: 'sqm', once: true },
	{ name: 'cortex-multiwan' },
	{ name: 'cortex-limit', once: true },
	{ name: 'cortex-clientid' },
	{ name: 'cortex-live' },
	{ name: 'cortex-latency' },
	{ name: 'cortex-chanai' },
	{ name: 'nlbwmon' },
	{ name: 'collectd' },
	{ name: 'cortex-led' }
];

/* is the service switched on in its own settings? uci: a cursor */
export function service_used(s, uci) {
	if (!s.own)
		return true;

	const conf = s.own[0], sid = s.own[1], opt = s.own[2];
	let on = false;

	if (sid)
		on = uci.get(conf, sid, opt) == '1';
	else
		uci.foreach(conf, null, (x) => { if (x[opt] == '1') on = true; });

	return on;
};

/* null when the action is allowed, else why not */
export function service_problem(name, action) {
	const s = filter(SERVICES, (x) => x.name == name)[0];

	if (!s)
		return 'unknown';
	if (!(action in [ 'start', 'stop', 'restart', 'enable', 'disable' ]))
		return 'action';
	if (s.keep && action in [ 'stop', 'disable' ])
		return 'essential';

	return null;
};

/* ---- diagnostics ---- */

const IP4 = /^(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])){3}$/;

export function is_ip(a) {
	return whole(a, IP4) || (whole(a, /^[0-9A-Fa-f:.]{2,45}$/) && index(a, ':') >= 0 && iptoarr(a) != null);
};

/* the name of a network, e.g. "wan" */
export function is_net(n) {
	return whole(n, /^[A-Za-z0-9_]{1,15}$/);
};

/* an address or a name; it never starts with "-", so it is never an option */
export function is_host(h) {
	if (is_ip(h))
		return true;
	if (type(h) != 'string' || length(h) > 253)
		return false;

	for (let l in split(rtrim(h, '.'), '.'))
		if (length(l) > 63 || !whole(l, /^[A-Za-z0-9_]([A-Za-z0-9_-]*[A-Za-z0-9_])?$/))
			return false;

	return true;
};

export const DNS_TYPES = [ 'A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT', 'PTR', 'SOA' ];
export const PING_MAX = 100;
/* seconds after which a test is ended whatever it does */
export const DIAG_LIMIT = 120;

/*
 * The command of one test as an argument list, or { error }.
 * o: { tool, host, family: 4 | 6 | 0, count, type, server }; dev: the
 * network device of the chosen Internet connection, from the router.
 */
export function diag_argv(o, dev) {
	const fam = o.family == 4 ? [ '-4' ] : o.family == 6 ? [ '-6' ] : [];

	if (!is_host(o.host))
		return { error: 'host' };
	if (dev && !whole(dev, /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,14}$/))
		return { error: 'wan' };

	switch (o.tool) {
	case 'ping':
		const n = int(o.count ?? 5);

		if (!(n >= 1 && n <= PING_MAX))
			return { error: 'count' };

		return { argv: [ '/bin/ping', ...fam, '-c', `${n}`, '-W', '2', ...(dev ? [ '-I', dev ] : []), o.host ] };

	case 'traceroute':
		return { argv: [ '/bin/traceroute', ...fam, '-n', '-q', '1', '-w', '2', '-m', '30', ...(dev ? [ '-i', dev ] : []), o.host ] };

	case 'dns':
		if (!((o.type ?? 'A') in DNS_TYPES))
			return { error: 'type' };
		if (o.server && !is_ip(o.server))
			return { error: 'server' };

		return { argv: [ '/usr/bin/nslookup', `-type=${lc(o.type ?? 'A')}`, o.host, ...(o.server ? [ o.server ] : []) ] };
	}

	return { error: 'tool' };
};

/* connections (luci.sys conntrack_list) -> the busiest first, at most max,
 * and the totals per local or remote source */
export function connections(list, max) {
	const by = {};

	for (let c in list) {
		const t = by[c.src ?? '?'] ??= { src: c.src ?? '?', count: 0, bytes: 0 };

		t.count++;
		t.bytes += c.bytes ?? 0;
	}

	return {
		total: length(list),
		talkers: slice(sort(values(by), (a, b) => (b.bytes - a.bytes) || (b.count - a.count)), 0, 50),
		list: map(slice(sort(list, (a, b) => (b.bytes ?? 0) - (a.bytes ?? 0)), 0, max),
			(c) => [ c.layer4, c.src, c.sport, c.dst, c.dport, c.bytes, c.timeout ])
	};
};

/* ---- SSH keys ---- */

const KEY_TYPES = [ 'ssh-ed25519', 'ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521',
	'sk-ssh-ed25519@openssh.com', 'sk-ecdsa-sha2-nistp256@openssh.com' ];

const u32 = (s, at) => ord(s, at) * 16777216 + ord(s, at + 1) * 65536 + ord(s, at + 2) * 256 + ord(s, at + 3);

/* one line of authorized_keys -> { type, bits, name, options, data } or null.
 * The type is also inside the key data: both must agree. */
export function parse_key(line) {
	const word = split(trim(line ?? ''), /[ \t]+/);
	let i = 0;

	/* options may stand in front of the type */
	while (i < length(word) && !(word[i] in KEY_TYPES))
		i++;

	if (i >= length(word) || !match(word[i + 1] ?? '', /^[A-Za-z0-9+\/]+=*$/))
		return null;

	const kind = word[i];
	const data = b64dec(word[i + 1]);

	/* the type, then one more field at least, and nothing cut off */
	const fields = [];
	let at = 0;

	while (data != null && at + 4 <= length(data)) {
		const n = u32(data, at);

		if (at + 4 + n > length(data))
			return null;

		push(fields, substr(data, at + 4, n));
		at += 4 + n;
	}

	if (data == null || at != length(data) || length(fields) < 2 || fields[0] != kind)
		return null;

	let bits = null;

	if (kind == 'ssh-rsa') {
		if (length(fields) != 3)
			return null;

		const zero = ord(fields[2], 0) == 0 ? 1 : 0;

		bits = (length(fields[2]) - zero) * 8;
	}
	else if (kind == 'ssh-ed25519' && length(fields[1]) != 32) {
		return null;
	}

	return { type: kind, bits, name: join(' ', slice(word, i + 2)), options: i > 0, data: word[i + 1] };
};

/* null when line may be added to text (authorized_keys), else why not */
export function key_problem(line, text) {
	if (type(line) != 'string' || length(line) > 8192 || !one_line(line))
		return 'invalid';
	if (index(line, 'PRIVATE KEY') >= 0)
		return 'private';

	const k = parse_key(line);

	if (!k || k.options)
		return 'invalid';
	/* the SSH server refuses shorter ones */
	if (k.bits != null && k.bits < 2048)
		return 'short';

	for (let l in split(text ?? '', '\n'))
		if (parse_key(l)?.data == k.data)
			return 'exists';

	return null;
};

/* text without the lines that hold this key; other lines stay as they are */
export function key_drop(text, data) {
	return join('\n', filter(split(text ?? '', '\n'), (l) => parse_key(l)?.data != data));
};

/* ---- scheduled tasks ---- */

/* what the page writes: "FIELDS COMMAND # zentra: NAME", with OFF in front
 * while the task is switched off */
const OFF = '#zentra-off ';
const NAME = ' # zentra: ';
const TASK = '/usr/libexec/zentra-task';

/* the ready-made tasks: id -> command */
export const TASKS = {
	restart: `${TASK} restart`,
	reconnect: `${TASK} reconnect`,
	wifi_off: `${TASK} wifi-off`,
	wifi_on: `${TASK} wifi-on`
};

const MONTHS = [ 'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec' ];
const DAYS = [ 'sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat' ];
const FIELDS = [ [ 0, 59 ], [ 0, 23 ], [ 1, 31 ], [ 1, 12, MONTHS ], [ 0, 7, DAYS ] ];

function field_ok(s, spec) {
	const num = (v) => {
		const n = spec[2] ? index(spec[2], lc(v)) : -1;

		if (n >= 0)
			return n + (spec[0] ? 1 : 0);

		return match(v, /^[0-9]{1,2}$/) ? +v : -1;
	};
	const ok = (n) => n >= spec[0] && n <= spec[1];

	for (let part in split(s, ',')) {
		const m = match(part, /^(\*|[0-9A-Za-z]+)(-([0-9A-Za-z]+))?(\/([0-9]{1,2}))?$/);

		if (!m || (m[5] != null && +m[5] < 1))
			return false;
		if (m[1] == '*') {
			if (m[3] != null)
				return false;
			continue;
		}
		if (!ok(num(m[1])) || (m[3] != null && (!ok(num(m[3])) || num(m[3]) < num(m[1]))))
			return false;
	}

	return true;
}

/* "MIN HOUR DAY MONTH WEEKDAY", each a value the scheduler understands */
export function when_ok(when) {
	const f = type(when) == 'string' && index(when, '\n') < 0 ? split(when, ' ') : [];

	return length(f) == 5 && length(filter(f, (x, i) => !field_ok(x, FIELDS[i]))) == 0;
};

/* lines the router's own services keep: shown, never edited here */
const OWNED = /(^|[ \/])(cortex-|zentra-|adblock|banip|https-dns-proxy|ddns|sqm|acme)/;

/*
 * One line -> { line, kind, on, when, command, task, name }.
 * kind: task (a job of the owner), managed (a service's job), other (a
 * comment, a variable, or something this page does not understand).
 */
export function parse_task(line) {
	const on = index(line, OFF) != 0;
	const m = match(on ? line : substr(line, length(OFF)), /^[ \t]*([^ \t#]+)[ \t]+([^ \t]+)[ \t]+([^ \t]+)[ \t]+([^ \t]+)[ \t]+([^ \t]+)[ \t]+(.+)$/);
	const when = m ? join(' ', slice(m, 1, 6)) : null;

	if (!when || !when_ok(when))
		return { line, kind: 'other' };

	const at = rindex(m[6], NAME);
	const command = trim(at >= 0 ? substr(m[6], 0, at) : m[6]);
	const task = filter(keys(TASKS), (k) => TASKS[k] == command)[0];

	return {
		line, on, when, command, task,
		kind: !task && match(command, OWNED) ? 'managed' : 'task',
		name: at >= 0 ? substr(m[6], at + length(NAME)) : null
	};
};

/* the page's task -> its line, or { error }. t: { on, when, task | command, name } */
export function task_line(t) {
	const command = t.task ? TASKS[t.task] : trim(t.command ?? '');
	const name = trim(t.name ?? '');

	if (!when_ok(t.when))
		return { error: 'when' };
	if (!length(command) || length(command) > 500 || !one_line(command) || index(command, NAME) >= 0)
		return { error: 'command' };
	if (length(name) > 60 || !one_line(name) || index(name, NAME) >= 0)
		return { error: 'name' };
	/* it would be shown as a service's and could not be edited any more */
	if (!t.task && match(command, OWNED))
		return { error: 'managed' };

	return { line: `${t.on === false ? OFF : ''}${t.when} ${command}${length(name) ? NAME + name : ''}` };
};

/* The crontab after the task list was applied. done: the lines the list put
 * there last time; want: its lines now. A task somebody typed into the crontab
 * is in neither: it stays, and adopt names it, for the list.
 * -> { text, adopt: [ parse_task() ] } */
export function tasks_merge(text, done, want) {
	const out = [], adopt = [], left = [ ...want ];

	for (let l in split(rtrim(text ?? '', '\n'), '\n')) {
		const t = parse_task(l), at = index(left, l);

		if (t.kind == 'task') {
			if (at >= 0) splice(left, at, 1);
			else if (index(done, l) >= 0 || index(want, l) >= 0) continue;
			/* one the list could not write again is left alone */
			else if (task_line(t).line) push(adopt, t);
		}
		push(out, l);
	}
	if (length(out) == 1 && out[0] == '') pop(out);
	push(out, ...left);

	return { text: length(out) ? join('\n', out) + '\n' : '', adopt };
};

/* ---- backup files ---- */

/* the names in an archive (tar -t) -> { files } or { error } */
export function archive_files(text) {
	const files = filter(split(text ?? '', '\n'), (l) => l != '' && substr(l, -1) != '/');

	for (let f in files)
		if (substr(f, 0, 1) == '/' || '..' in split(f, '/'))
			return { error: 'unsafe' };

	if (!length(filter(files, (f) => match(f, /^(\.\/)?etc\/config\/[^\/]+$/))))
		return { error: 'nobackup' };

	return { files };
};
