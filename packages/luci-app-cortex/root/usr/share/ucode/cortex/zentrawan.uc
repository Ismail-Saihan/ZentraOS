// cortex.zentrawan: the rules behind Settings > Internet > Dynamic DNS and
// UPnP and the WiFi schedule: what a valid entry is, how it is written for
// the services, and how their state files and log lines are read. No file,
// UCI or process access here, so all of it is tested on the build host
// (tests/zentra-wan). Used by rpcd's zentra-wan.uc and by
// /usr/libexec/zentra-wifi-schedule.
//
// Licensed to the public under the Apache License 2.0.
'use strict';

/* ---- Dynamic DNS ---- */

export const CLOUDFLARE = 'cloudflare.com-v4';
/* the host name in the example entries the service's package ships */
export const EXAMPLE_HOST = 'yourhost.example.com';
/* web services that answer with the caller's address, for a router whose
 * own address is a private one */
export const IP_URLS = { '4': 'https://ipv4.icanhazip.com', '6': 'https://ipv6.icanhazip.com' };

const ID = /^[A-Za-z0-9_]{1,40}$/;
const HOST = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/;
/* a custom address: the updater's shell puts it in single quotes and an
 * unquoted echo, so no quotes, backslash, $, `, *, parentheses or ; */
const URL = regexp('^https?://(\\[|\\]|[A-Za-z0-9._~:/?#@!&+,=%-])+$');
const PRINT = /^[ -~]+$/;

/* a whole text against a pattern: on an older ucode ^ and $ match at every
 * line, so a text of two lines never passes */
const fits = (s, re) => type(s) == 'string' && index(s, '\n') < 0 && match(s, re) != null;

export function valid_id(s) {
	return fits(s, ID);
}

export function valid_host(s) {
	return length(s) <= 253 && fits(s, HOST);
}

/* a provider file's content -> { name, v4, v6, user, pass, script } or null
 * when it needs values this page has no field for */
export function provider(d) {
	if (type(d) != 'object' || type(d.name) != 'string') return null;

	const out = { name: d.name, v4: false, v6: false, user: false, pass: false, script: null };

	for (let k in [ 'ipv4', 'ipv6' ]) {
		const u = d[k]?.url;

		if (type(u) != 'string' || u == '') continue;
		if (match(u, /\[PARAM(ENC|OPT)\]/)) continue;
		if (!match(u, /^https?:/)) {
			/* a script of its own: it takes a user name and a password */
			out.script = u;
			out.user = out.pass = true;
		}
		if (index(u, '[USERNAME]') >= 0) out.user = true;
		if (index(u, '[PASSWORD]') >= 0) out.pass = true;
		out[k == 'ipv4' ? 'v4' : 'v6'] = true;
	}

	return out.v4 || out.v6 ? out : null;
}

/* the part of a custom address that is safe to show: no sign-in, path or query
 * (some providers put the token in the path) */
