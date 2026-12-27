// ZentraOS: what every LuCI page passes through (uhttpd.uc): the response
// headers, and a brake on password guessing.
//
// The dispatcher asks the request for the password only when nobody is signed
// in, right before it tries it. That is where the brake sits. The first
// FREE wrong passwords of an address cost nothing; after that it has to wait
// between two tries, 2 s at first, WAIT_MAX at most. A try during the wait is
// refused without looking at the password and does not make the wait longer, so
// the owner is never kept out for more than a minute. Nothing sleeps here:
// that would keep one of uhttpd's few script slots busy.
//
// A try is counted before the password is checked and taken back when it was
// right, so tries at the same moment do not slip through. If the record
// cannot be read or written, signing in works as without it.
'use strict';

import { open } from 'fs';

export const FREE = 5, WAIT_MAX = 60, FORGET = 900, ENTRIES = 128;

/* only root can write there, and it is gone after a restart */
const FILE = '/var/run/zentra-login.json';

/* 'unsafe-inline' and 'unsafe-eval': LuCI's pages and its module loader need
 * them. Pictures and connections go to other hosts: the icons from ui.com, and
 * this router's new address after a change (cortex/apply.js, cortex/system.js). */
export const HEADERS = {
	'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http: https:; connect-src 'self' http: https:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
	'Referrer-Policy': 'same-origin',
	/* the pages hold the session's id */
	'Cache-Control': 'no-store'
};

/* who tries: an IPv4 address, or an IPv6 network (a device picks its own
 * addresses inside the /64) */
export function source(addr) {
	const a = lc(addr ?? '');
	const v4 = match(a, /^(::ffff:)?([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)$/);

	if (v4)
		return v4[2];

	const b = iptoarr(replace(a, /%.*$/, ''));

	return length(b) == 16 ? arrtoip([ ...slice(b, 0, 8), 0, 0, 0, 0, 0, 0, 0, 0 ]) : '?';
};

export function wait_after(count) {
	return count < FREE ? 0 : min(WAIT_MAX, 2 ** min(count - FREE + 1, 10));
};

/* run fn(entries) on the record { source: [ wrong tries, last ] } and keep what it leaves */
function update(file, now, fn) {
	const f = open(file, 'a+', 0600);

	if (!f)
		return null;

	f.lock('x');
	f.seek(0);

	let all = null;

	try { all = json(f.read('all')); } catch (e) { }
	if (type(all) != 'object')
		all = {};

	for (let k in keys(all)) {
		const v = all[k];

		if (type(v) != 'array' || type(v[0]) != 'int' || type(v[1]) != 'int' || v[1] > now || now - v[1] > FORGET)
			delete all[k];
	}

	const res = fn(all);

	while (length(all) > ENTRIES)
		delete all[sort(keys(all), (a, b) => all[a][1] - all[b][1])[0]];

	f.truncate(0);
	f.seek(0);
	f.write(sprintf('%J', all));
	f.close();

	return res;
}

/* seconds to wait, or 0: go on, and the try is counted */
export function enter(file, src, now) {
	return update(file, now, (all) => {
		const e = all[src] ?? [ 0, now ];
		const left = e[1] + wait_after(e[0]) - now;

		if (left > 0)
			return left;

		all[src] = [ e[0] + 1, now ];

		return 0;
	}) ?? 0;
};

export function forgive(file, src, now) {
	update(file, now, (all) => { delete all[src]; });
};

/* Is this Host header an address or a name only the local network has? A web
 * page elsewhere can point a name of its own at the router (DNS rebinding). */
export function local_host(host, domain) {
	const h = replace(lc(host ?? ''), /:[0-9]+$/, '');

	return match(h, /^(\[[0-9a-f:.]+\]|[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+|[a-z0-9_-]+)$/) != null ||
		match(h, /\.(lan|local|internal|home\.arpa)$/) != null ||
		(length(domain) > 0 && substr(h, -length(domain) - 1) == `.${lc(domain)}`);
};

/*
 * Watch over request req. o: { open(): is there no password?, domain(), and for
 * the tests file, now }. -> a function to call after the page was made.
 * The sign-in page reads req.login_wait and req.login_host.
 */
export function guard(req, o) {
	const file = o.file ?? FILE;
	const now = () => o.now ?? clock(true)[0];
	const src = source(req.getenv('REMOTE_ADDR'));
	const formvalue = req.formvalue, getenv = req.getenv;
	let verdict = null;

	for (let k, v in HEADERS)
		req.header(k, v);

	/* the password, or null when it may not be tried now */
	const pass = (v) => {
		if (v == null)
			return v;

		if (verdict == null) {
			verdict = true;

			try {
				if (o.open() && !local_host(call(getenv, req, null, 'HTTP_HOST'), o.domain())) {
					req.login_host = true;
					verdict = false;
				}
				else {
					const left = enter(file, src, now());

					if (left > 0) {
						req.login_wait = left;
						verdict = false;
					}
				}
			}
			catch (e) {
				warn(`logingate: ${e}\n`);
			}
		}

		return verdict ? v : null;
	};

	req.formvalue = function(name, noparse) {
		const v = call(formvalue, req, null, name, noparse);

		return name == 'luci_password' ? pass(v) : v;
	};
	req.getenv = function(name) {
		const v = call(getenv, req, null, name);

		return name == 'HTTP_AUTH_PASS' ? pass(v) : v;
	};

	return () => {
		/* signed in: the dispatcher sets the cookie and sends the browser on */
		if (verdict && req.status_code == 302 && req.headers?.['set-cookie'])
			try { forgive(file, src, now()); } catch (e) { warn(`logingate: ${e}\n`); }
	};
};
