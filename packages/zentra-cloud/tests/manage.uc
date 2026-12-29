// "Manage from the portal": what may be changed (manage.uc, and cloud.uc with
// the mark). No router needed.
import * as cloud from 'zentra.cloud';
import * as manage from 'zentra.manage';

let pass = 0, fail = 0;
const eq = (n, got, want) => { if (sprintf('%J', got) == sprintf('%J', want)) pass++; else { fail++; printf('FAIL %s: %J\n', n, got); } };
const ok = (n, v) => eq(n, !!v, true);

const NUL = chr(0), TOKEN = '0123456789abcdef0123456789abcdef', OTHER = 'fedcba9876543210fedcba9876543210';
const HEX64 = 'aaaaaaaaaabbbbbbbbbbccccccccccddddddddddeeeeeeeeeeffffffffff0123';
const many = (c, n) => { let s = ''; for (let i = 0; i < n; i++) s += c; return s; };

const WIFI = { radio0: 'wifi-device', ap0: 'wifi-iface', ap1: 'wifi-iface' };
const LIMITS = { cfg01: 'limit', other: 'globals' };
const SECTIONS = { wireless: WIFI, 'cortex-limit': LIMITS };

/* one staging call: the arguments to pass on, or null */
const stage = (method, args) => manage.stage(method, args, SECTIONS[args?.config] ?? {});
const set = (config, section, values) => stage('set', { config, section, values });
const wifi = (values) => set('wireless', 'ap0', values);

/* a network the router joins is not one it broadcasts */
eq('an access point', manage.kind({ '.type': 'wifi-iface', mode: 'ap' }), 'wifi-iface');
eq('no mode is an access point', manage.kind({ '.type': 'wifi-iface' }), 'wifi-iface');
for (let m in [ 'sta', 'mesh', 'adhoc', 'monitor', '' ])
	eq(`mode ${m} is not`, manage.kind({ '.type': 'wifi-iface', mode: m }), 'wifi-client');
eq('a joined network is not edited', stage('set', { config: 'wireless', section: 'up0', values: { ssid: 'x' } }, { up0: 'wifi-client' }), null);

/* wireless: three options of existing wifi-iface sections */
eq('ssid', wifi({ ssid: 'Home' }), { config: 'wireless', section: 'ap0', values: { ssid: 'Home' } });
for (let v in [ 'x', many('a', 32), 'ü' + many('a', 30), "it's \"quoted\" $(id) `id`;|&", ' ' ])
	ok(`ssid ${v}`, wifi({ ssid: v }));
for (let v in [ '', many('a', 33), many('ü', 17), "a\nb", "a\r", "a\tb", "a\x1bb", "a\x7f", 'a' + NUL, 'ab' + NUL + "\nc", 5, true, null, [ 'a' ], { a: 1 } ])
	eq(`ssid refused ${v}`, wifi({ ssid: v }), null);
for (let v in [ many('a', 8), many('a', 63), HEX64, 'pass word "1"' ])
	ok(`key ${length(v)}`, wifi({ key: v }));
for (let v in [ '', 'short12', many('g', 64), many('a', 65), HEX64 + '0', '********', 'abc********', "abcdefgh\n", 'abcdefgh' + NUL, 12345678, [ 'abcdefgh' ] ])
	eq(`key refused ${v}`, wifi({ key: v }), null);
ok('disabled', wifi({ disabled: '0' }) && wifi({ disabled: '1' }));
for (let v in [ '2', '', 'on', 1, 0, true, false, null, [ '1' ], "1\n" ])
	eq(`disabled refused ${v}`, wifi({ disabled: v }), null);
ok('several at once', wifi({ ssid: 'Home', key: 'abcdefgh', disabled: '1' }));
for (let k in [ 'encryption', 'device', 'mode', 'network', 'hidden', 'maclist', 'macfilter', 'wps_pushbutton', '.type', '.name', 'SSID', 'ssid ', 'key1', 'sae_password' ])
	eq(`option ${k} refused`, wifi({ [k]: '1' }), null);
