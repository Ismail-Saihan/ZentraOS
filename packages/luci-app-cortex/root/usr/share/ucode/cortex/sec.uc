// cortex.sec: the pure parts of the zentra.sec rpcd plugin (list files,
// listening ports, the update schedule), tested on the build host by
// tests/zentra-sec. Licensed to the public under the Apache License 2.0.
'use strict';

/* what an own allow or block list may hold */
export const LIST_MAX = 128 * 1024;

/* the line in root's crontab that refreshes the block lists */
export const CRON_TAG = '# cortex-lists';
export const CRON_CMD = '/etc/init.d/cortex-filter update >/dev/null 2>&1';
export const CRON_MODES = [ 'off', 'daily', 'weekly' ];

/* the services this router offers, by port: names for a port-forward clash */
const SERVICES = { tcp: { '22': 'SSH', '53': 'DNS', '80': 'Web interface', '443': 'Web interface' },
	udp: { '53': 'DNS', '67': 'DHCP', '68': 'DHCP client', '123': 'Time server', '546': 'DHCPv6 client', '547': 'DHCPv6', '1900': 'UPnP', '5351': 'UPnP', '5353': 'mDNS' } };

function prefix_ok(p, max) {
	return p == null || (match(p, /^[0-9]{1,3}$/) && +p <= max);
}

export function is_ip(v) {
	const p = split(v ?? '', '/');

	if (length(p) > 2) return false;

	const a = iptoarr(p[0]);

	return a != null && prefix_ok(p[1], length(a) == 4 ? 32 : 128);
}

function is_mac(v) {
	const p = split(v ?? '', '/');

	return length(p) <= 2 && !!match(p[0], /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/) && prefix_ok(p[1], 48);
}

function is_domain(v) {
	return length(v) <= 253 && !!match(v, /^([A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]{0,61}[A-Za-z0-9]$/);
}

/*
 * An own list: one address, subnet, MAC (with an address if wanted) or
 * domain per line, "#" starts a comment. -> { text } tidied, or
 * { error, line } for the first line that is none of them.
 */
export function check_list(text) {
	if (type(text) != 'string') return { error: 'type' };
	if (length(text) > LIST_MAX) return { error: 'size' };

	const out = [];
	let n = 0;

	for (let l in split(replace(text, /\r/g, ''), '\n')) {
		n++;

		if (match(l, /[^\t -~]/)) return { error: 'line', line: n };

		l = trim(l);

		if (l == '') continue;

		const c = index(l, '#');
		const w = filter(split(trim(c < 0 ? l : substr(l, 0, c)), /[ \t]+/), (x) => x != '');

		if (length(w) > 2 || (length(w) == 1 && !is_ip(w[0]) && !is_mac(w[0]) && !is_domain(w[0])) || (length(w) == 2 && !(is_mac(w[0]) && is_ip(w[1]))))
			return { error: 'line', line: n };

		push(out, l);
	}

	return { text: length(out) ? join('\n', out) + '\n' : '' };
}

/* /proc/net/{tcp,udp}[6] -> [ { proto, port, name } ] of the sockets other
   machines can reach. TCP: state 0A (listening); UDP: 07 (unconnected) */
export function listeners(proto, text) {
	const seen = {}, out = [];

	for (let l in split(text ?? '', '\n')) {
		const m = match(l, /^ *[0-9]+: ([0-9A-F]+):([0-9A-F]{4}) [0-9A-F]+:[0-9A-F]{4} ([0-9A-F]{2}) /);

		if (!m || m[3] != (proto == 'tcp' ? '0A' : '07')) continue;

		/* loopback: 127.x (little endian) and ::1 */
		if ((length(m[1]) == 8 && substr(m[1], 6) == '7F') || m[1] == '00000000000000000000000001000000') continue;

		const port = hex(m[2]);

		if (port && !seen[port]) {
			seen[port] = true;
			push(out, { proto, port, name: SERVICES[proto][`${port}`] ?? '' });
		}
	}

	return out;
}

/* banIP's country table: "cc<tab>region<tab>name" lines -> [ [ cc, name ] ] */
export function countries(text) {
	const out = [];

	for (let l in split(text ?? '', '\n')) {
		const f = split(l, '\t');

		if (length(f) >= 3 && match(f[0], /^[a-z]{2}$/)) push(out, [ f[0], trim(f[2]) ]);
	}

	return out;
}

/* banIP's feed table -> [ { id, descr, dir, key } ]; country and asn are not lists to pick */
export function feeds(obj) {
	const out = [];

	for (let id, f in obj ?? {}) {
		if (id == 'country' || id == 'asn' || !match(id, /^[A-Za-z0-9_]+$/)) continue;

		push(out, { id, descr: f?.descr ?? id, dir: f?.chain ?? 'in', key: index(sprintf('%J', f), 'authkey') >= 0 });
	}

	return out;
}

function num(v, lo, hi) {
	return type(v) == 'int' && v >= lo && v <= hi;
}

/* { mode, hour, minute, weekday (0 = Sunday) } -> crontab line; null: off; false: not valid */
export function cron_line(s) {
	if (!(s?.mode in CRON_MODES)) return false;
	if (s.mode == 'off') return null;
	if (!num(s.hour, 0, 23) || !num(s.minute, 0, 59) || (s.mode == 'weekly' && !num(s.weekday, 0, 6))) return false;

	return sprintf('%d %d * * %s %s %s', s.minute, s.hour, s.mode == 'weekly' ? `${s.weekday}` : '*', CRON_CMD, CRON_TAG);
}

/* uci cortex.lists (strings) -> { mode, hour, minute, weekday } for cron_line() */
export function schedule_of(s) {
	const n = (v) => match(v ?? '', /^[0-9]{1,2}$/) ? +v : null;

	return { mode: s?.mode, hour: n(s?.hour), minute: n(s?.minute), weekday: n(s?.weekday) };
}

/* the schedule in a crontab text */
export function cron_parse(text) {
	for (let l in split(text ?? '', '\n')) {
		const m = index(l, CRON_TAG) >= 0 ? match(l, /^([0-9]{1,2}) ([0-9]{1,2}) \* \* ([0-6*]) /) : null;

		if (m) return { mode: m[3] == '*' ? 'daily' : 'weekly', minute: +m[1], hour: +m[2], weekday: m[3] == '*' ? 0 : +m[3] };
	}

	return { mode: 'off', minute: 30, hour: 4, weekday: 0 };
}
