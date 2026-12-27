// rpcd ucode plugin: object "zentra.system", the router side of the pages
// under Settings > System. Input is checked by zentra.system; a refusal is
// { error: code }, which cortex/system.js turns into a sentence.
//
//   status        -> { cert, keys, free, image_max, dns_types, ping_max }
//   services      -> { services: [ { name, keep, once, used, enabled, running } ] }
//   tasks         -> { tasks: [ parse_task() ], presets: [ id ] }
//   ssh_keys      -> { keys: [ { type, bits, name, options, data } ] }
//   processes     -> { processes: [ [ pid, user, cpu %, memory %, command ] ] }
//   connections   -> { total, talkers, list }
//   job           { id, offset } -> { out, next, done, code }
//   ssh_key_add   { key }, ssh_key_remove { data } -> { ok }
//   task_check    { on, when, task, command, name } -> { ok }: may this task be saved?
//   diag_start    { tool, host, family, count, type, server, wan } -> { id }
//   diag_stop     { id }
//   service       { name, action }, new_cert -> { id }
//   image_check, image_flash { sha256, keep }, backup_check,
//   backup_restore { sha256 }, factory_reset { confirm } -> { id }
//   discard       { kind } -> { ok }
//
// Longer work runs as a job (zentra-job): the page reads it with job.
// Licensed to the public under the Apache License 2.0.
'use strict';

import * as fs from 'fs';
import { cursor } from 'uci';
import { connect } from 'ubus';
import { init_enabled, process_list, conntrack_list } from 'luci.sys';
import { CRONTAB } from 'cortex.common';
import { busy, unconfirmed } from 'zentra.update';
import { UPLOAD, HELD, JOBS, SERVICES, TASKS, DIAG_LIMIT, DNS_TYPES, PING_MAX, is_net, job_ok, service_problem, service_used, diag_argv, connections,
	flash_size, parse_key, key_problem, key_drop, parse_task, task_line } from 'zentra.system';

const KEYS = '/etc/dropbear/authorized_keys';
const HELPER = '/usr/libexec/zentra-system';
const RUNNER = '/usr/libexec/zentra-job';

/* nothing else is changed while an update is being installed */
const unlessUpdating = (fn) => (req) => busy() ? { error: 'updating' } : fn(req);
/* nor is the system restarted while a change can still be taken back */
const unlessOnTrial = (fn) => unlessUpdating((req) => unconfirmed() ? { error: 'pending' } : fn(req));

function start(kind, limit, argv) {
	const rnd = fs.open('/dev/urandom', 'r');
	const id = `${kind}-${hexenc(rnd.read(4))}`;

	rnd.close();

	/* files of jobs nobody reads any more */
	for (let f in fs.lsdir(JOBS) ?? [])
		if (match(f, /^(diag|sys)-/) && time() - (fs.stat(`${JOBS}/${f}`)?.mtime ?? 0) > 900)
			fs.unlink(`${JOBS}/${f}`);

	return system([ RUNNER, 'run', id, `${limit}`, ...argv ]) == 0 ? { id } : { error: 'failed' };
}

/* a write that is there in full or not at all */
function replace_file(path, text, mode) {
	const tmp = `${path}.new`;

	if (fs.writefile(tmp, text) == null || !fs.chmod(tmp, mode) || !fs.rename(tmp, path)) {
		fs.unlink(tmp);
		return { error: 'write' };
	}

	return { ok: true };
}

const read_keys = () => filter(map(split(fs.readfile(KEYS) ?? '', '\n'), parse_key), (k) => k);

