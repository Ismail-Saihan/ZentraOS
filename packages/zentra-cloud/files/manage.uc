// "Manage from the portal": the only changes the cloud may make, and safe
// apply for them. cloud.uc asks here when the router's mode is "manage" and
// the relay marked the request. Whatever is not listed here is never made.
//
//   wireless, existing access point (wifi-iface, mode ap) sections: ssid, key,
//   disabled. A network the router joins is never changed from the cloud
//   cortex-limit, limit sections: add, delete; mac, name, down, up
//   restart
//
// rpcd gets arguments built here from checked values, never the caller's: it
// takes a value of the wrong type as absent, and a delete without options
// takes the whole section.
'use strict';

import * as redact from 'zentra.redact';

export const REFUSED = 'This cannot be changed from the cloud.';

const WIFI = 'wireless', LIMIT = 'cortex-limit';
export const CONFIGS = [ WIFI, LIMIT ];
const TYPES = { 'wireless': 'wifi-iface', 'cortex-limit': 'limit' };

/* what the managing session is granted beyond the view session's reading */
export const GRANTS = [
	[ 'ubus', [ [ 'zentra.net', 'arm' ], [ 'zentra.net', 'undo' ], [ 'zentra.net', 'dismiss' ],
		[ 'uci', 'add' ], [ 'uci', 'set' ], [ 'uci', 'delete' ], [ 'uci', 'apply' ], [ 'uci', 'changes' ], [ 'system', 'reboot' ] ] ],
	[ 'uci', map(CONFIGS, (c) => [ c, 'write' ]) ]
];

/* every text first: one line, and no NUL, where a regex stops looking */
const CONTROL = /[[:cntrl:]]/;
export function plain(v) {
	return type(v) == 'string' && index(v, chr(0)) < 0 && !match(v, CONTROL);
};

const NAME = /^[A-Za-z0-9_]{1,64}$/;
const MACADDR = /^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/;
const HEX64 = /^[0-9A-Fa-f]{64}$/;
/* no leading zero: the speed limit script's arithmetic reads it as octal */
const MBPS = /^([1-9][0-9]{0,3}|10000)$/;
const CONTINUATION = /^[\x80-\xbf]$/;

const name = (v) => plain(v) && match(v, NAME) != null;
const characters = (v) => length(filter(split(v, ''), (c) => !(ord(c) >= 0x80 && ord(c) < 0xc0)));
const ssid = (v) => plain(v) && length(v) >= 1 && length(v) <= 32;
const key = (v) => plain(v) && index(v, redact.MASK) < 0 &&
	(length(v) >= 8 && length(v) <= 63 || length(v) == 64 && match(v, HEX64) != null);
const flag = (v) => v === '0' || v === '1';
const mac = (v) => plain(v) && match(v, MACADDR) != null;
const label = (v) => plain(v) && length(v) >= 1 && length(v) <= 160 && characters(v) <= 40;
const mbps = (v) => plain(v) && match(v, MBPS) != null;

const OPTIONS = {
	'wireless': { ssid: ssid, key: key, disabled: flag },
	'cortex-limit': { mac: mac, name: label, down: mbps, up: mbps }
};
/* what may be taken out of a section again */
const REMOVABLE = { 'wireless': [ 'disabled' ], 'cortex-limit': [ 'down', 'up' ] };
/* sections that may be added and deleted whole */
const WHOLE = { 'cortex-limit': true };

const only = (given, allowed) => !length(filter(keys(given), (k) => !(k in allowed) && k != 'ubus_rpc_session'));

function values_for(config, values) {
	if (type(values) != 'object' || !length(values))
		return null;

	const out = {};

	for (let k, v in values) {
		if (!exists(OPTIONS[config], k) || !OPTIONS[config][k](v))
			return null;
		out[k] = v;
	}

	return out;
}

/* one call that stages a change -> the arguments to give rpcd, or null.
   method: add, set or delete; sections: { name: type } of that config now */
