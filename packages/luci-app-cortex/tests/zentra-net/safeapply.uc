// cortex.safeapply: apply, confirm, deadline, undo, and the power going at every step
'use strict';

import { readfile, writefile, mkdir, rename, unlink, stat, chmod } from 'fs';
import { create, valid_config, valid_token, new_token, SETTLE, TIMEOUT_MOVE, timeout, router_env } from 'cortex.safeapply';

let failed = 0, passed = 0, now = 100, triggered = [], boot = 'boot-a', n = 0, ports = [ 4000, 4001 ];

function eq(got, want, what) {
	const g = sprintf('%J', got), w = sprintf('%J', want);

	if (g == w) { passed++; return; }
	failed++;
	warn(sprintf('FAIL %s\n   got:  %s\n   want: %s\n', what, g, w));
}

const T1 = '0123456789abcdef0123456789abcdef', T2 = 'fedcba9876543210fedcba9876543210';
let env, conf;

/* /tmp is open to every user of the router: a state planted there would be put into /etc/config */
const real = router_env(null);
for (let k in [ 'flash', 'ram', 'notice', 'old' ])
	eq(match(real[k], /^\/(etc\/zentra|var\/run)\//) != null, true, `only root can write to ${k}`);

/* a fresh router: network and cortex-led have their old settings, dropbear has no file */
function fresh() {
	const d = `${WORK}/${++n}`;

	mkdir(d); mkdir(`${d}/config`); mkdir(`${d}/tmp`); mkdir(`${d}/etc`);
	now = 100; triggered = []; boot = 'boot-a';
	conf = (c) => `${d}/config/${c}`;
	env = { flash: `${d}/etc/apply`, ram: `${d}/tmp/apply`, confdir: `${d}/config`, notice: `${d}/tmp/notice`, old: `${d}/tmp/old`, ports: () => ports, boot,
		now: () => now, time: () => 1700000000, sync: () => null, trigger: (c) => push(triggered, c) };
	writefile(conf('network'), 'old net\n'); chmod(conf('network'), 0600);
	writefile(conf('cortex-led'), 'old led\n');

	return create(env);
}

/* the next boot: RAM and the clock are gone, flash stays */
function reboot() {
	for (let f in [ 'state.json', 'cortex-led' ]) unlink(`${env.ram}/pending/${f}`);
	unlink(env.notice);
	env.boot = 'boot-b'; now = 5; triggered = [];

	return create(env);
}

const arm = (sa, o) => sa.arm({ configs: [ 'network' ], token: T1, timeout: 90, ...(o ?? {}) });
const net = () => readfile(conf('network'));

eq(map([ 'network', 'cortex-led', '', '../x', 'a/b', '.x', null, 5 ], valid_config), [ true, true, false, false, false, false, false, false ], 'config names');
eq(map([ T1, uc(T1), 'x', '', null ], valid_token), [ true, false, false, false, false ], 'token form');
eq([ valid_token(new_token()), new_token() == new_token() ], [ true, false ], 'a new token is valid and not repeated');

/* confirmed */
let sa = fresh();
eq(arm(sa).ok, true, 'arm');
writefile(conf('network'), 'new net\n');
eq(sa.pending()?.left, 90, 'waits');
eq(sa.confirm(T1, 5000), { ok: false, wait: SETTLE }, 'no proof counts before the change took effect');
now += SETTLE;
eq([ sa.confirm(T2, 5000), sa.confirm(''), sa.confirm(null) ], [ { ok: false }, { ok: false }, { ok: false } ], 'a wrong token learns nothing');
eq(net(), 'new net\n', 'a wrong token changes nothing');
eq(sa.confirm(T1, 5000), { ok: true }, 'the right one keeps the change');
eq(sa.confirm(T1, 5000), { ok: false }, 'once');
now += 500;
eq([ sa.pending(), sa.expire(), net(), triggered, sa.notice() ], [ null, null, 'new net\n', [], null ], 'nothing goes back after that');
eq([ stat(`${env.flash}/pending`), stat(`${env.flash}/done`) ], [ null, null ], 'no copies stay on flash');
eq(reboot().boot(), null, 'nor at the next boot');

/* only a connection made after the change took effect is a proof: the firewall lets older ones pass */
sa = fresh();
arm(sa);
eq(sa.mark(), null, 'too early to tell old from new');
now += SETTLE;
eq(sa.mark(), [ 4000, 4001 ], 'the connections from before');
ports = [ 4000, 4001, 5000 ];
eq([ sa.confirm(T1, 4000), sa.confirm(T1, null), !!sa.pending() ], [ { ok: false, again: true }, { ok: false, again: true }, true ], 'an old connection does not confirm');
eq(sa.confirm(T1, 5000), { ok: true }, 'a new one does');

/* the cloud link has no browser port: its connection must be begun after the change */
sa = fresh();
arm(sa);
eq(sa.covers(T1), [ 'network' ], 'what the copy covers');
eq(sa.covers(T2), null, 'for its token only');
now += 3;
const changed = now;
eq(sa.confirm_link(T1, changed, changed + 100), { ok: false, wait: SETTLE }, 'no proof before the change settled');
now += SETTLE;
eq([ sa.confirm_link(T2, changed, now), sa.confirm_link(T1, changed, changed + SETTLE - 1), sa.confirm_link(T1, changed, null) ],
	[ { ok: false }, { ok: false, again: true }, { ok: false, again: true } ], 'a wrong token, an older connection, none');
eq(sa.confirm_link(T1, changed, changed + SETTLE), { ok: true }, 'a connection begun after it');
eq([ sa.pending(), sa.covers(T1) ], [ null, null ], 'and it is over');
sa = fresh();
arm(sa);
eq(sa.confirm_link(T1, 0, now + SETTLE - 1), { ok: false, wait: SETTLE }, 'never before the arm settled either');
now += 90;
eq([ sa.confirm_link(T1, 100, now), net() ], [ { ok: false }, 'old net\n' ], 'too late');
arm(sa, { token: T2 });
now += SETTLE;
eq([ sa.confirm(T2, 5000), sa.confirm(T2, 5001) ], [ { ok: false, again: true }, { ok: true } ], 'each change has its own list, also when the watcher did not make it');
ports = [ 4000, 4001 ];

/* nobody confirms */
sa = fresh();
arm(sa, { moved: { net: 'lan', device: 'br-lan', from: '192.0.2.1/24' } });
writefile(conf('network'), 'new net\n'); chmod(conf('network'), 0644);
now += 89;
eq([ sa.expire(), net() ], [ null, 'new net\n' ], 'not before the deadline');
now += 1;
eq(sa.confirm(T1, 5000), { ok: false }, 'a proof at the deadline is too late');
eq([ net(), stat(conf('network')).mode & 0777, triggered ], [ 'old net\n', 0600, [ 'network' ] ], 'the old settings are back, with their mode, and services told');
eq([ sa.notice().reason, sa.notice().moved.from ], [ 'timeout', '192.0.2.1/24' ], 'and the pages can say so');
sa.dismiss();
eq([ sa.notice(), sa.pending() ], [ null, null ], 'read');

/* power cut before the confirmation, then a boot */
sa = fresh();
arm(sa);
writefile(conf('network'), 'new net\n');
sa = reboot();
eq([ sa.boot()?.changed, net(), triggered, sa.notice()?.reason ], [ [ 'network' ], 'old net\n', [], 'power' ], 'power cut: the old settings at boot, before any service runs');
eq([ sa.boot(), stat(`${env.flash}/pending`), stat(`${env.flash}/restore`) ], [ null, null, null ], 'only once');

/* the boot script did not run: the first question about it puts them back */
sa = fresh();
arm(sa);
writefile(conf('network'), 'new net\n');
sa = reboot();
eq([ sa.confirm(T1, 5000), net() ], [ { ok: false }, 'old net\n' ], 'a proof from before the power cut does not count');

/* power goes while the copies are written: the change was never made */
sa = fresh();
mkdir(env.flash); mkdir(`${env.flash}/new`); writefile(`${env.flash}/new/network`, 'old');
sa = reboot();
eq([ sa.boot(), net(), stat(`${env.flash}/new`) ], [ null, 'old net\n', null ], 'power cut while copying');

/* power goes while they are put back */
sa = fresh();
arm(sa);
writefile(conf('network'), 'new net\n');
rename(`${env.flash}/pending`, `${env.flash}/restore`);
sa = reboot();
eq([ sa.boot()?.changed, net() ], [ [ 'network' ], 'old net\n' ], 'power cut while putting back');

/* a copy that was cut short is not put over good settings */
sa = fresh();
arm(sa);
writefile(conf('network'), 'new net\n'); writefile(`${env.flash}/pending/network`, 'ol');
now += 100;
eq([ sa.expire().failed, net() ], [ true, 'new net\n' ], 'a damaged copy');

/* one at a time */
sa = fresh();
arm(sa);
eq(arm(sa, { token: T2 }), { ok: false, error: 'busy', left: 90 }, 'a second change has to wait');
now += 95;
eq(arm(sa, { token: T2 }).ok, true, 'but not for one that ran out');

/* undo, a config that did not exist, and settings that cannot lock out */
sa = fresh();
arm(sa, { configs: [ 'dropbear', 'network' ] });
writefile(conf('network'), 'new net\n'); writefile(conf('dropbear'), 'new\n');
eq(sa.undo(T2), { ok: false }, 'undo needs the token');
eq([ sa.undo(T1), net(), stat(conf('dropbear')) ], [ { ok: true }, 'old net\n', null ], 'undo; a new file goes away');
sa = fresh();
arm(sa, { configs: [ 'cortex-led' ] });
eq([ stat(`${env.flash}/pending`), !!stat(`${env.ram}/pending`) ], [ null, true ], 'harmless settings do not write copies to flash');
writefile(conf('cortex-led'), 'new led\n');
now += 100;
eq([ sa.expire().changed, readfile(conf('cortex-led')) ], [ [ 'cortex-led' ], 'old led\n' ], 'and go back as well');

/* web and SSH access go back too, at the deadline and after a power cut */
function access_changed() {
	const s = fresh();

	writefile(conf('uhttpd'), 'port 80\n'); writefile(conf('dropbear'), 'port 22\n');
	arm(s, { configs: [ 'uhttpd', 'dropbear' ], timeout: TIMEOUT_MOVE });
	writefile(conf('uhttpd'), 'port 8080\n'); writefile(conf('dropbear'), 'port 2222\n');

	return s;
}
const access = () => [ readfile(conf('uhttpd')), readfile(conf('dropbear')) ];

sa = access_changed();
now += TIMEOUT_MOVE - 1;
eq([ sa.expire(), access() ], [ null, [ 'port 8080\n', 'port 2222\n' ] ], 'web and SSH access: the longer time');
now += 1;
sa.expire();
eq([ access(), triggered ], [ [ 'port 80\n', 'port 22\n' ], [ 'uhttpd', 'dropbear' ] ], 'web and SSH access go back, and the services are told');
access_changed();
sa = reboot();
sa.boot();
eq(access(), [ 'port 80\n', 'port 22\n' ], 'web and SSH access after a power cut');

/* the time to prove it */
eq(map([ null, '', 'move', 'radar', 'weather', 'x' ], (w) => timeout(w)), [ 90, 90, 180, 180, 660, null ], 'how long, by reason');
eq(map([ '', 'radar', 'weather', 'x' ], (w) => timeout(w, { net: 'lan' })), [ 180, 180, 660, null ], 'never shorter than a move');
sa = fresh();
arm(sa, { timeout: timeout('weather') });
now += 659;
eq(sa.expire(), null, 'a weather radar check is waited for');
now += 1;
eq(sa.expire()?.state != null, true, 'but not for ever');

/* the change was never made after all */
sa = fresh();
arm(sa);
now += 100;
eq([ sa.expire().changed, sa.notice(), triggered ], [ [], null, [] ], 'nothing changed: no reload and no message');

sa = fresh();
eq(map([ [], [ '../passwd' ], [ 'network', 'a/b' ], null ], (c) => arm(sa, { configs: c }).error), [ 'invalid', 'invalid', 'invalid', 'invalid' ], 'bad config lists');

printf('safe apply: %d passed, %d failed\n', passed, failed);
exit(failed ? 1 : 0);
