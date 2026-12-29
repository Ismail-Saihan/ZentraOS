// Zentra Lifeline: when the main internet is down, join a saved WiFi network
// (a phone's hotspot or another WiFi) and use it until the main one is back.
// The decisions only, without the router: /usr/sbin/zentra-lifeline does what
// step() says. When it switches:
//   to the backup   the cable is out (LINK_ROUNDS looks) or nothing answers
//                   (DOWN_ROUNDS pings); the first saved network in range
//   back            the main internet has answered without a break for
//                   BACK_AFTER; if it fails again within FLAP_WINDOW of that,
//                   the next wait doubles, up to BACK_MAX
//   away from a     it reached its data limit, or was gone for LOST_AFTER; one
//   backup          that cannot be joined is left alone for RETRY_AFTER Licensed to the public under the Apache License 2.0.
'use strict';

export const RUN_DIR = '/var/run/zentra-lifeline';
export const USAGE_FILE = '/etc/zentra/lifeline-usage.json';
/* the station's wifi-iface, its network and its routing */
export const STA_SECTION = 'zll_sta';
export const NET = 'lifeline';
export const RULE_PRIO = 30000;
export const TABLE = 900;

/* seconds */
export const ROUND = 2, PING_EVERY = 3, SCAN_EVERY = 8, SCAN_SLOW = 30, SCAN_FAST_FOR = 120, CONNECT_WAIT = 45, LOST_AFTER = 30, BACK_AFTER = 60, BACK_MAX = 300, FLAP_WINDOW = 300, RETRY_AFTER = 300;
/* rounds of pings without any answer before the main internet counts as down,
   and looks without any link at all (cable out) */
export const DOWN_ROUNDS = 4, LINK_ROUNDS = 2;
export const MAX_NETWORKS = 8;
export const WARN_PCT = 80;

const ENC = /^(none|owe|psk2|psk-mixed|psk|sae|sae-mixed)$/;
/* not ^...$: an older ucode lets those match at each line */
const CONTROL = /[[:cntrl:]]/;

export function valid_ssid(v) { return type(v) == 'string' && length(v) >= 1 && length(v) <= 32 && !match(v, CONTROL); }
export function valid_key(v, enc) {
	if (enc == 'none' || enc == 'owe')
		return true;
	return type(v) == 'string' && !match(v, CONTROL) &&
		((length(v) >= 8 && length(v) <= 63) || match(v, /^[0-9a-fA-F]{64}$/) != null);
}

/* sections of /etc/config/zentra-lifeline -> { enabled, networks }, in order of preference */
export function parse(main, sections) {
	const networks = [];

	for (let s in sections) {
		const enc = match(s.encryption ?? '', ENC) ? s.encryption : 'psk2';
		const limit = match(`${s.limit_mb ?? ''}`, /^[1-9][0-9]{0,6}$/) ? +s.limit_mb : 0;

		if (length(networks) < MAX_NETWORKS && valid_ssid(s.ssid) && valid_key(s.key, enc))
			push(networks, { id: s['.name'], ssid: s.ssid, key: s.key ?? null, encryption: enc,
				limit, period: s.period == 'day' ? 'day' : 'month' });
	}

	return { enabled: main?.enabled == '1', networks };
};

/* the encryption to join with, from an iwinfo scan entry; null: not supported */
export function encryption_of(e) {
	const auth = e?.authentication ?? [], wpa = e?.wpa ?? [];

	if (!e?.enabled)
		return 'none';
	if (e.wep || '802.1x' in auth)
		return null;
	if ('owe' in auth)
		return 'owe';
	if ('sae' in auth)
		return 'psk' in auth ? 'sae-mixed' : 'sae';
	if ('psk' in auth)
		return 1 in wpa ? (length(filter(wpa, (v) => v > 1)) ? 'psk-mixed' : 'psk') : 'psk2';

	return null;
};

/* "2026-12-29" or "2026-12" from a localtime() */
export function period_key(period, t) {
	const m = sprintf('%04d-%02d', t.year, t.mon);

	return period == 'day' ? sprintf('%s-%02d', m, t.mday) : m;
};

/* usage: { ssid: { key, bytes, anyway } }; a new period starts at zero */
export function used(usage, net, t) {
	const u = usage[net.ssid], key = period_key(net.period, t);

	return u?.key == key ? u : { key, bytes: 0, anyway: false };
};

export function over_limit(usage, net, t) {
	const u = used(usage, net, t);

	return net.limit > 0 && !u.anyway && u.bytes >= net.limit * 1000000;
};

export function start_state() {
	return { phase: 'off', fails: 0, unlinked: 0, down: false, ok_since: null, since: 0, scanned: -SCAN_EVERY,
		returned: null, wait: BACK_AFTER, net: null, radio: null, encryption: null, manual: false, held: false, lost_since: null, failed: {}, error: null };
};

/* one look at the main internet: did a ping answer, and is there a link at all
   (link false: no main connection is up, so there is nothing to ping) */