export function stage(method, given, sections) {
	const config = given?.config;

	if (type(given) != 'object' || type(config) != 'string' || !exists(TYPES, config))
		return null;

	if (method == 'add') {
		if (!WHOLE[config] || !only(given, [ 'config', 'type', 'name', 'values' ]) || given.type !== TYPES[config] || given.name != null)
			return null;

		const values = values_for(config, given.values);

		return values?.mac ? { config, type: TYPES[config], values } : null;
	}

	const section = given.section;

	if (!name(section) || !exists(sections, section) || sections[section] != TYPES[config])
		return null;

	if (method == 'set') {
		if (!only(given, [ 'config', 'section', 'values' ]))
			return null;

		const values = values_for(config, given.values);

		return values ? { config, section, values } : null;
	}

	if (method != 'delete' || !only(given, [ 'config', 'section', 'option', 'options' ]))
		return null;

	const one = exists(given, 'option'), several = exists(given, 'options');

	/* LuCI asks for a whole section with options: null */
	if (!one && (!several || given.options === null))
		return WHOLE[config] ? { config, section } : null;
	if (one && several)
		return null;

	const options = several ? given.options : [ given.option ];

	if (type(options) != 'array' || !length(options) || length(filter(options, (o) => type(o) != 'string' || !(o in REMOVABLE[config]))))
		return null;

	return { config, section, options };
};

/* one staged change against the sections as they are by then */
function allowed(config, d, sections) {
	if (type(d) != 'array' || length(filter(d, (e) => type(e) != 'string')) || !name(d[1]))
		return false;

	const cmd = d[0], section = d[1], known = exists(sections, section);

	if (cmd == 'add') {
		if (!WHOLE[config] || length(d) != 3 || d[2] != TYPES[config] || known)
			return false;
		sections[section] = TYPES[config];

		return true;
	}

	if (!known || sections[section] != TYPES[config])
		return false;

	/* a "set" of three parts makes a section or changes its type: never */
	if (cmd == 'set')
		return length(d) == 4 && exists(OPTIONS[config], d[2]) && OPTIONS[config][d[2]](d[3]);

	if (cmd != 'remove')
		return false;
	if (length(d) == 3)
		return d[2] in REMOVABLE[config];
	if (length(d) != 2 || !WHOLE[config])
		return false;
	delete sections[section];

	return true;
}

/* everything staged (uci changes), against the sections of the committed
   settings { config: { name: type } } -> true when all of it is allowed */
export function check(changes, committed) {
	for (let config, list in changes) {
		if (!exists(TYPES, config) || type(list) != 'array')
			return false;

		const sections = { ...(committed[config] ?? {}) };

		if (length(filter(list, (d) => !allowed(config, d, sections))))
			return false;
	}

	return true;
};

/* uci changes as the pages may see them */
export function maskChanges(changes, secrets) {
	const out = {};

	for (let config, list in changes)
		out[config] = map(list, (d) => map(d, (e, i) => i == 3 && redact.secretName(d[2]) ? redact.MASK : redact.clean(e, secrets)));

	return out;
};

/* a section's type; a WiFi network the router joins (not one it broadcasts) is
   a kind of its own, which nothing here matches */
export function kind(s) {
	return s?.['.type'] == 'wifi-iface' && (s.mode ?? 'ap') != 'ap' ? 'wifi-client' : s?.['.type'];
};

/* { name: type } of a config as the session sees it, or null */
function sections_of(io, config, managing) {
	const r = io.call('uci', 'get', { config }, managing);

	if (r.code != 0 || type(r.data?.values) != 'object')
		return null;

	const out = {};

	for (let n, s in r.data.values)
		out[n] = kind(s);

	return out;
}

function staged(io) {
	const r = io.call('uci', 'changes', {}, true);

	return r.code == 0 ? r.data?.changes ?? {} : null;
}

const granted = (io, object, method) => io.access('ubus', object, method, true);
const no = () => ({ error: { code: -32000, message: REFUSED } });
const reply = (r) => r.code != 0 ? { result: [ r.code ] } : { result: r.data == null ? [ 0 ] : [ 0, r.data ] };

/* A change staged by one sign-in of the portal is not for the next one: a
   managing request that stages, lists or applies changes drops what another
   sign-in left. m.by is the relay's mark for the sign-in */
