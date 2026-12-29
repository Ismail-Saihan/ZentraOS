// Who this router is to the ZentraOS Cloud: its own id and key, the code that
// adds it to an account, and whether that was done. Every function takes the
// places it works in (system() gives the router's own).
'use strict';

import * as fs from 'fs';

export const MODES = [ 'off', 'view', 'manage' ];
/* without look-alikes: no I, L, O, 0 or 1 */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 8;
export const CODE_SECONDS = 30 * 60;
/* exit status of the handler, read by link.c */
export const RECONNECT = 3, ADOPTED = 4, RENEW = 5;
/* the rpcd access group of the cloud setting: never granted to the cloud */
export const ACL = 'zentra-cloud';

/* a code this close to its end is replaced before connecting */
const CODE_LEAST = 30;
const HEADER_MAX = 64;
const FAILED = [ 'refused', 'busy' ];
const PLAIN = /^[A-Za-z0-9_.~-]$/;

function read(path) {
	return trim(fs.readfile(path) ?? '');
}

/* all of it or nothing, for root only */
function write(path, value) {
	const tmp = `${path}.new`;

	fs.unlink(tmp);

	const f = fs.open(tmp, 'w', 0600);

	if (!f)
		return false;

	const done = f.write(`${value}\n`) == length(value) + 1;

	return f.close() && done && fs.rename(tmp, path) == true;
}

export function system() {
	return {
		etc: '/etc', run: '/var/run/zentra-cloud',
		model: read('/tmp/sysinfo/model'), name: read('/proc/sys/kernel/hostname'),
		now: time, uptime: () => clock(true)[0]
	};
};

export function paths(env) {
	return {
		key: `${env.etc}/zentra-cloud.key`, id: `${env.etc}/zentra-cloud.id`, adopted: `${env.etc}/zentra-cloud.adopted`,
		claim: `${env.run}/claim`, state: `${env.run}/state`, accounts: `${env.run}/accounts`, since: `${env.run}/since`,
		/* the shared key given up, kept until the router is on an account */
		shared: `${env.etc}/zentra-cloud.key.shared`
	};
};

export function random(bytes) {
	const f = fs.open('/dev/urandom', 'r'), raw = f.read(bytes);

	f.close();

	return hexenc(raw);
};

export function claimCode() {
	const n = length(CODE_ALPHABET), top = 256 - 256 % n;
	let code = '';

	while (length(code) < CODE_LENGTH) {
		const byte = hex(random(1));

		/* the bytes above the last full round would favour the first letters */
		if (byte < top)
			code += substr(CODE_ALPHABET, byte % n, 1);
	}

	return code;
};

/* URL-encoded and cut between characters, at most HEADER_MAX long */
export function headerValue(text) {
	let out = '', one = '';

	for (let i = 0; i < length(text); i++) {
		const c = substr(text, i, 1), next = ord(text, i + 1);

		one += match(c, PLAIN) ? c : sprintf('%%%02X', ord(c));
		/* the rest of a character of several bytes follows */
		if (next != null && next >= 0x80 && next < 0xc0)
			continue;
		if (length(out) + length(one) > HEADER_MAX)
			break;
		out += one;
		one = '';
	}

	return out;
};

/* The key in use, and the id that goes with it. A key without an id is the
   shared key of a router set up by hand, used as it is. A router without a key
   makes both: the id first, so that a half-written pair is made again. */
export function credentials(env) {
	const p = paths(env);
	let key = read(p.key);

	if (!key) {
		key = random(32);
		fs.unlink(p.adopted);
		fs.unlink(p.claim);
		if (!write(p.id, random(8)) || !write(p.key, key))
			return null;
	}

	return { key, id: read(p.id) || null };
};

/* the code waiting to be entered -> { code, seconds } or null */
export function claim(env) {
	const c = split(read(paths(env).claim), ' ');
	const left = +(c[1] ?? 0) - env.now();

	/* more than it was made with: the clock has been set back */
	return length(c[0]) == CODE_LENGTH && left > 0 && left <= CODE_SECONDS ? { code: c[0], seconds: left } : null;
};

function new_claim(env) {
	const code = claimCode();

	return write(paths(env).claim, `${code} ${env.now() + CODE_SECONDS}`) ? { code, seconds: CODE_SECONDS } : null;
}

function state(env, value) {
	fs.mkdir(env.run, 0700);

	return write(paths(env).state, value);
}

