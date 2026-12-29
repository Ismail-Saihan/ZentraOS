// cortex.safeapply: the state behind safe apply. Before a change of settings
// is committed the files it touches are copied aside with a deadline; the
// copy is thrown away when somebody proves that the router can still be
// reached, and put back when nobody does in time or the power goes first.
//
// A state is a directory <base>/<stage> with state.json and the copies:
//   new      being written, means nothing yet
//   pending  complete: the change is (about to be) made, waiting for the proof
//   restore  being put back
//   done     confirmed, only left to delete
// Every step is one rename(), so of a confirmation and the deadline only one
// can win, and a power cut leaves either stage to be put back at boot.
// <base> is on flash for settings that can lock the owner out, else in RAM.
//
// A proof counts only over a connection made after the change took effect:
// the firewall lets established ones pass even when it refuses new ones.
//
// Used by /usr/share/rpcd/ucode/zentra-net.uc, /usr/sbin/zentra-safeapply,
// /www/cgi-bin/zentra-confirm and the cloud connector (zentra-cloud).
// Licensed to the public under the Apache License 2.0.
'use strict';

import { readfile, writefile, rename, unlink, mkdir, rmdir, stat, chmod, lsdir, open } from 'fs';

/* settings that can cut the owner off: their copies must survive a power cut */
export const RISK = [ 'network', 'wireless', 'firewall', 'dhcp', 'uhttpd', 'dropbear', 'rpcd' ];

/* seconds to prove it: TIMEOUT when the browser stays on its address, _MOVE
 * when it has to follow the router to another one, or a 5 GHz radio listens
 * for radar first (60 s), _WEATHER on channels 120-128 (up to ten minutes) */
export const TIMEOUT = 90, TIMEOUT_MOVE = 180, TIMEOUT_WEATHER = 660;
/* wait: '', move, radar or weather; null: anything else */
export function timeout(wait, moved) {
	const t = { '': TIMEOUT, move: TIMEOUT_MOVE, radar: TIMEOUT_MOVE, weather: TIMEOUT_WEATHER }[wait ?? ''];

	return t && moved ? max(t, TIMEOUT_MOVE) : t;
};
/* no proof counts before the services had time to take the change */
export const SETTLE = 8;

const CONFIG = /^[A-Za-z0-9_-]{1,64}$/;
const TOKEN = /^[0-9a-f]{32}$/;

export function valid_config(n) { return type(n) == 'string' && match(n, CONFIG) != null; }
export function valid_token(t) { return type(t) == 'string' && match(t, TOKEN) != null; }

export function new_token() {
	const f = open('/dev/urandom', 'r');
	const raw = f?.read(16);

	f?.close();

	return length(raw) == 16 ? hexenc(raw) : null;
}

/*
 * env: { flash, ram     the two base directories
 *        confdir        /etc/config
 *        notice         file that tells the pages what was put back
 *        old            file with the connections from before the change
 *        ports()        the far ports of the TCP connections open now
 *        boot           an id of this boot
 *        now()          monotonic seconds, time() the wall clock
 *        sync()         flush to flash
 *        trigger(name)  tell the services that a config changed }
 */
