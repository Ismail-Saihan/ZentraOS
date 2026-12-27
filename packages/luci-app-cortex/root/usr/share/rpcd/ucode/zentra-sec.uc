// rpcd ucode plugin: object "zentra.sec", the router side of Settings >
// Policy Engine and CyberSecure.
//
//   ports          -> { ports: [ { proto, port, name } ] } the router listens on
//   routes         -> { route4, route6, rule4, rule6, multiwan }: the kernel's
//                     tables as text; multiwan: the rules and tables it owns
//   threat         -> { status, count, feeds, last, busy, report, search, schedule }
//   threat_lists   -> { allow, block, countries, feeds }
//   threat_lists_set { allow, block }  -> { ok } | { error, list, line }
//   threat_action  { action }          reload | report
//   threat_search  { ip }              the answer comes in threat's search
//
// Long jobs run detached: rpcd answers one call at a time. Nothing from a
// caller goes into a command line; arguments are passed as a list.
// Licensed to the public under the Apache License 2.0.
'use strict';

import { readfile, writefile, rename, unlink, access, popen } from 'fs';
import * as sec from 'cortex.sec';

const BANIP = '/etc/init.d/banip';
const RUN = '/var/run/banIP';
const LISTS = { allow: '/etc/banip/banip.allowlist', block: '/etc/banip/banip.blocklist' };
const REPORT = '/tmp/banIP-report/ban_report.jsn';

/* another package's module, if it is installed (a plain import would keep
   this plugin from loading without it) */
function optional(code) {
	try { return loadstring(code)(); }
	catch (e) { return null; }
}

function out(cmd) {
	const p = popen(cmd);
	const t = p?.read('all');

	return p?.close() == 0 ? t : null;
}

function parse(text) {
	try { return json(text); }
	catch (e) { return null; }
}

/* run a program detached, with its arguments as they are */
function detach(argv) {
	return system([ '/bin/sh', '-c', '"$0" "$@" </dev/null >/dev/null 2>&1 &', ...argv ]) == 0;
}

/* a run is loading lists: its lock, unless the process behind it is gone */
function busy() {
	const pid = trim(readfile(`${RUN}/banIP.pid`) ?? '');

	return !!access(`${RUN}/banIP.lock`) && !!match(pid, /^[0-9]+$/) && !!access(`/proc/${pid}`);
}

/* the last report, trimmed to what the page shows */
function report() {
	if (trim(readfile(`${RUN}/banIP.report`) ?? '') != '1') return null;

	let r = parse(readfile(REPORT) ?? '');

	if (type(r) == 'array') r = r[0];
	if (type(r) != 'object') return null;

	const sets = [];

	for (let name, s in r.sets ?? {})
		push(sets, { name, count: +s.cnt_elements || 0, in: +s.cnt_inbound || 0, out: +s.cnt_outbound || 0,
			hits: slice(type(s.set_elements) == 'array' ? s.set_elements : [], 0, 20) });

	return { time: r.timestamp, sets, syn: +r.sum_synflood || 0, udp: +r.sum_udpflood || 0, icmp: +r.sum_icmpflood || 0,
		invalid: (+r.sum_ctinvalid || 0) + (+r.sum_tcpinvalid || 0) };
}

/* the answer of the last search: { ip, sets } or null while it runs */
function search() {
	const t = readfile(`${RUN}/banIP.search`);

	if (t == null) return null;

	const sets = [];

	for (let l in split(t, '\n')) {
		const m = match(l, /found in Set '([A-Za-z0-9_.]+)'/);

		if (m) push(sets, m[1]);
	}

	return { ip: match(t, /IP '([0-9A-Fa-f:.\/]+)'/)?.[1], sets };
}

const methods = {
	ports: {
		call: function() {
			const ports = [];

			for (let p in [ 'tcp', 'udp' ]) {
				const seen = {};

				for (let six in [ '', '6' ])
					for (let l in sec.listeners(p, readfile(`/proc/net/${p}${six}`)))
						if (!seen[l.port]) {
							seen[l.port] = true;
							push(ports, l);
						}
			}

			return { ports };
		}
	},

	routes: {
		call: function() {
			return {
				route4: out('/sbin/ip -4 route show table all 2>/dev/null'),
				route6: out('/sbin/ip -6 route show table all 2>/dev/null'),
				rule4: out('/sbin/ip -4 rule show 2>/dev/null'),
				rule6: out('/sbin/ip -6 rule show 2>/dev/null'),
				multiwan: optional("import { RULE_PRIO, RULE_SPAN, TABLE0, MAX_WANS } from 'cortex.multiwan'; return { prio: RULE_PRIO, span: RULE_SPAN, table: TABLE0, wans: MAX_WANS };")
			};
		}
	},

	threat: {
		call: function() {
			const rt = parse(readfile(`${RUN}/banIP.runtime.json`) ?? '');

			return {
				status: rt?.status ?? '',
				count: replace(split(rt?.element_count ?? '', ' (')[0], / /g, ''),
				feeds: rt?.active_feeds ?? [],
				last: match(rt?.last_run ?? '', /date \/ time: ([0-9: -]+),/)?.[1] ?? '',
				busy: busy(),
				report: report(),
				search: search(),
				schedule: sec.cron_parse(readfile('/etc/crontabs/root'))
			};
		}
	},

	threat_lists: {
		call: function() {
			return {
				allow: readfile(LISTS.allow) ?? '',
				block: readfile(LISTS.block) ?? '',
				countries: sec.countries(readfile('/etc/banip/banip.countries')),
				feeds: sec.feeds(parse(readfile('/etc/banip/banip.feeds') ?? ''))
			};
		}
	},

	threat_lists_set: {
		args: { allow: '', block: '' },
		call: function(req) {
			const texts = {};

			/* both are checked before either is written */
			for (let k in LISTS) {
				if (req.args?.[k] == null) continue;

				const r = sec.check_list(req.args[k]);

				if (r.error) return { error: r.error, list: k, line: r.line };
				texts[k] = r.text;
			}

			for (let k, t in texts) {
				const tmp = `${LISTS[k]}.new`;

				if (writefile(tmp, t) == null || !rename(tmp, LISTS[k])) {
					unlink(tmp);
					return { error: 'write', list: k };
				}
			}

			return { ok: true };
		}
	},

	threat_action: {
		args: { action: '' },
		call: function(req) {
			const a = req.args?.action;

			if (!(a in [ 'reload', 'report' ])) return { error: 'action' };
			if (!access(BANIP, 'x')) return { error: 'missing' };
			if (a == 'reload' && busy()) return { error: 'busy' };

			if (a == 'report') {
				unlink(`${RUN}/banIP.report`);
				return { ok: detach([ BANIP, 'report', 'gen' ]) };
			}

			return { ok: detach([ BANIP, 'reload' ]) };
		}
	},

	threat_search: {
		args: { ip: '' },
		call: function(req) {
			const ip = req.args?.ip;

			if (type(ip) != 'string' || index(ip, '/') >= 0 || !sec.is_ip(ip)) return { error: 'address' };
			if (busy()) return { error: 'busy' };

			unlink(`${RUN}/banIP.search`);

			return { ok: detach([ BANIP, 'search', ip ]) };
		}
	}
};

return { 'zentra.sec': methods };