export function up(env) { return state(env, 'connected'); };
/* when the connection in force was begun (before its TCP handshake), or null */
export function since(env) {
	const t = read(paths(env).since);

	return t ? +t : null;
};
/* why: "refused" or "busy" when the server would not let the router in */
export function down(env, why) {
	fs.unlink(paths(env).accounts);
	fs.unlink(paths(env).since);

	return state(env, why in FAILED ? why : 'connecting');
};

/* what to connect with: { headers: [ [ name, value ] ], deadline: seconds or 0 } */
export function hello(env) {
	fs.mkdir(env.run, 0700);
	/* what the server said last time says nothing about this connection */
	fs.unlink(paths(env).accounts);
	/* safe apply counts a proof only over a connection begun after the change */
	if (env.uptime)
		write(paths(env).since, `${env.uptime()}`);

	const who = credentials(env);

	if (!who)
		return null;

	const headers = [ [ 'authorization', `Bearer ${who.key}` ] ];
	let deadline = 0;

	if (who.id)
		push(headers, [ 'x-router-id', who.id ]);
	for (let h in [ [ 'x-router-model', env.model ], [ 'x-router-name', env.name ] ])
		if (h[1])
			push(headers, [ h[0], headerValue(h[1]) ]);

	if (who.id && !fs.stat(paths(env).adopted)) {
		let c = claim(env);

		if (!c || c.seconds < CODE_LEAST)
			c = new_claim(env);
		if (!c)
			return null;
		push(headers, [ 'x-claim-code', c.code ]);
		deadline = c.seconds;
	}

	return { headers, deadline };
};

/* "accounts" (the server has them), "adopted" or "released" from the relay ->
   the handler's exit status, or null for any other message */
export function told(env, message) {
	let m = null;

	try { m = json(message); }
	catch (e) { return null; }

	if (type(m) != 'object' || m.id != null || !(m.op in [ 'accounts', 'adopted', 'released' ]))
		return null;

	const p = paths(env);

	if (m.op == 'accounts') {
		write(p.accounts, '1');

		return 0;
	}

	/* the shared key has no account of its own */
	if (!read(p.id))
		return 0;

	if (m.op == 'adopted') {
		write(p.adopted, '1');
		fs.unlink(p.claim);
		/* on an account with its own key: the move is done */
		fs.unlink(p.shared);

		return ADOPTED;
	}

	/* not adopted before: the code went out with this connection */
	if (!fs.stat(p.adopted))
		return 0;

	fs.unlink(p.adopted);
	fs.unlink(p.claim);

	return RECONNECT;
};

/* what the router's own page shows; cfg: { mode, host } as saved */
export function status(env, cfg) {
	const p = paths(env);
	const mode = cfg.mode in MODES ? cfg.mode : MODES[0];
	const id = read(p.id), key = read(p.key);
	const last = read(p.state);
	const link = mode == MODES[0] ? 'off' : !cfg.host ? 'setup' : last == 'connected' || last in FAILED ? last : 'connecting';
	const adopted = id ? fs.stat(p.adopted) != null : null;
	const code = link == 'connected' && id && !adopted ? claim(env) : null;

	return { modes: MODES, host: cfg.host ?? '', state: link, shared: !!key && !id, adopted, claim: code?.code, expires: code?.seconds,
		accounts: link == 'connected' && fs.stat(p.accounts) != null, backup: fs.stat(p.shared) != null };
};

/* Give up the shared key: the next connection makes a key and id of its own.
   Only when the server of the connection in force has accounts; the shared key
   is kept, to go back to. -> null, or why not: "server" or "failed" */
export function ownKey(env) {
	const p = paths(env);
	const key = read(p.key);

	if (!key || read(p.id))
		return 'failed';
	if (read(p.state) != 'connected' || !fs.stat(p.accounts))
		return 'server';
	if (!write(p.shared, key))
		return 'failed';

	for (let f in [ p.key, p.adopted, p.claim, p.state, p.accounts ])
		fs.unlink(f);

	return fs.stat(p.key) ? 'failed' : null;
};

/* back to the shared key that was given up -> true when it is in place */
export function sharedKey(env) {
	const p = paths(env);

	if (!read(p.shared))
		return false;

	/* the id first: a key without one is what a shared key is */
	for (let f in [ p.id, p.adopted, p.claim, p.state, p.accounts ])
		fs.unlink(f);

	return !fs.stat(p.id) && fs.rename(p.shared, p.key) == true;
};