export function create(env) {
	const dir = (base, stage) => `${base}/${stage}`;

	function wipe(d) {
		for (let n in (lsdir(d) ?? []))
			unlink(`${d}/${n}`);
		rmdir(d);
	}

	function load(d) {
		try {
			const s = json(readfile(`${d}/state.json`) ?? 'null');

			return type(s) == 'object' && type(s.files) == 'array' ? s : null;
		}
		catch (e) {
			return null;
		}
	}

	/* puts the copies of directory d back; returns the configs that differed, or null when one failed */
	function put_back(d) {
		const s = load(d), changed = [];
		let failed = false;

		for (let f in (s?.files ?? [])) {
			if (!valid_config(f.name))
				continue;

			const to = `${env.confdir}/${f.name}`;

			if (f.missing) {
				if (stat(to)) {
					unlink(to) ? push(changed, f.name) : (failed = true);
				}
				continue;
			}

			const old = readfile(`${d}/${f.name}`);

			/* a copy of another length was cut short: keep what is there */
			if (old == null || length(old) != f.size) {
				failed = true;
				continue;
			}
			if (readfile(to) === old)
				continue;

			const tmp = `${env.confdir}/.${f.name}.zentra`;

			/* closed before the content: it may hold passwords */
			if (writefile(tmp, '') != null && chmod(tmp, f.mode) && writefile(tmp, old) == length(old) && rename(tmp, to))
				push(changed, f.name);
			else {
				unlink(tmp);
				failed = true;
			}
		}

		return { state: s, changed, failed };
	}

	/* where a state is waiting: { base, state }, or null */
	function find() {
		for (let base in [ env.flash, env.ram ]) {
			const s = load(dir(base, 'pending'));

			if (s)
				return { base, state: s };
		}

		return null;
	}

	const left = (s) => s.boot == env.boot ? s.deadline - env.now() : 0;

	/* put the old settings back. reason: timeout, power or undo */
	function restore(base, reason) {
		const d = dir(base, 'restore');

		if (stat(dir(base, 'pending'))) {
			wipe(d);
			if (!rename(dir(base, 'pending'), d))
				return null;
		}
		else if (!stat(d))
			return null;

		const r = put_back(d);

		if (length(r.changed)) {
			env.sync();
			writefile(env.notice, sprintf('%J', { time: env.time(), reason, configs: r.changed, moved: r.state?.moved ?? null, failed: r.failed }));
		}
		wipe(d);

		return r;
	}

	let self;

	/* the waiting state named by token and still in time, or null */
	function waiting_for(token) {
		const p = valid_token(token) ? find() : null;

		if (!p || p.state.token !== token)
			return null;
		if (left(p.state) <= 0) {
			self.expire();
			return null;
		}

		return p;
	}

	/* confirmed: drop the copies */
	function keep(p) {
		const done = dir(p.base, 'done');

		wipe(done);
		if (!rename(dir(p.base, 'pending'), done))
			return { ok: false };
		wipe(done);
		if (p.base == env.flash) env.sync();

		return { ok: true };
	}

	self = {
		/* { state, left } of the change that waits for its proof, or null; one past its deadline is put back here */
		pending: function() {
			const p = find();

			/* also finishes a put-back that was cut off; doing that twice is harmless */
			if (!p || left(p.state) <= 0) {
				self.expire();
				return null;
			}

			return { state: p.state, left: left(p.state) };
		},

		/* copy the configs aside and start the clock.
		 * o: { configs, token, timeout, moved: { net, device, from, to } | null } */
		arm: function(o) {
			const names = uniq(filter(o.configs ?? [], valid_config));

			if (!length(names) || length(names) != length(uniq(o.configs)) || !valid_token(o.token))
				return { ok: false, error: 'invalid' };

			const waiting = self.pending();

			if (waiting)
				return { ok: false, error: 'busy', left: waiting.left };

			const risky = length(filter(names, (n) => index(RISK, n) >= 0)) > 0;
			const base = risky ? env.flash : env.ram;
			const d = dir(base, 'new');
			const files = [];

			mkdir(base, 0700);
			wipe(d);
			mkdir(d, 0700);

			for (let n in names) {
				const from = `${env.confdir}/${n}`, st = stat(from);

				if (!st) {
					push(files, { name: n, missing: true });
					continue;
				}

				const data = readfile(from);

				if (data == null || writefile(`${d}/${n}`, data) != length(data)) {
					wipe(d);
					return { ok: false, error: 'space' };
				}
				chmod(`${d}/${n}`, 0600);
				push(files, { name: n, size: length(data), mode: st.mode & 0777 });
			}

			const t = env.now();
			const state = { token: o.token, boot: env.boot, start: t, deadline: t + o.timeout, files, moved: o.moved ?? null };
			const text = sprintf('%J', state);

			if (writefile(`${d}/state.json`, text) != length(text)) {
				wipe(d);
				return { ok: false, error: 'space' };
			}
			chmod(`${d}/state.json`, 0600);

			/* the copies must be on flash before the state counts, and that before the change is made */
			if (risky) env.sync();
			wipe(dir(base, 'pending'));
			if (!rename(d, dir(base, 'pending'))) {
				wipe(d);
				return { ok: false, error: 'space' };
			}
			if (risky) env.sync();
			unlink(env.notice);

			return { ok: true, timeout: o.timeout, settle: SETTLE };
		},

		/* once the change took effect: note which connections are older than that */
		mark: function() {
			const p = find();

			if (!p || env.now() < p.state.start + SETTLE)
				return null;

			let m = null;

			try { m = json(readfile(env.old) ?? 'null'); } catch (e) {}
			if (m?.token !== p.state.token) {
				m = { token: p.state.token, ports: env.ports() };
				writefile(env.old, sprintf('%J', m));
				chmod(env.old, 0600);
			}

			return m.ports;
		},

		/* the proof, from a browser at TCP port. It can only keep what was applied; a wrong
		   token learns nothing. again: the connection is an old one, come back on a new one */
		confirm: function(token, port) {
			const p = waiting_for(token);

			if (!p)
				return { ok: false };

			const wait = p.state.start + SETTLE - env.now();

			if (wait > 0)
				return { ok: false, wait };
			if (!(port > 0) || index(self.mark() ?? [], port) >= 0)
				return { ok: false, again: true };

			return keep(p);
		},

		/* the proof over the cloud link. changed: when the change was made,
		   since: when the link's connection was begun (both monotonic) */
		confirm_link: function(token, changed, since) {
			const p = waiting_for(token);

			if (!p)
				return { ok: false };

			const from = max(p.state.start, changed) + SETTLE;

			if (env.now() < from)
				return { ok: false, wait: from - env.now() };
			if (since == null || since < from)
				return { ok: false, again: true };

			return keep(p);
		},

		/* the configs the waiting state of this token has copies of, or null */
		covers: function(token) {
			const p = waiting_for(token);

			return p ? map(p.state.files, (f) => f.name) : null;
		},

		/* put back at once, on the owner's word */
		undo: function(token) {
			const p = valid_token(token) ? find() : null;

			if (!p || p.state.token !== token)
				return { ok: false };

			const r = restore(p.base, 'undo');

			map(r?.changed ?? [], env.trigger);

			return { ok: r != null };
		},

		/* past the deadline (or cut off while putting back): the old settings. Returns { changed, state }, or null */
		expire: function() {
			for (let base in [ env.flash, env.ram ]) {
				const s = load(dir(base, 'pending'));

				if (s ? left(s) > 0 : !stat(dir(base, 'restore')))
					continue;

				const r = restore(base, s && s.boot != env.boot ? 'power' : 'timeout');

				if (r) {
					map(r.changed, env.trigger);
					return r;
				}
			}

			return null;
		},

		/* at boot, before any service reads its settings: whatever still waits was never proved */
		boot: function() {
			const waiting = stat(dir(env.flash, 'pending')) || stat(dir(env.flash, 'restore'));
			const r = waiting ? restore(env.flash, 'power') : null;

			wipe(dir(env.flash, 'new'));
			wipe(dir(env.flash, 'done'));

			return r;
		},

		notice: function() {
			try { return json(readfile(env.notice) ?? 'null'); }
			catch (e) { return null; }
		},

		dismiss: function() { unlink(env.notice); }
	};

	return self;
};