eq('one bad option spoils the call', wifi({ ssid: 'Home', encryption: 'none' }), null);
eq('nothing to set', wifi({}), null);
for (let s in [ 'radio0', 'nope', '', '@wifi-iface[0]', 'ap0.ssid', 'ap0=x', "ap0\n", 'ap0' + NUL, null, 0, [ 'ap0' ], { ap0: 1 } ])
	eq(`section refused ${s}`, set('wireless', s, { ssid: 'x' }), null);
for (let c in [ 'network', 'firewall', 'system', 'zentra-cloud', 'rpcd', 'dhcp', 'cortex', 'wireless ', '../wireless', "wireless\n", null, 1, [ 'wireless' ], 'constructor' ])
	eq(`config refused ${c}`, set(c, 'ap0', { ssid: 'x' }), null);
/* rpcd's other ways of naming what to set */
for (let extra in [ { type: 'wifi-iface' }, { match: { mode: 'ap' } }, { name: 'x' }, { option: 'ssid' } ])
	eq(`set with ${keys(extra)[0]}`, stage('set', { config: 'wireless', section: 'ap0', values: { ssid: 'x' }, ...extra }), null);
eq('set without values', stage('set', { config: 'wireless', section: 'ap0' }), null);
eq('values as a list', stage('set', { config: 'wireless', section: 'ap0', values: [ 'ssid' ] }), null);
eq('arguments not an object', manage.stage('set', null, WIFI), null);

/* wireless: only "disabled" may be removed, never a section */
const del = (config, section, more) => stage('delete', { config, section, ...(more ?? {}) });
eq('remove disabled', del('wireless', 'ap0', { options: [ 'disabled' ] }), { config: 'wireless', section: 'ap0', options: [ 'disabled' ] });
eq('the older form', del('wireless', 'ap0', { option: 'disabled' }), { config: 'wireless', section: 'ap0', options: [ 'disabled' ] });
eq('delete a wifi network', del('wireless', 'ap0'), null);
eq('delete a radio', del('wireless', 'radio0'), null);
/* rpcd takes a value of the wrong type as absent and deletes the whole section */
for (let more in [ { options: null }, { option: null }, { options: 'disabled' }, { option: [ 'disabled' ] }, { options: [] }, { options: [ 'ssid' ] },
		{ options: [ 'key' ] }, { options: [ 'disabled', 'encryption' ] }, { options: [ 5 ] }, { options: { disabled: true } },
		{ option: 'disabled', options: [ 'disabled' ] }, { type: 'wifi-iface' }, { match: {} } ])
	eq(`delete refused ${more}`, del('wireless', 'ap0', more), null);
eq('delete from a radio', del('wireless', 'radio0', { options: [ 'disabled' ] }), null);

/* speed limits */
const MAC = '02:00:00:00:00:01';
const add = (values, more) => stage('add', { config: 'cortex-limit', type: 'limit', values, ...(more ?? {}) });
eq('a new limit', add({ mac: MAC, name: 'Laptop', down: '10', up: '10000' }),
	{ config: 'cortex-limit', type: 'limit', values: { mac: MAC, name: 'Laptop', down: '10', up: '10000' } });
ok('only a mac', add({ mac: 'AA:BB:CC:dd:ee:ff' }));
ok('40 characters', add({ mac: MAC, name: many('ü', 40) }));
for (let v in [ { name: 'x' }, {}, { mac: MAC, name: many('a', 41) }, { mac: MAC, name: '' }, { mac: MAC, name: "a\nb" }, { mac: MAC, name: 'a' + NUL },
		{ mac: MAC + "\n" }, { mac: MAC + "\n$(reboot)" }, { mac: MAC + NUL + "\n$(reboot)" }, { mac: '02:00:00:00:00' }, { mac: [ MAC ] }, { mac: 1 },
		{ mac: MAC, down: '0' }, { mac: MAC, down: '10001' }, { mac: MAC, down: '010' }, { mac: MAC, down: '09' }, { mac: MAC, down: '1.5' },
		{ mac: MAC, down: '-1' }, { mac: MAC, down: '1e3' }, { mac: MAC, down: ' 1' }, { mac: MAC, down: 10 }, { mac: MAC, down: '' }, { mac: MAC, up: [ '1' ] },
		{ mac: MAC, up: "5\n; reboot" }, { mac: MAC, burst: '1' } ])
	eq(`add refused ${v}`, add(v), null);
