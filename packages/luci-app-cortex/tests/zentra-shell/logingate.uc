// the brake on password guessing and the page headers (luci.logingate, image/files)
'use strict';

import { readfile, writefile, stat } from 'fs';
import { source, wait_after, enter, forgive, local_host, guard, HEADERS, ENTRIES } from 'luci.logingate';

let failed = 0;

function eq(got, want, what) {
	const g = sprintf('%J', got), w = sprintf('%J', want);

	if (g == w) return;
	failed++;
	warn(`FAIL ${what}\n   got:  ${g}\n   want: ${w}\n`);
}

const F = `${WORK}/login.json`, A = '192.0.2.7';

eq(map([ '192.0.2.7', '::ffff:192.0.2.7', '2001:db8:1:2:aaaa::1', '2001:db8:1:2:bbbb::9', 'fe80::1%br-lan', '', null, 'x' ], source),
	[ '192.0.2.7', '192.0.2.7', '2001:db8:1:2::', '2001:db8:1:2::', 'fe80::', '?', '?', '?' ], 'who tries');
eq(map([ 0, 4, 5, 6, 7, 9, 10, 1000000 ], wait_after), [ 0, 0, 2, 4, 8, 32, 60, 60 ], 'waits');

eq(map([ 1, 2, 3, 4, 5, 6 ], () => enter(F, A, 100)), [ 0, 0, 0, 0, 0, 2 ], 'five tries at once, then a wait');
eq(stat(F).mode & 0777, 0600, 'only root reads it');
eq(enter(F, '192.0.2.8', 100), 0, 'another address is free');
eq([ enter(F, A, 101), enter(F, A, 102), enter(F, A, 103), enter(F, A, 105), enter(F, A, 106) ], [ 1, 0, 3, 1, 0 ], 'waiting tries do not add to it');
for (let t = 200; t < 1000; t++) enter(F, A, t);
eq(enter(F, A, 1000) <= 60, true, 'never longer than a minute');
forgive(F, A, 1000);
eq(enter(F, A, 1000), 0, 'the right password ends it');
for (let i = 0; i < 5; i++) enter(F, A, 1001);
eq([ enter(F, A, 1001) > 0, enter(F, A, 1001 + 901) ], [ true, 0 ], 'forgotten after a while');
for (let i = 0; i < 300; i++) enter(F, `198.51.100.${i}`, 3000 + i);
eq(length(json(readfile(F))), ENTRIES, 'bounded');
for (let junk in [ '', '{', '[1]', '{"192.0.2.7":"x"}', '{"192.0.2.7":[9,99999]}' ]) {
	writefile(F, junk);
	eq(enter(F, A, 5000), 0, `a damaged record keeps nobody out: ${junk}`);
}
eq(enter(`${WORK}/none/x.json`, A, 1), 0, 'no record possible: signing in works');

eq(map([ '192.168.1.1', '192.168.1.1:8080', '[fe80::1]:443', 'zentraos', 'router.lan', 'router.home', 'evil.example', 'lan.evil.example', '192.168.1.1.evil.example', 'evilhome', '', null ],
	(h) => local_host(h, 'home')), [ true, true, true, true, true, true, false, false, false, true, false, false ], 'local names');

/* a request as luci.http makes it, and what the dispatcher does with it */
function page(o) {
	const req = proto({ env: o.env ?? {}, params: o.params ?? {} }, {
		header: function(k, v) { this.headers ??= {}; this.headers[lc(k)] = v; },
		getenv: function(n) { return this.env[n]; },
		formvalue: function(n) { return this.params[n]; }
	});

	req.env.REMOTE_ADDR = A;
	req.env.HTTP_HOST ??= '192.0.2.1';

	const done = guard(req, { file: F, now: o.now, open: () => !!o.open, domain: () => 'lan' });
	let user = req.getenv('HTTP_AUTH_USER'), pass = req.getenv('HTTP_AUTH_PASS');

	if (user == null && pass == null) {
		user = req.formvalue('luci_username');
		pass = req.formvalue('luci_password');
	}

	const tried = user != null && pass != null;

	if (tried && (pass == 'right' || o.open)) {
		req.header('Set-Cookie', 'x');
		req.status_code = 302;
	}
	else
		req.status_code = 403;
	done();

	return { tried, code: req.status_code, wait: req.login_wait, host: req.login_host, req };
}

const form = (p) => ({ luci_username: 'root', luci_password: p });
let r;

writefile(F, '');
r = page({ now: 100 });
eq([ r.tried, readfile(F) ], [ false, '' ], 'opening the page is no try');
for (let k, v in HEADERS) eq(r.req.headers[lc(k)], v, `header ${k}`);
eq(map([ 1, 2, 3, 4 ], () => page({ now: 100, params: form('wrong') }).tried), [ true, true, true, true ], 'typing errors');
eq(page({ now: 100, params: form('right') }).code, 302, 'signed in');
eq(readfile(F), '{ }', 'and the count is gone');
for (let i = 0; i < 5; i++) page({ now: 100, params: form('wrong') });
r = page({ now: 100, params: form('right') });
eq([ r.tried, r.code, r.wait ], [ false, 403, 2 ], 'during the wait no password is tried');
eq(page({ now: 100, env: { HTTP_AUTH_USER: 'root', HTTP_AUTH_PASS: 'right' } }).tried, false, 'nor through basic authentication');
eq(page({ now: 102, params: form('right') }).code, 302, 'after it the right one works');

r = page({ now: 200, open: true, params: form(''), env: { HTTP_HOST: 'evil.example' } });
eq([ r.tried, r.host ], [ false, true ], 'no password yet: not under a foreign name');
eq(page({ now: 200, open: true, params: form('') }).code, 302, 'but by the address');
eq(page({ now: 200, params: form('right'), env: { HTTP_HOST: 'my.example' } }).code, 302, 'with a password any name works');

if (failed) exit(1);
print('ok   sign-in brake\n');