export function url_label(u) {
	const m = match(u ?? '', /^(https?:\/\/)([^\/?#]*@)?([^\/?#]*)(\/?[^?#]*)/);

	return m ? `${m[1]}${m[3]}${length(m[4]) > 1 ? '/…' : ''}` : null;
}

/*
 * Check an entry of the page and turn it into UCI options.
 * a: { provider ('' = custom), host, zone, user, pass, url, iface, family,
 *      source, enabled }; pass and url empty: keep the saved one
 * old: the saved section or null; prov: provider() of a.provider or null
 * -> { error, field } or { set: { option: value|null } }
 */
export function ddns_options(a, old, prov) {
	const bad = (field, error) => ({ field, error });
	const cf = a.provider == CLOUDFLARE;
	const custom = a.provider == '';
	const v6 = a.family == '6';
	const same = old != null && (old.service_name ?? '') == a.provider;

	if (type(a.provider) != 'string' || (!custom && !prov))
		return bad('provider', 'This provider is not available on this router.');
	if (!valid_host(a.host))
		return bad('host', 'Enter a full host name, such as home.example.com.');
	if (!(a.family in [ '4', '6' ]))
		return bad('family', 'Choose IPv4 or IPv6.');
	if (!custom && !prov[v6 ? 'v6' : 'v4'])
		return bad('family', `This provider does not take ${v6 ? 'IPv6' : 'IPv4'} addresses.`);
	if (!valid_id(a.iface))
		return bad('iface', 'Choose an Internet connection.');
	if (!(a.source in [ 'network', 'web' ]))
		return bad('source', 'Choose where the address comes from.');
	if (cf && (!valid_host(a.zone) || (a.host != a.zone && substr(a.host, -(length(a.zone) + 1)) != `.${a.zone}`)))
		return bad('zone', 'Enter the zone the host name belongs to, such as example.com.');

	for (let k in [ 'user', 'pass' ])
		if (length(a[k]) && (length(a[k]) > 512 || !fits(a[k], PRINT)))
			return bad(k, 'Use plain letters, digits and punctuation.');

	/* its script puts the token in single quotes inside a command line */
	if (cf && match(a.pass ?? '', /[^A-Za-z0-9._~+\/=-]/))
		return bad('pass', 'An API token has only letters, digits, - and _.');

	const set = {
		enabled: a.enabled ? '1' : '0', service_name: custom ? null : a.provider,
		interface: a.iface, ip_source: a.source, ip_network: a.source == 'network' ? a.iface : null,
		ip_url: a.source == 'web' ? IP_URLS[a.family] : null,
		use_ipv6: v6 ? '1' : '0', use_https: '1',
		/* the service's own log file holds whole requests, sign-in included */
		use_logfile: '0', use_syslog: '2',
		lookup_host: a.host, domain: a.host, update_script: null
	};

	if (cf) {
		set.domain = `${a.host == a.zone ? '' : substr(a.host, 0, length(a.host) - length(a.zone) - 1)}@${a.zone}`;
		set.username = 'Bearer';
	}
	else {
		set.username = length(a.user) ? a.user : null;
		if (!custom && prov.user && !length(a.user))
			return bad('user', 'Enter the user name.');
	}

	if (length(a.pass))
		set.password = a.pass;
	else if (!same || !length(old?.password)) {
		if (cf || (!custom && prov.pass))
			return bad('pass', cf ? 'Enter the API token.' : 'Enter the password or token.');
		set.password = null;
	}

	if (custom) {
		const u = length(a.url) ? a.url : same ? old.update_url : null;

		if (!length(u))
			return bad('url', 'Enter the update address of your provider.');
		if (length(u) > 1024 || !fits(u, URL))
			return bad('url', 'Enter an address that starts with https:// and has no spaces or quotes.');
		if (index(u, '[IP]') < 0 && index(u, '[DOMAIN]') < 0)
			return bad('url', 'The address needs [IP] or [DOMAIN] where the router fills them in.');
		if (index(u, '[USERNAME]') >= 0 && !length(a.user))
			return bad('user', 'The address uses [USERNAME]: enter the user name.');
		if (index(u, '[PASSWORD]') >= 0 && !length(a.pass) && !(same && length(old.password)))
			return bad('pass', 'The address uses [PASSWORD]: enter the password.');
		set.update_url = u;
	}
	else
		set.update_url = null;

	return { set };
}

/*
 * The newest problem of entry id in the system log (logread -t lines), as
 * { time, text } or null. Only the kind of problem leaves this function,
 * never the log line.
 */
const PROBLEMS = [
	[ /not accepted by DDNS Provider/, 'The provider refused the update. Check the host name and the sign-in.' ],
	[ /No or private or invalid IP/, 'The connection has no public address. Choose "Ask a web service" as the address source.' ],
	[ /No update send/, 'There was no address to send.' ],
	[ /(cURL|Wget|uclient-fetch) Error|Transfer failed/, 'The provider could not be reached.' ],
	[ /registered\/public IP|nslookup|drill|hostip|DNS/, 'The host name could not be looked up. Check that it exists at the provider.' ],
	[ /Failed to detect IP|detect.*IP/, 'The router could not find out its own address.' ],
	[ /certificate/, 'The provider\'s certificate could not be checked.' ],
	[ /missing|Missing|not configured|not found|No update_url/, 'The entry is not complete.' ]
];

export function ddns_problem(log, id) {
	let out = null;

	for (let l in split(log ?? '', '\n')) {
		const m = match(l, /\[([0-9]+)\.[0-9]+\] [a-z]+\.(emerg|alert|crit|err|warn)[a-z]* ddns-scripts\[[0-9]+\]: ([A-Za-z0-9_]+): (.*)$/);

		if (!m || m[3] != id) continue;

		/* "retry 1/0 in 60 seconds" and the exit line follow the real one */
		const p = filter(PROBLEMS, (x) => match(m[4], x[0]))[0];

		if (p) out = { time: +m[1], text: p[1] };
		else if (!out) out = { time: +m[1], text: 'The update failed.' };
	}

	return out;
}

/* a time the updater keeps as router uptime -> Unix time, or null */
export function from_uptime(v, up, now) {
	const n = match(trim(v ?? ''), /^[0-9]+$/) ? +trim(v) : null;

	return n == null || n <= 0 ? null : now - up + n;
}

/* ---- UPnP ---- */

/* the daemon's lease file -> [ { proto, port, address, int_port, expires, name } ] */
export function leases(text) {
	const out = [];

	for (let l in split(text ?? '', '\n')) {
		const m = match(l, /^(TCP|UDP):([0-9]{1,5}):([0-9.]{7,15}):([0-9]{1,5}):([0-9]+):(.*)$/);

		if (m)
			push(out, { proto: m[1], port: +m[2], address: m[3], int_port: +m[4], expires: +m[5] || null, name: substr(m[6], 0, 64) });
	}

	return out;
}

/* the lease file without the mapping of proto/port; found: it was there */
export function drop_lease(text, proto, port) {
	const keep = [];
	let gone = null;

	for (let l in split(text ?? '', '\n')) {
		if (l == '') continue;
		if (index(l, `${proto}:${port}:`) == 0) gone = split(l, ':')[2];
		else push(keep, l);
	}

	return { text: length(keep) ? join('\n', keep) + '\n' : '', address: gone, found: gone != null };
}

/* ---- WiFi schedule ---- */

/* 'HH:MM' -> minutes, or null */
export function minutes(t) {
	const m = match(t ?? '', /^([01][0-9]|2[0-3]):([0-5][0-9])$/);

	return m ? +m[1] * 60 + +m[2] : null;
}

/*
 * Is the WiFi off by schedule s now? s: { enabled, days: [ '0'..'6' ],
 * off, on }; days are the days the off time falls on (0: Sunday), so a
 * night that ends the next morning belongs to the evening's day.
 */
export function wifi_off(s, day, mins) {
	const a = minutes(s?.off), b = minutes(s?.on);
	const has = (d) => ('' + d) in (type(s.days) == 'array' ? s.days : split(s.days ?? '', ' '));

	if (s?.enabled != '1' || a == null || b == null || a == b) return false;
	if (a < b) return has(day) && mins >= a && mins < b;

	return (has(day) && mins >= a) || (has((day + 6) % 7) && mins < b);
}

/* the crontab lines that look at the schedule at its two times, or nulls */
export function wifi_cron(s, cmd) {
	const line = (t) => `${t % 60} ${int(t / 60)} * * * ${cmd}`;
	const a = minutes(s?.off), b = minutes(s?.on);

	return s?.enabled != '1' || a == null || b == null || a == b ? { off: null, on: null } : { off: line(a), on: line(b) };
}