const methods = {
	status: {
		call: function() {
			const own = '/etc/uhttpd.crt';
			const path = cursor().get('uhttpd', 'main', 'cert') ?? own;

			return {
				cert: { own: path == own, made: fs.stat(path)?.mtime },
				keys: length(read_keys()),
				free: +match(fs.readfile('/proc/meminfo') ?? '', /MemAvailable: +([0-9]+)/)?.[1] * 1024,
				image_max: flash_size(fs.readfile),
				dns_types: DNS_TYPES,
				ping_max: PING_MAX
			};
		}
	},

	services: {
		call: function() {
			const live = connect()?.call('service', 'list', {}) ?? {}, uci = cursor();

			return {
				services: map(filter(SERVICES, (s) => fs.access(`/etc/init.d/${s.name}`, 'x')), (s) => ({
					...s,
					used: service_used(s, uci),
					enabled: !!init_enabled(s.name),
					running: length(filter(values(live[s.name]?.instances ?? {}), (i) => i.running)) > 0
				}))
			};
		}
	},

	service: {
		args: { name: '', action: '' },
		call: function(req) {
			const why = service_problem(req.args.name, req.args.action);

			return why ? { error: why } : start('sys', 60, [ HELPER, 'service', req.args.name, req.args.action ]);
		}
	},

	tasks: {
		call: function() {
			const lines = split(fs.readfile(CRONTAB) ?? '', '\n');

			return { tasks: map(filter(lines, (l) => trim(l) != ''), (l) => parse_task(l)), presets: keys(TASKS) };
		}
	},

	/* the list itself is the config cortex-tasks; /etc/init.d/cortex-tasks writes the crontab */
	task_check: {
		args: { on: true, when: '', task: '', command: '', name: '' },
		call: function(req) {
			const l = task_line(req.args);

			return l.error ? l : { ok: true };
		}
	},

	ssh_keys: {
		call: () => ({ keys: read_keys() })
	},

	ssh_key_add: {
		args: { key: '' },
		call: function(req) {
			const text = fs.readfile(KEYS) ?? '';
			const key = trim(req.args.key ?? '');
			const why = key_problem(key, text);

			if (why)
				return { error: why };

			fs.mkdir('/etc/dropbear', 0700);

			return replace_file(KEYS, `${length(text) ? rtrim(text, '\n') + '\n' : ''}${key}\n`, 0600);
		}
	},

	ssh_key_remove: {
		args: { data: '' },
		call: function(req) {
			const text = fs.readfile(KEYS) ?? '';
			const left = req.args.data ? key_drop(text, req.args.data) : text;

			return left == text ? { error: 'gone' } : replace_file(KEYS, left, 0600);
		}
	},

	new_cert: {
		call: () => start('sys', 60, [ HELPER, 'new-cert' ])
	},

	diag_start: {
		args: { tool: '', host: '', family: 0, count: 5, type: '', server: '', wan: '' },
		call: function(req) {
			const o = { ...req.args, type: req.args.type || 'A' };
			let dev = null;

			if (o.wan) {
				if (!is_net(o.wan))
					return { error: 'wan' };

				const st = connect()?.call(`network.interface.${o.wan}`, 'status', {});

				dev = st?.up ? st.l3_device : null;
				if (!dev)
					return { error: 'down' };

				/* a lookup is sent to that connection's own DNS server */
				o.server ||= st['dns-server']?.[0];
			}

			const c = diag_argv(o, dev);

			if (c.error)
				return c;
			if (length(filter(fs.lsdir(JOBS) ?? [], (f) => match(f, /^diag-.*\.pid$/))) >= 4)
				return { error: 'many' };

			return start('diag', DIAG_LIMIT, c.argv);
		}
	},

	diag_stop: {
		args: { id: '' },
		call: function(req) {
			if (!job_ok(req.args.id) || index(req.args.id, 'diag-') != 0)
				return { error: 'gone' };

			system([ RUNNER, 'stop', req.args.id ]);

			return { ok: true };
		}
	},

	job: {
		args: { id: '', offset: 0 },
		call: function(req) {
			if (!job_ok(req.args.id))
				return { error: 'gone' };

			/* before the output: what comes in between is read next time */
			const rc = fs.readfile(`${JOBS}/${req.args.id}.rc`);
			const f = fs.open(`${JOBS}/${req.args.id}.out`, 'r');

			if (!f)
				return { error: 'gone' };

			const at = max(0, int(req.args.offset) || 0);

			f.seek(at);

			const out = f.read(32768) ?? '';

			f.close();

			return { out, next: at + length(out), done: rc != null && length(out) < 32768, code: rc != null ? +trim(rc) : null };
		}
	},

	processes: {
		call: () => ({ processes: map(process_list(), (p) => [ +p.PID, p.USER, +rtrim(p['%CPU'], '%'), +rtrim(p['%MEM'], '%'), p.COMMAND ]) })
	},

	connections: {
		call: () => connections(conntrack_list(), 500)
	},

	image_check: {
		call: unlessUpdating(() => start('sys', 120, [ HELPER, 'check-image' ]))
	},

	image_flash: {
		args: { sha256: '', keep: true },
		call: unlessOnTrial((req) => start('sys', 300, [ HELPER, 'flash', `${req.args.sha256}`, req.args.keep === false ? 'clean' : 'keep' ]))
	},

	backup_check: {
		call: () => start('sys', 60, [ HELPER, 'check-backup' ])
	},

	backup_restore: {
		args: { sha256: '' },
		call: unlessOnTrial((req) => start('sys', 120, [ HELPER, 'restore', `${req.args.sha256}` ]))
	},

	factory_reset: {
		args: { confirm: '' },
		call: unlessUpdating((req) => req.args.confirm === 'RESET' ? start('sys', 120, [ HELPER, 'reset' ]) : { error: 'confirm' })
	},

	discard: {
		args: { kind: '' },
		call: unlessUpdating((req) => {
			const kind = req.args.kind;

			if (!(kind in [ 'image', 'backup' ]))
				return { error: 'kind' };

			for (let f in [ UPLOAD[kind], HELD[kind], `${JOBS}/${kind}.json` ])
				fs.unlink(f);

			return { ok: true };
		})
	}
};

return { 'zentra.system': methods };