/* /proc/net/tcp and tcp6: "sl: local:port remote:port state ...", in hex; a listener has remote port 0 */
function open_ports() {
	const out = [];

	for (let f in [ '/proc/net/tcp', '/proc/net/tcp6' ])
		for (let l in split(readfile(f) ?? '', '\n')) {
			const m = match(l, /^ *[0-9]+: [0-9A-F]+:[0-9A-F]+ [0-9A-F]+:([0-9A-F]+) /);

			if (m && hex(m[1]) > 0)
				push(out, hex(m[1]));
		}

	return uniq(out);
}

/* the paths and clock of the router. RAM: /var/run, where only root can make a file; in /tmp any
   service could leave a "pending" state of its own, and its files would be put into /etc/config */
export function router_env(ubus) {
	return {
		flash: '/etc/zentra/apply', ram: '/var/run/zentra-apply',
		confdir: '/etc/config', notice: '/var/run/zentra-apply-notice.json', old: '/var/run/zentra-apply-old.json',
		ports: open_ports,
		boot: trim(readfile('/proc/sys/kernel/random/boot_id') ?? ''),
		now: () => clock(true)[0],
		time: () => time(),
		sync: () => system([ '/bin/sync' ]),
		trigger: (name) => ubus?.call('service', 'event', { type: 'config.change', data: { package: name } })
	};
};
