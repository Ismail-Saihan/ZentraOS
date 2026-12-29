// What the ZentraOS Cloud may ask this router, and nothing else. View: the
// router's own pages, the files under /luci-static, and the calls those pages
// make to read. Manage (the router's setting and the relay's mark, both): the
// few changes of manage.uc besides. Whatever is not listed is never made, a
// listed call gets only the listed arguments, and every answer passes redact.uc.
'use strict';

import * as redact from 'zentra.redact';
import * as manage from 'zentra.manage';

export const VIEW_ONLY = 'View only from the cloud';
/* what stands for the session in the pages: the real one stays here */
export const SESSION_STAND_IN = 'c10dc10dc10dc10dc10dc10dc10dc10d';
export const TOKEN_STAND_IN = 'view';

const EXEC_MAX = 256 * 1024;

/* One line of text. Every check below begins with it: an older ucode lets ^ and $
   match at each line, and what passes a check may reach a shell. */
const plain = manage.plain;

/* argument rules; an argument without its own rule is dropped */
const WORD = /^[A-Za-z0-9_.-]{1,64}$/;
const MACADDR = /^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/;
const word = (v) => plain(v) && match(v, WORD) != null;
const num = (v) => type(v) == 'int' && v >= 0 && v <= 1000000000;
const bool = (v) => type(v) == 'bool';
const str = (v) => plain(v) && length(v) <= 128;
const words = (v) => type(v) == 'array' && length(v) <= 64 && !length(filter(v, (e) => !word(e)));

/* 'object method' -> { argument: rule } */
export const READ = {
	'system board': {}, 'system info': {},
	'network.interface dump': {}, 'network.device status': { name: word }, 'network.wireless status': {},
	'iwinfo info': { device: word }, 'iwinfo assoclist': { device: word }, 'iwinfo freqlist': { device: word },
	'iwinfo txpowerlist': { device: word }, 'iwinfo countrylist': { device: word },
	'luci getBuiltinEthernetPorts': {}, 'luci getTimezones': {}, 'luci getFeatures': {},
	'luci-rpc getNetworkDevices': {}, 'luci-rpc getWirelessDevices': {}, 'luci-rpc getHostHints': {}, 'luci-rpc getDHCPLeases': {},
	'luci.wireguard getWgInstances': {}, 'luci.adblock-fast getInitStatus': { name: word },
	'service list': { name: word },
	'uci get': {}, 'uci changes': {},
	'file read': {}, 'file list': {}, 'file exec': {},
	'cortex.live sample': {}, 'cortex.health status': {}, 'cortex.hw offload': {},
	'cortex.isp status': {}, 'cortex.isp wans': { interfaces: words },
	'cortex.clientid list': {}, 'cortex.clientid get_settings': {},
	'cortex.clientid history': { mac: (v) => plain(v) && match(v, MACADDR) != null, range: word },
	'cortex.clientid search_devices': { q: str, category: str, limit: num },
	'cortex.latency status': {}, 'cortex.latency history': { target: word, range: word }, 'cortex.latency icons': { targets: words },
	'cortex.multiwan status': {}, 'cortex.setup status': {},
	'cortex.speedtest status': {}, 'cortex.speedtest get_schedule': {}, 'cortex.speedtest history': { limit: num },
	'cortex.chanai status': { radio: word }, 'cortex.chanai get_settings': {},
	'cortex.chanai history': { range: word, radio: word, limit: num },
	'zentra.net status': {},
	'zentra.sec ports': {}, 'zentra.sec routes': {}, 'zentra.sec threat': {}, 'zentra.sec threat_lists': {},
	'zentra.system status': {}, 'zentra.system services': {}, 'zentra.system tasks': {}, 'zentra.system ssh_keys': {},
	'zentra.system processes': {}, 'zentra.system connections': {}, 'zentra.system job': { id: word, offset: num },
	'zentra.update status': {}, 'zentra.vpn status': {},
	'zentra.wan ddns_status': {}, 'zentra.wan upnp_status': {}
};