for (let more in [ { name: 'cfg09' }, { name: 'other' }, { type: 'globals' }, { type: 'wifi-iface' }, { type: null }, { config: 'wireless' }, { config: 'firewall' }, { section: 'x' } ])
	eq(`add refused ${more}`, add({ mac: MAC }, more), null);
eq('no new wifi network', stage('add', { config: 'wireless', type: 'wifi-iface', values: { ssid: 'x' } }), null);
ok('change a limit', set('cortex-limit', 'cfg01', { down: '5', name: 'x', mac: MAC }));
eq('not another type', set('cortex-limit', 'other', { down: '5' }), null);
eq('delete a limit', del('cortex-limit', 'cfg01'), { config: 'cortex-limit', section: 'cfg01' });
ok('delete its speeds', del('cortex-limit', 'cfg01', { options: [ 'down', 'up' ] }));
for (let more in [ { options: [ 'mac' ] }, { options: [ 'name' ] }, { options: 'down' }, { option: null } ])
	eq(`limit delete refused ${more}`, del('cortex-limit', 'cfg01', more), null);
/* LuCI deletes a whole section with options: null */
eq('limit delete as the page sends it', del('cortex-limit', 'cfg01', { options: null }), { config: 'cortex-limit', section: 'cfg01' });
eq('delete another section', del('cortex-limit', 'other'), null);
for (let m in [ 'commit', 'rename', 'order', 'revert', 'apply', 'confirm', 'get' ])
	eq(`method ${m}`, manage.stage(m, { config: 'wireless', section: 'ap0', values: { ssid: 'x' } }, WIFI), null);

/* everything staged is checked again before it is applied */
const check = (changes) => manage.check(changes, SECTIONS);
ok('allowed changes', check({ wireless: [ [ 'set', 'ap0', 'ssid', 'x' ], [ 'set', 'ap0', 'key', 'abcdefgh' ], [ 'set', 'ap1', 'disabled', '1' ], [ 'remove', 'ap0', 'disabled' ] ],
	'cortex-limit': [ [ 'add', 'cfg02', 'limit' ], [ 'set', 'cfg02', 'mac', MAC ], [ 'set', 'cfg02', 'down', '5' ], [ 'remove', 'cfg01' ] ] }));
