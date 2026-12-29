// cortex.common: helpers shared by the cortex-* packages, one copy each.
//
//   router_seed, spread   per-router schedule offsets (cortex-speedtest)
//   parse_time            HH:MM (one-digit hours allowed) -> [ h, m ]
//   CRONTAB_LOCK,         the one lock directory every writer of root's
//   crontab_merge,        crontab takes, and the locked rewrite
//   crontab_update
//   with_session          an rpcd method that saves in the caller's session
//   PUBLIC_RESOLVERS      well-known public DNS resolvers (IPv4)
//   PROBE_TARGETS         the default reachability probe targets
//
// Needs only the fs module, so it is unit-tested on the build host.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';

/*
 * For an rpcd method whose settings wait under Unsaved Changes. fn(c) gets
 * the configs confs as the caller's session has them saved, behind the calls
 * of a uci cursor, and returns the answer. What it changed is then saved in
 * that session by rpcd itself, the only one who knows where (and who checks
 * the caller's rights); nothing is changed when the answer has ok: false.
 * bus: a ubus connection that stays open. Return the result from the method.
 */
export function with_session(bus, req, confs, fn) {
	const sid = req.args?.ubus_rpc_session, db = {}, calls = [];
	const uci = (method, args, cb) => bus.defer('uci', method, sid ? { ...args, ubus_rpc_session: sid } : args, cb);

	const c = {
		load: () => true,
		get_all: (conf, s) => s == null ? db[conf] : db[conf]?.[s],
		get: (conf, s, o) => db[conf]?.[s]?.[o ?? '.type'],
		foreach: function(conf, t, cb) {
			for (let s in sort(filter(values(db[conf]), (x) => x['.type'] == t), (a, b) => a['.index'] - b['.index'])) cb(s);
		},
		/* set(conf, name, type) makes a section */
		set: function(conf, s, o, v) {
			if (v == null) {
				db[conf][s] = { '.type': o, '.name': s, '.index': 1000 + length(calls) };
				push(calls, [ 'add', { config: conf, type: o, name: s } ]);
			}
			else if (sprintf('%J', db[conf][s][o]) != sprintf('%J', v)) {
				db[conf][s][o] = v;
				push(calls, [ 'set', { config: conf, section: s, values: { [o]: v } } ]);
			}
		},
		delete: function(conf, s, o) {
			if (o == null) delete db[conf][s]; else delete db[conf][s][o];
			push(calls, [ 'delete', { config: conf, section: s, ...(o == null ? {} : { option: o }) } ]);
		}
	};

	let answer, i = 0, k = 0;

	function save(rc) {
		if (rc) return req.reply({ ok: false, error: 'The router could not save the settings.' });
		if (i >= length(calls)) return req.reply(answer);

		const x = calls[i++];

		return uci(x[0], x[1], (rc) => save(rc));
	}

	function read() {
		if (k < length(confs))
			return uci('get', { config: confs[k] }, (rc, r) => { db[confs[k++]] = (rc ? null : r?.values) ?? {}; return read(); });

		answer = fn(c);

		return answer.ok === false ? req.reply(answer) : save(0);
	}

	return read();
}

/* the per-router seed: the first MAC that is set and not all zeros, or null */
export function router_seed(netdir) {
	for (let d in [ 'eth0', 'br-lan', 'lan1' ]) {
		const m = trim(fs.readfile(`${netdir ?? '/sys/class/net'}/${d}/address`) ?? '');

		if (m != '' && m != '00:00:00:00:00:00') return m;
	}

	return null;
}

/* stable 0..n-1 from a per-router seed (MAC), so routers spread out */
export function spread(seed, n) {
	let h = 5381;

	for (let i = 0; i < length(seed ?? ''); i++)
		h = ((h * 33) ^ ord(seed, i)) & 0x7fffffff;

	return h % n;
}

/* 'H:MM' or 'HH:MM', 00:00-23:59 -> [ h, m ], else null */
export function parse_time(t) {
	const m = match(t ?? '', /^([01]?[0-9]|2[0-3]):([0-5][0-9])$/);

	return m ? [ +m[1], +m[2] ] : null;
}

/* every writer of root's crontab takes this lock directory */
export const CRONTAB_LOCK = '/var/lock/cortex-crontab.lock';
export const CRONTAB = '/etc/crontabs/root';

/* crontab text with the line tagged `tag` replaced (or removed when line is null) */
export function crontab_merge(text, line, tag) {
	const keep = filter(split(text ?? '', '\n'), (l) => l != '' && index(l, tag) < 0);

	if (line) push(keep, line);

	return length(keep) ? join('\n', keep) + '\n' : '';
}

/*
 * Put our line (tagged `tag`) into root's crontab, or take it out when
 * line is null. Every writer takes the same lock directory, reads the
 * file again inside it and hands the result to `crontab -` on stdin (no
 * staging file). A holder that died leaves a lock older than 30 s, which
 * is removed and taken over; after 5 s without the lock (50 tries 100 ms
 * apart, also when a stale lock cannot be removed) the write goes ahead
 * anyway. SIGPIPE is ignored while writing, so a crontab that exits
 * without reading makes the write fail (ok false) instead of killing this
 * process with the lock still held. path, install and lockdir are for
 * tests. Returns { changed, ok }.
 */
export function crontab_update(line, tag, path, install, lockdir) {
	path ??= CRONTAB;
	install ??= 'crontab -';
	lockdir ??= CRONTAB_LOCK;

	let locked = false;

	for (let i = 0; i < 50 && !(locked = fs.mkdir(lockdir, 0700)); i++) {
		/* a stale lock that was removed is retried at once */
		if (time() - (fs.stat(lockdir)?.mtime ?? time()) > 30 && fs.rmdir(lockdir))
			continue;

		sleep(100);
	}

	const old = fs.readfile(path) ?? '';
	const text = crontab_merge(old, line, tag);
	let ok = true;

	if (text != old) {
		fs.mkdir(replace(path, /\/[^\/]*$/, ''));

		const p = fs.popen(install, 'w');

		/* after popen, so the crontab command keeps the default action */
		const pipe = signal('PIPE');

		signal('PIPE', 'ignore');
		ok = p != null && p.write(text) != null;
		ok = (p?.close() == 0) && ok;
		signal('PIPE', pipe ?? 'default');
	}

	if (locked) fs.rmdir(lockdir);

	return { changed: text != old, ok: ok };
}

/*
 * Well-known public DNS resolvers (Google, Cloudflare, Quad9, OpenDNS).
 * The reachability probes default to PROBE_TARGETS, which must stay a
 * subset of this list.
 */
export const PUBLIC_RESOLVERS = [ '8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1', '9.9.9.9', '149.112.112.112',
	'208.67.222.222', '208.67.220.220' ];
export const PROBE_TARGETS = [ '1.1.1.1', '8.8.8.8' ];

/* drops the connections of these IPv4 addresses (the kernel's conntrack flush,
 * OpenWrt patch 600-netfilter_conntrack_flush): they are re-made through
 * whatever carries traffic now. One write without a newline: the kernel treats
 * each write() on its own, and one with no address in it (a lone newline, which
 * busybox printf sends separately) flushes EVERY connection. */
export function flush_conntrack(addrs) {
	for (let a in addrs) {
		if (type(a) != 'string' || !match(a, /^([0-9]{1,3}\.){3}[0-9]{1,3}$/))
			continue;

		const f = fs.open('/proc/net/nf_conntrack', 'w');

		if (!f)
			return;
		f.write(a);
		f.close();
	}
}