/* the settings the pages load */
const CONFIGS = [ 'adblock-fast', 'banip', 'cortex', 'cortex-chanai', 'cortex-latency', 'cortex-led', 'cortex-limit',
	'cortex-multiwan', 'cortex-speedtest', 'cortex-tasks', 'ddns', 'dhcp', 'dropbear', 'firewall', 'https-dns-proxy',
	'luci', 'network', 'nlbwmon', 'sqm', 'system', 'uhttpd', 'upnpd', 'wireless', 'zentra-update' ];

const FILE_READ = [
	/^\/proc\/stat$/, /^\/usr\/share\/nlbwmon\/protocols$/, /^\/sys\/devices\/system\/cpu\/online$/,
	/^\/sys\/class\/net\/[A-Za-z0-9_-]+\/brforward$/, /^\/sys\/class\/net\/[A-Za-z0-9_-]+\/brif\/[A-Za-z0-9_-]+\/port_no$/,
	/^(\/var|\/tmp)\/run\/banIP\/banIP\.runtime\.json$/
];
const FILE_LIST = [ /^\/sys\/class\/net\/[A-Za-z0-9_-]+\/brif$/, /^\/www\/luci-static\/resources\/preload$/ ];

/* the commands the pages run to show something: [ command, arguments ] */
export function readCommand(command, params) {
	if (!plain(command))
		return false;

	params ??= [];
	if (type(params) != 'array' || length(filter(params, (p) => !plain(p))))
		return false;

	const line = join(' ', params);

	switch (command) {
	case '/usr/sbin/cortex-present':
	case '/sbin/logread':
		return !length(params);
	case '/bin/dmesg':
		return line == '-r';
	case '/usr/sbin/nlbw':
		return line == '-c json -g mac';
	case '/sbin/ip':
		return line == '-4 route show table all' || line == '-6 route show table all';
	case '/usr/libexec/zentra-traffic':
		return line == 'periods' ||
			match(line, /^download( -t [0-9]{4}-[0-9]{2}-[0-9]{2})?( -g [a-z0-9_,]+)?( -o -?[a-z0-9_,]+)?$/) != null;
	case '/usr/bin/rrdtool':
		return index(line, '..') < 0 &&
			match(line, /^fetch \/tmp\/rrd\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.rrd (AVERAGE|MAX) -s -[0-9]+[smhdwy]? -r [0-9]+$/) != null &&
			length(params) == 7;
	}

	return false;
};

/* cgi-exec's one line: words apart by spaces, a backslash keeps the next one */
export function splitCommand(line) {
	if (type(line) != 'string' || length(line) > 1024)
		return null;

	const out = [];
	let word = '';

	for (let i = 0; i < length(line); i++) {
		const c = substr(line, i, 1);

		if (c == '\\')
			word += substr(line, ++i, 1);
		else if (c == ' ') {
			if (length(word))
				push(out, word);
			word = '';
		}
		else
			word += c;
	}
	if (length(word))
		push(out, word);

	return out;
};

export function staticPath(p) {
	return plain(p) && length(p) < 200 && index(p, '..') < 0 && index(p, '/.') < 0 && index(p, '//') < 0 &&
		match(p, /^\/luci-static\/[A-Za-z0-9_.\/-]+\.(js|css|svg|png|gif|jpg|ico|woff2|json)$/) != null;
};

export function pagePath(p) {
	return plain(p) && length(p) < 120 &&
		match(p, /^\/cgi-bin\/luci(\/admin(\/(dashboard|topology|devices|clients|ports|insights|logs|menu|translations\/[A-Za-z_-]+|settings(\/[a-z]+)*))?)?\/?$/) != null;
};