ok('a new limit and gone again', check({ 'cortex-limit': [ [ 'add', 'cfg02', 'limit' ], [ 'set', 'cfg02', 'mac', MAC ], [ 'remove', 'cfg02' ] ] }));
for (let c in [ { network: [ [ 'set', 'lan', 'ipaddr', '192.0.2.1' ] ] }, { 'zentra-cloud': [ [ 'set', 'main', 'mode', 'manage' ] ] },
		{ wireless: [ [ 'set', 'ap0', 'ssid', 'x' ] ], firewall: [ [ 'remove', 'x' ] ] },
		{ wireless: [ [ 'set', 'radio0', 'disabled', '1' ] ] }, { wireless: [ [ 'set', 'nope', 'ssid', 'x' ] ] }, { wireless: [ [ 'set', 'new', 'wifi-iface' ] ] },
		{ wireless: [ [ 'set', 'ap0', 'wifi-device' ] ] }, { wireless: [ [ 'add', 'cfg05', 'wifi-iface' ] ] }, { wireless: [ [ 'remove', 'ap0' ] ] },
		{ wireless: [ [ 'remove', 'ap0', 'key' ] ] }, { wireless: [ [ 'set', 'ap0', 'encryption', 'none' ] ] }, { wireless: [ [ 'set', 'ap0', 'key', '********' ] ] },
		{ wireless: [ [ 'list-add', 'ap0', 'ssid', 'x' ] ] }, { wireless: [ [ 'list-del', 'ap0', 'ssid', 'x' ] ] }, { wireless: [ [ 'rename', 'ap0', 'ap9' ] ] },
		{ wireless: [ [ 'rename', 'ap0', 'ssid', 'key' ] ] }, { wireless: [ [ 'order', 'ap0', 1 ] ] }, { wireless: [ [ 'set', 'ap0', 'ssid', "x\ny" ] ] },
		{ wireless: [ [ 'set', 'ap0', 'ssid' ] ] }, { wireless: [ [ 'set', 'ap0', 'ssid', 'x', 'y' ] ] }, { wireless: [ [ 'set' ] ] }, { wireless: [ 'set' ] },
		{ wireless: 'set' }, { 'cortex-limit': [ [ 'add', 'other', 'limit' ] ] }, { 'cortex-limit': [ [ 'add', 'cfg01', 'limit' ] ] },
		{ 'cortex-limit': [ [ 'add', 'cfg02', 'globals' ] ] }, { 'cortex-limit': [ [ 'remove', 'other' ] ] }, { 'cortex-limit': [ [ 'remove', 'cfg01', 'mac' ] ] },
		{ 'cortex-limit': [ [ 'remove', 'cfg01' ], [ 'set', 'cfg01', 'down', '5' ] ] } ])
	eq(`staged refused ${c}`, check(c), false);
eq('nothing is not a change to refuse', check({}), true);
eq('no committed sections, no change', manage.check({ wireless: [ [ 'set', 'ap0', 'ssid', 'x' ] ] }, {}), false);

/* --- through cloud.uc, with a router made of tables --- */
let mode, sess, changes, record, pending, since, uptime, made, dropped, applyFails, grants;
const reset = () => {
	mode = 'manage'; changes = {}; record = null; pending = null; since = 100; uptime = 200; made = []; dropped = 0; applyFails = false;
	grants = true;
};
let stager = '';
const io = {
	mode: () => mode,
	access: (scope, object, fn, managing) => grants,
	call: (o, m, a, managing) => {
		push(made, [ o, m, a, !!managing ]);
		switch (`${o} ${m}`) {
		case 'uci get':
			const values = {};
			for (let n, t in SECTIONS[a.config] ?? {})
				values[n] = { '.type': t, ssid: 'Home', key: 'wifi-pass-123' };
			return { code: 0, data: { values } };
		case 'uci changes':
			return { code: 0, data: { changes: managing ? changes : {} } };
		case 'uci add':
			return { code: 0, data: { section: 'cfg02' } };
		case 'uci apply':
			if (applyFails)
				return { code: 9 };
			changes = {};
			return { code: 0 };
		case 'zentra.net arm':
			pending = { token: TOKEN, configs: a.configs };
			return { code: 0, data: { ok: true, token: TOKEN, timeout: 90, settle: 8 } };
		case 'zentra.net status':
			return { code: 0, data: { pending: pending ? { token: pending.token, left: 80 } : null, notice: null } };
		case 'zentra.net undo':
			return { code: 0, data: { ok: true } };
		case 'uci set':
		case 'system reboot':
			return { code: 0 };
		}
		return { code: 0, data: { ok: 1 } };
	},
	secrets: () => [ 'wifi-pass-123' ],
	page: (p) => ({ status: 200, type: 'text/html', body: p }),
	file: (p) => ({ status: 200, type: 'text/css', body: p }),
	live: () => ({}),
	drop: () => { dropped++; record = null; },
	discard: () => { dropped++; changes = {}; },
	stager: (by) => by == null ? stager : (stager = by),
	managed: () => record,
	remember: (r) => { record = r; return true; },
	pending: () => pending,
	uptime: () => uptime,
	since: () => since,
	confirm: (token, applied, from) => from < applied + 8 ? { ok: false, again: true } : { ok: true }
};