export function ping_result(state, ok, now, link) {
	const s = { ...state };

	s.unlinked = link === false ? (s.unlinked ?? 0) + 1 : 0;
	if (ok) {
		s.fails = 0;
		s.ok_since ??= now;
		if (s.down && now - s.ok_since >= (s.wait ?? BACK_AFTER)) {
			s.down = false;
			s.returned = now;
		}
	}
	else {
		s.ok_since = null;
		if (++s.fails >= DOWN_ROUNDS || s.unlinked >= LINK_ROUNDS) {
			/* down again soon after coming back: an unsteady line, ask more of it */
			if (!s.down)
				s.wait = s.returned != null && now - s.returned < FLAP_WINDOW ? min((s.wait ?? BACK_AFTER) * 2, BACK_MAX) : BACK_AFTER;
			s.down = true;
		}
	}
	if (!s.down)
		s.held = false;

	return s;
};

/* the best saved network in range: the first saved one that was seen, on its
   strongest radio. seen: [ { ssid, radio, signal, encryption } ] */
export function pick(cfg, seen, state, usage, now, t, wanted) {
	for (let n in cfg.networks) {
		if (wanted && n.id != wanted)
			continue;
		if (over_limit(usage, n, t))
			continue;
		if (!wanted && now < (state.failed[n.ssid] ?? 0))
			continue;

		let best = null;

		for (let x in seen)
			if (x.ssid == n.ssid && x.encryption && (!best || (x.signal ?? -999) > (best.signal ?? -999)))
				best = x;
		if (best)
			return { net: n, radio: best.radio, encryption: best.encryption };
	}

	return null;
};

/*
 * One round. state: start_state() and what came out of the rounds before;
 * o: { now, t (localtime), usage, associated, address, seen: the scan just
 * made or null, command: { op: connect | disconnect, id } | null }
 * -> { state, actions: [ 'scan' | 'sta_up' | 'sta_down' | 'route_on' | 'route_off' ] }
 */
export function step(cfg, state, o) {
	const s = { ...state, failed: { ...state.failed } };
	const actions = [];
	const now = o.now;
	const cur = () => filter(cfg.networks, (n) => n.id == s.net)[0];
	const enter = (phase) => { s.phase = phase; s.since = now; };
	const leave = (phase) => {
		if (s.phase == 'active')
			push(actions, 'route_off');
		if (s.phase == 'active' || s.phase == 'connecting')
			push(actions, 'sta_down');
		s.net = s.radio = s.encryption = null;
		s.manual = false;
		s.lost_since = null;
		enter(phase);
	};

	if (!cfg.enabled || !length(cfg.networks)) {
		if (s.phase != 'off')
			leave('off');
		s.error = null;
		return { state: s, actions };
	}

	const cmd = o.command;
	let wanted = null;

	if (cmd?.op == 'disconnect') {
		s.held = s.down;
		s.error = null;
		leave('standby');
	}
	else if (cmd?.op == 'connect') {
		const n = filter(cfg.networks, (x) => x.id == cmd.id)[0] ?? cfg.networks[0];

		leave('searching');
		s.manual = true;
		s.held = false;
		s.net = n.id;
		s.error = null;
		s.scanned = -SCAN_EVERY;
		delete s.failed[n.ssid];
	}

	if (s.manual && s.phase == 'searching')
		wanted = s.net;

	/* the connection in use, or being made, was taken out of the settings */
	if ((s.phase == 'active' || s.phase == 'connecting') && !cur())
		leave('standby');

	const need = s.manual || (s.down && !s.held);

	switch (s.phase) {
	case 'off':
		enter('standby');
	case 'standby':
	case 'limit':
	case 'searching':
		if (!need) {
			if (s.phase != 'standby')
				enter('standby');
			break;
		}
		if (length(cfg.networks) && !length(filter(cfg.networks, (n) => !over_limit(o.usage, n, o.t))) && !s.manual) {
			if (s.phase != 'limit')
				enter('limit');
			break;
		}
		if (s.phase != 'searching') {
			enter('searching');
			/* look at once, not after the pause of an earlier search */
			s.scanned = now - SCAN_SLOW;
		}
		if (o.seen) {
			const found = pick(cfg, o.seen, s, o.usage, now, o.t, wanted);

			if (found) {
				s.net = found.net.id;
				s.radio = found.radio;
				s.encryption = found.encryption;
				push(actions, 'sta_up');
				enter('connecting');
			}
			else if (s.manual) {
				s.manual = false;
				s.net = null;
				s.error = 'not_found';
				enter('standby');
			}
		}
		/* often at first, then rarely: each search briefly slows the router's WiFi */
		else if (now - s.scanned >= (s.manual || now - s.since < SCAN_FAST_FOR ? SCAN_EVERY : SCAN_SLOW)) {
			s.scanned = now;
			push(actions, 'scan');
		}
		break;

	case 'connecting':
		if (o.associated && o.address) {
			push(actions, 'route_on');
			s.error = null;
			enter('active');
		}
		else if (now - s.since >= CONNECT_WAIT) {
			const n = cur();

			s.failed[n.ssid] = now + RETRY_AFTER;
			s.error = o.associated ? 'no_address' : 'no_join';
			leave(s.down ? 'searching' : 'standby');
		}
		break;

	case 'active':
		if (over_limit(o.usage, cur(), o.t)) {
			s.error = null;
			leave('limit');
			break;
		}
		if (!o.associated || !o.address)
			s.lost_since ??= now;
		else
			s.lost_since = null;
		if (s.lost_since != null && now - s.lost_since >= LOST_AFTER) {
			s.error = 'lost';
			leave(s.down ? 'searching' : 'standby');
		}
		else if (!s.down && !s.manual)
			leave('standby');
		break;
	}

	return { state: s, actions };
};