/* calls that change something: these are told so; other unknown calls are only refused */
const CHANGES = /^(uci (add|set|delete|order|rename|revert|apply|confirm|rollback|commit)|file (write|remove|exec)|system (reboot|sysupgrade)|luci (setPassword|setLocaltime|setInitAction|setBlockDetect)|luci\..* (set.*|generate.*|getPublicAndPrivateKeyFromPrivate)|iwinfo scan|hostapd\..* .*|rc init|service (set|delete|signal)|cortex\..* (apply|dismiss|optimize|set.*|start|cancel|refresh|upstream6)|zentra\..* (arm|undo|dismiss|check|skip|install|threat_action|threat_search|threat_lists_set|service|ssh_key_add|ssh_key_remove|new_cert|diag_start|diag_stop|image_check|image_flash|backup_check|backup_restore|factory_reset|discard|store|server_keys|person_keys|person_file|reconnect|own_key|shared_key|ddns_save|ddns_remove|ddns_update|ddns_clear|upnp_remove|connection))$/;

const refused = (object, method, managing) => match(`${object} ${method}`, CHANGES) != null
	? { error: { code: -32000, message: managing ? manage.REFUSED : VIEW_ONLY } }
	: { result: [ 6 ] };

/* the arguments to pass on, or null when this call is not one to make */
function arguments_for(object, method, given) {
	const rules = READ[`${object} ${method}`];

	switch (`${object} ${method}`) {
	case 'uci get':
		return given.config in CONFIGS ? { config: given.config } : null;
	case 'file read':
		return plain(given.path) && index(given.path, '..') < 0 && length(filter(FILE_READ, (re) => match(given.path, re)))
			? { path: given.path, base64: given.base64 === true } : null;
	case 'file list':
		return plain(given.path) && index(given.path, '..') < 0 && length(filter(FILE_LIST, (re) => match(given.path, re)))
			? { path: given.path } : null;
	case 'file exec':
		return given.env == null && readCommand(given.command, given.params)
			? { command: given.command, params: given.params ?? [] } : null;
	}

	const args = {};

	for (let name, rule in rules)
		if (exists(given, name) && given[name] != null) {
			if (!rule(given[name]))
				return null;
			args[name] = given[name];
		}

	return args;
}

/* what an answer must lose beyond the common secrets */
function scrub(object, method, args, data, secrets) {
	if (object == 'uci' && method == 'get')
		return redact.clean(data, secrets, args.config == 'cortex-tasks' ? { command: true } : {});

	/* only whether it runs: its command line and environment stay */
	if (object == 'service') {
		const out = {};

		for (let name, s in data) {
			out[name] = { instances: {} };
			for (let i, inst in s?.instances)
				out[name].instances[i] = { running: inst?.running === true };
		}

		return out;
	}

	/* the owner's own scheduled commands may hold anything */
	if (object == 'zentra.system' && method == 'tasks')
		return redact.clean({ ...data, tasks: map(data.tasks ?? [],
			(t) => t.kind == 'managed' ? t : { ...t, command: redact.MASK, line: redact.MASK }) }, secrets);

	if (object == 'file' && method == 'read' && args.base64)
		return data;

	return redact.clean(data, secrets);
}

/* one call of a batch -> { result } or { error } */
function one(m, io, managing) {
	if (m?.method == 'list')
		return { result: {} };
	if (m?.method != 'call' || type(m.params) != 'array' || type(m.params[1]) != 'string' || type(m.params[2]) != 'string')
		return { error: { code: -32600, message: 'Invalid request' } };

	const object = m.params[1], method = m.params[2], given = type(m.params[3]) == 'object' ? m.params[3] : {};

	/* what may I do: answered for the session in use */
	if (object == 'session' && method == 'access')
		return { result: [ 0, { access: type(given.scope) == 'string' && type(given.object) == 'string' &&
			type(given['function']) == 'string' && io.access(given.scope, given.object, given['function'], managing) } ] };

	const changed = managing ? manage.call(object, method, given, io) : null;

	if (changed)
		return changed;

	if (!(`${object} ${method}` in READ))
		return refused(object, method, managing);

	const args = arguments_for(object, method, given);

	/* a listed call asking for more than is listed */
	if (args == null || !io.access('ubus', object, method, managing))
		return object == 'file' && method == 'exec' ? { error: { code: -32000, message: VIEW_ONLY } } : { result: [ 6 ] };

	/* nothing is staged without the mark */
	if (object == 'uci' && method == 'changes')
		return { result: [ 0, { changes: {} } ] };

	const r = io.call(object, method, args, managing);

	if (r.code != 0)
		return { result: [ r.code ] };
	if (r.data == null)
		return { result: [ 0 ] };

	const data = scrub(object, method, args, r.data, io.secrets());

	/* the page confirms what it armed: that token, and no other */
	if (managing && object == 'zentra.net' && method == 'status' && data.pending &&
			io.managed()?.token === r.data.pending?.token)
		data.pending.token = r.data.pending.token;

	return { result: [ 0, data ] };
}