const run = (m) => cloud.handle(sprintf('%J', { id: 'x', ...m }), io);
const rpc = (object, method, args, mark) => json(run({ op: 'rpc', manage: mark ?? true,
	batch: { jsonrpc: '2.0', id: 1, method: 'call', params: [ 'sid', object, method, args ?? {} ] } }).body);
const refused = { code: -32000, message: 'This cannot be changed from the cloud.' };
const writes = () => filter(made, (c) => !(c[1] in [ 'get', 'changes', 'status' ]));
const SET = { config: 'wireless', section: 'ap0', values: { ssid: 'New' } };
const ARM = { configs: [ 'wireless' ], moved: '', wait: '' };

/* who may change: the router's mode and the relay's mark, both */
reset();
eq('staged', rpc('uci', 'set', SET).result, [ 0 ]);
eq('with the managing session', writes(), [ [ 'uci', 'set', SET, true ] ]);
for (let c in [ [ 'view', true ], [ 'manage', false ], [ 'manage', 'true' ], [ 'manage', 1 ], [ 'view', false ] ]) {
	reset();
	mode = c[0];
	eq(`${c}: refused`, rpc('uci', 'set', SET, c[1]).error?.code, -32000);
	eq(`${c}: arm refused`, rpc('zentra.net', 'arm', ARM, c[1]).error?.code, -32000);
	eq(`${c}: reboot refused`, rpc('system', 'reboot', {}, c[1]).error?.code, -32000);
	eq(`${c}: apply refused`, run({ op: 'apply', manage: c[1] }), { id: 'x', status: 403 });
	eq(`${c}: confirm refused`, run({ op: 'confirm', token: TOKEN, manage: c[1] }), { id: 'x', status: 403 });
	eq(`${c}: nothing made`, writes(), []);
}
reset();
mode = 'off';
eq('off', run({ op: 'apply', manage: true }), { id: 'x', status: 403, off: true });
ok('leaving manage drops the managing session', dropped);
reset();
mode = 'view';
run({ op: 'live' });
ok('view drops it too', dropped);
reset();
run({ op: 'live' });
eq('manage keeps it', dropped, 0);

/* the page says whether the router allows it */
eq('page in manage', run({ op: 'page', path: '/cgi-bin/luci' }).manage, true);
mode = 'view';
eq('page in view', run({ op: 'page', path: '/cgi-bin/luci', manage: true }).manage, null);

/* the rest stays refused, with the plain sentence */
reset();
for (let c in [ 'uci commit', 'uci apply', 'uci confirm', 'uci rename', 'uci order', 'uci revert', 'uci rollback', 'file write', 'file remove',
		'luci setPassword', 'system sysupgrade', 'zentra.system factory_reset', 'zentra.system image_flash', 'zentra.system backup_restore',
		'zentra.update install', 'zentra.cloud own_key', 'cortex.speedtest start', 'zentra.wan connection', 'rc init', 'service set' ]) {
	const p = split(c, ' ');
	eq(`${c} refused`, rpc(p[0], p[1], { config: 'wireless' }).error, refused);
}
for (let c in [ 'session grant', 'session create', 'uci state', 'network restart' ]) {
	const p = split(c, ' ');
	ok(`${c} refused`, rpc(p[0], p[1]).result?.[0] != 0);
}
eq('cloud card', rpc('zentra.cloud', 'status').result, [ 6 ]);
eq('cloud setting', rpc('uci', 'set', { config: 'zentra-cloud', section: 'main', values: { mode: 'manage' } }).error, refused);
eq('nothing made', writes(), []);

/* restart */
reset();
eq('restart', rpc('system', 'reboot').result, [ 0 ]);
eq('restart made', writes(), [ [ 'system', 'reboot', {}, true ] ]);