export function claim(m, io) {
	const staging = (x) => x?.params?.[1] == 'uci' && x.params[2] in [ 'add', 'set', 'delete', 'changes' ];

	if (m.op != 'apply' && !(m.op == 'rpc' && length(filter(type(m.batch) == 'array' ? m.batch : [ m.batch ], staging))))
		return;

	const by = type(m.by) == 'string' ? m.by : '';

	if (io.stager() === by)
		return;
	io.discard();
	io.stager(by);
};

/* a call of a managed page that changes something, or asks what waits ->
   { result } or { error }; null for any other call */
export function call(object, method, given, io) {
	switch (`${object} ${method}`) {
	case 'uci add':
	case 'uci set':
	case 'uci delete':
		if (type(given.config) != 'string' || !exists(TYPES, given.config) || !granted(io, object, method) ||
				!io.access('uci', given.config, 'write', true))
			return no();

		const sections = sections_of(io, given.config, true);
		const args = sections && stage(method, given, sections);

		return args ? reply(io.call(object, method, args, true)) : no();

	case 'uci changes':
		if (!granted(io, object, method))
			return no();

		const changes = staged(io);

		return changes ? { result: [ 0, { changes: maskChanges(changes, io.secrets()) } ] } : { result: [ 9 ] };

	/* only for the two configs, and never for a moved address or a longer wait */
	case 'zentra.net arm':
		const configs = given.configs;

		if (!granted(io, object, method) || type(configs) != 'array' || !length(configs) ||
				length(filter(configs, (c) => !(c in CONFIGS))) || (given.moved ?? '') !== '' || (given.wait ?? '') !== '')
			return no();

		const r = io.call(object, method, { configs, moved: '', wait: '' }, true);

		if (r.code == 0 && r.data?.ok && !io.remember({ token: r.data.token }))
			return { result: [ 9 ] };

		return reply(r);

	/* only the change that was armed from here */
	case 'zentra.net undo':
		if (!granted(io, object, method))
			return no();
		if (type(given.token) != 'string' || io.managed()?.token !== given.token)
			return { result: [ 0, { ok: false } ] };

		return reply(io.call(object, method, { token: given.token }, true));

	case 'zentra.net dismiss':
	case 'system reboot':
		return granted(io, object, method) ? reply(io.call(object, method, {}, true)) : no();
	}

	return null;
};

/* Commit what is staged: all of it or nothing, and only under a safe apply
   armed from here that has a copy of every config it touches. */
export function apply(io) {
	if (!granted(io, 'uci', 'apply'))
		return { status: 403 };

	const changes = staged(io);

	if (!changes || !length(changes))
		return { status: 500 };

	const committed = {};

	for (let config in keys(changes))
		if (config in CONFIGS) {
			/* the view session stages nothing: these are the settings in force */
			committed[config] = sections_of(io, config, false);
			if (!committed[config])
				return { status: 500 };
		}

	if (!check(changes, committed)) {
		/* the pages have no way to discard from the cloud: do not keep what
		   would be refused every time */
		io.discard();

		return { status: 403 };
	}

	const record = io.managed(), pending = io.pending();

	if (!record || record.applied != null || !pending || pending.token !== record.token ||
			length(filter(keys(changes), (c) => !(c in pending.configs))))
		return { status: 403 };

	/* one apply for one safe apply, whatever becomes of it */
	if (!io.remember({ token: record.token, applied: io.uptime() }))
		return { status: 500 };

	if (io.call('uci', 'apply', { rollback: false }, true).code != 0)
		return { status: 500 };

	/* rpcd says nothing when another apply of its own is waiting */
	const left = staged(io);

	if (!left || length(left))
		return { status: 500 };

	/* the change took effect now: only younger connections prove anything */
	io.remember({ token: record.token, applied: io.uptime() });

	return { status: 200 };
};

/* the proof, over the link: renew asks the link to connect anew */
export function confirm(token, io) {
	const record = io.managed();
	let r = { ok: false };

	if (type(token) == 'string' && record && record.token === token && record.applied != null) {
		r = io.confirm(token, record.applied, io.since());
		if (r.ok)
			io.remember(null);
	}

	return { status: 200, type: 'application/json', body: sprintf('%J', r), ...(r.again ? { renew: true } : {}) };
};