export function rpc(batch, io, managing) {
	const reply = (m) => ({ jsonrpc: '2.0', id: m?.id ?? null, ...one(m, io, managing) });

	if (type(batch) == 'object')
		return reply(batch);
	if (type(batch) == 'array' && length(batch) <= 64)
		return map(batch, reply);

	return null;
};

function answer(m, io, mode) {
	/* the router's setting and the relay's mark: both */
	const managing = mode == 'manage' && m.manage === true;

	if (managing)
		manage.claim(m, io);

	switch (m.op) {
	case 'apply':
		return managing ? manage.apply(io) : { status: 403 };

	case 'confirm':
		return managing ? manage.confirm(m.token, io) : { status: 403 };

	case 'static':
		if (!staticPath(m.path))
			return { status: 404 };

		return io.file(m.path) ?? { status: 404 };

	case 'page':
		if (!pagePath(m.path))
			return { status: 404 };

		const page = io.page(m.path);

		if (!page)
			return { status: 502 };

		/* a user name such as "status" must not rewrite the page's own program */
		return { status: page.status, type: page.type,
			body: redact.text(page.body, filter(io.secrets(), (s) => type(s) == 'string')),
			...(mode == 'manage' ? { manage: true } : {}) };

	case 'rpc':
		const out = rpc(m.batch, io, managing);

		return out == null ? { status: 400 } : { status: 200, type: 'application/json', body: sprintf('%J', out) };

	case 'exec':
		const argv = splitCommand(m.command);

		if (!length(argv) || !readCommand(argv[0], slice(argv, 1)))
			return { status: 403, type: 'text/plain', body: VIEW_ONLY };

		const r = io.call('file', 'exec', { command: argv[0], params: slice(argv, 1) });

		if (r.code != 0 || r.data?.code != 0)
			return { status: 500, type: 'text/plain', body: 'The router could not read this.' };

		let text = r.data.stdout ?? '';

		/* the newest lines, when there are too many */
		if (length(text) > EXEC_MAX) {
			text = substr(text, length(text) - EXEC_MAX);
			text = substr(text, index(text, '\n') + 1);
		}

		return { status: 200, type: 'text/plain', body: redact.text(text, io.secrets()) };

	case 'live':
		return { status: 200, type: 'application/json', body: sprintf('%J', io.live()) };
	}

	return { status: 400 };
}

/* the relay's message and what the router can do -> the reply */
export function handle(message, io) {
	let m;

	try { m = json(message); }
	catch (e) {
		/* nested too deeply to read: the relay is still waiting for an answer */
		const id = type(message) == 'string' && match(message, /^\{ ?"id": ?"([0-9a-f-]{1,64})"/)?.[1];

		return id ? { id, status: 400 } : null;
	}

	if (type(m) != 'object' || type(m.id) != 'string' || length(m.id) > 64 || type(m.op) != 'string')
		return null;
	const mode = io.mode();

	/* out of Manage: what was staged from the cloud is gone */
	if (mode != 'manage')
		io.drop?.();
	if (mode != 'view' && mode != 'manage')
		return { id: m.id, status: 403, off: true };

	return { id: m.id, ...answer(m, io, mode) };
};