/* rpcd gets only the arguments that were checked */
reset();
rpc('uci', 'set', { ...SET, ubus_rpc_session: 'mine' });
eq('extra session argument is dropped', writes()[0][2], SET);
reset();
eq('add answers its section', rpc('uci', 'add', { config: 'cortex-limit', type: 'limit', values: { mac: MAC } }).result, [ 0, { section: 'cfg02' } ]);

/* a batch: each call on its own */
reset();
const batch = json(run({ op: 'rpc', manage: true, batch: [
	{ jsonrpc: '2.0', id: 1, method: 'call', params: [ 's', 'uci', 'set', SET ] },
	{ jsonrpc: '2.0', id: 2, method: 'call', params: [ 's', 'uci', 'set', { config: 'network', section: 'lan', values: { proto: 'dhcp' } } ] },
	{ jsonrpc: '2.0', id: 3, method: 'call', params: [ 's', 'uci', 'delete', { config: 'wireless', section: 'ap0' } ] } ] }).body);
eq('batch', map(batch, (r) => r.error?.code ?? 0), [ 0, -32000, -32000 ]);
eq('one write of the three', length(writes()), 1);

/* no grant, no call */
reset();
grants = false;
ok('no grant', rpc('uci', 'set', SET).error);
ok('no grant for restart', rpc('system', 'reboot').error);
eq('no grant, nothing made', writes(), []);

/* the changes: the real ones, secrets masked */
reset();
changes = { wireless: [ [ 'set', 'ap0', 'key', 'brand-new-password' ], [ 'set', 'ap0', 'ssid', 'wifi-pass-123' ], [ 'remove', 'ap0', 'disabled' ] ],
	'cortex-limit': [ [ 'add', 'cfg02', 'limit' ] ] };
eq('changes', rpc('uci', 'changes').result, [ 0, { changes: { wireless: [ [ 'set', 'ap0', 'key', '********' ], [ 'set', 'ap0', 'ssid', '********' ], [ 'remove', 'ap0', 'disabled' ] ],
	'cortex-limit': [ [ 'add', 'cfg02', 'limit' ] ] } } ]);
eq('not without the mark', rpc('uci', 'changes', {}, false).result, [ 0, { changes: {} } ]);
eq('settings read with the managing session, keys masked', rpc('uci', 'get', { config: 'wireless' }).result[1].values.ap0.key, '********');
ok('it was the managing one', made[-1][3]);

/* safe apply: arm */
reset();
eq('arm answers the token', rpc('zentra.net', 'arm', ARM).result, [ 0, { ok: true, token: TOKEN, timeout: 90, settle: 8 } ]);
eq('and it is remembered', record, { token: TOKEN });
eq('its own token is shown in the status', rpc('zentra.net', 'status').result[1].pending.token, TOKEN);
pending = { token: OTHER, configs: [ 'network' ] };
eq('another one is not', rpc('zentra.net', 'status').result[1].pending.token, '********');
eq('undo of another refused', rpc('zentra.net', 'undo', { token: OTHER }).result, [ 0, { ok: false } ]);
eq('undo of its own', rpc('zentra.net', 'undo', { token: TOKEN }).result, [ 0, { ok: true } ]);
eq('dismiss', rpc('zentra.net', 'dismiss').result[0], 0);
for (let a in [ { configs: [] }, { configs: [ 'network' ] }, { configs: [ 'wireless', 'network' ] }, { configs: 'wireless' }, { configs: null },
		{ configs: [ 'wireless' ], moved: 'lan' }, { configs: [ 'wireless' ], wait: 'weather' }, { configs: [ 'wireless' ], moved: 1 }, {} ]) {
	reset();
	ok(`arm refused ${a}`, rpc('zentra.net', 'arm', a).error);
	eq(`arm refused, not made ${a}`, writes(), []);
}

/* apply */
const good = () => {
	reset();
	rpc('zentra.net', 'arm', ARM);
	changes = { wireless: [ [ 'set', 'ap0', 'ssid', 'New' ] ] };
	made = [];
};
const applied = () => length(filter(made, (c) => c[1] == 'apply'));

good();
eq('apply', run({ op: 'apply', manage: true }), { id: 'x', status: 200 });
eq('applied once, without rpcd\'s rollback', filter(made, (c) => c[1] == 'apply'), [ [ 'uci', 'apply', { rollback: false }, true ] ]);
eq('when', record, { token: TOKEN, applied: 200 });
changes = { wireless: [ [ 'set', 'ap0', 'ssid', 'Again' ] ] };
eq('one apply for one arm', run({ op: 'apply', manage: true }).status, 403);
eq('still one', applied(), 1);

good();
pending = null;
eq('no safe apply, nothing applied', [ run({ op: 'apply', manage: true }).status, applied() ], [ 403, 0 ]);
good();
pending = { token: OTHER, configs: [ 'wireless' ] };
eq('somebody else\'s safe apply', [ run({ op: 'apply', manage: true }).status, applied() ], [ 403, 0 ]);
good();
record = null;
eq('not armed from here', [ run({ op: 'apply', manage: true }).status, applied() ], [ 403, 0 ]);
good();
changes['cortex-limit'] = [ [ 'remove', 'cfg01' ] ];
eq('a config the copy does not cover', [ run({ op: 'apply', manage: true }).status, applied() ], [ 403, 0 ]);
good();
push(changes.wireless, [ 'set', 'ap0', 'encryption', 'none' ]);
eq('one change not allowed: nothing applied', [ run({ op: 'apply', manage: true }).status, applied() ], [ 403, 0 ]);
eq('and the staged changes are dropped', changes, {});
good();
changes.network = [ [ 'set', 'lan', 'proto', 'dhcp' ] ];
eq('another config', [ run({ op: 'apply', manage: true }).status, applied() ], [ 403, 0 ]);
good();
changes = {};
eq('nothing staged', [ run({ op: 'apply', manage: true }).status, applied() ], [ 500, 0 ]);
good();
applyFails = true;
eq('rpcd fails', run({ op: 'apply', manage: true }).status, 500);
good();
grants = false;
eq('no grant', [ run({ op: 'apply', manage: true }).status, applied() ], [ 403, 0 ]);

/* confirm */
const confirm = (token) => run({ op: 'confirm', token, manage: true });
const body = (r) => json(r.body);
good();
eq('before apply', body(confirm(TOKEN)), { ok: false });
run({ op: 'apply', manage: true });
eq('a wrong token', [ body(confirm(OTHER)), body(confirm('x')), body(confirm(null)) ], [ { ok: false }, { ok: false }, { ok: false } ]);
eq('over an old connection', [ body(confirm(TOKEN)), confirm(TOKEN).renew ], [ { ok: false, again: true }, true ]);
since = 208;
eq('over a new one', confirm(TOKEN), { id: 'x', status: 200, type: 'application/json', body: '{ "ok": true }' });
eq('once', body(confirm(TOKEN)), { ok: false });

/* what one sign-in of the portal staged is not for the next */
const as = (by, object, method, args) => run({ op: 'rpc', manage: true, by, batch: { jsonrpc: '2.0', id: 1, method: 'call', params: [ 's', object, method, args ] } });
reset();
stager = '';
as('one', 'uci', 'set', SET);
const before = dropped;
as('one', 'uci', 'changes', {});
as('two', 'uci', 'get', { config: 'wireless' });
eq('the same sign-in, and another that only reads: kept', dropped, before);
as('two', 'uci', 'changes', {});
eq('another sign-in lists changes: dropped', dropped, before + 1);
run({ op: 'apply', manage: true, by: 'three' });
eq('another sign-in applies: dropped first', dropped, before + 2);

print(`manage: ${pass} passed, ${fail} failed\n`);
exit(fail ? 1 : 0);
