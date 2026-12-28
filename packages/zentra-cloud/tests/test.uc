// The rules of cloud.uc and redact.uc. No router needed.
import * as cloud from 'zentra.cloud';
import * as redact from 'zentra.redact';

let pass = 0, fail = 0, made = [];
const eq = (n, got, want) => { if (sprintf('%J', got) == sprintf('%J', want)) pass++; else { fail++; printf('FAIL %s: %J\n', n, got); } };
const ok = (n, v) => eq(n, !!v, true);
const has = (n, v, s) => eq(n, index(sprintf('%J', v), s) >= 0, false);

const SECRETS = [ 'wifi-pass-123', 'wg-private-AAAA=', 'quote"and\\slash' ];
let answers = {};
let mode = 'view';
const io = {
	mode: () => mode,
	access: () => true,
	call: (o, m, a) => { push(made, [ o, m, a ]); return answers[`${o} ${m}`] ?? { code: 0, data: { ok: 1 } }; },
	secrets: () => SECRETS,
	page: (p) => ({ status: 200, type: 'text/html', body: `<p>${p} wifi-pass-123</p>` }),
	file: (p) => ({ status: 200, type: 'text/css', body: p }),
	live: () => ({ t: 1, d: {} })
};
const run = (m) => cloud.handle(type(m) == 'string' ? m : sprintf('%J', { id: 'x', ...m }), io);
const rpc = (object, method, args) => {
	const r = run({ op: 'rpc', batch: { jsonrpc: '2.0', id: 1, method: 'call', params: [ 'sid', object, method, args ?? {} ] } });

	return json(r.body);
};
const viewonly = { code: -32000, message: 'View only from the cloud' };

/* the switch */
mode = 'off';
eq('off: nothing answered', run({ op: 'rpc', batch: [] }), { id: 'x', status: 403, off: true });
eq('off: no page', run({ op: 'page', path: '/cgi-bin/luci/admin/dashboard' }).status, 403);
mode = 'view';
eq('not a request', [ run('junk'), run('[1]'), run('{"op":"rpc"}') ], [ null, null, null ]);
eq('unknown op', run({ op: 'shell' }).status, 400);

/* looking */
made = [];
eq('a read', rpc('system', 'board'), { jsonrpc: '2.0', id: 1, result: [ 0, { ok: 1 } ] });
rpc('system', 'board', { extra: 'x', ubus_rpc_session: 'mine' });
eq('arguments not listed are dropped', made[1][2], {});
rpc('iwinfo', 'info', { device: 'phy0-ap0' });
eq('a listed argument', made[2][2], { device: 'phy0-ap0' });
made = [];
eq('bad argument', rpc('iwinfo', 'info', { device: '$(reboot)' }).result, [ 6 ]);
eq('unlisted config', rpc('uci', 'get', { config: 'rpcd' }).result, [ 6 ]);
eq('cloud config', rpc('uci', 'get', { config: 'zentra-cloud' }).result, [ 6 ]);
eq('nothing staged', rpc('uci', 'changes').result, [ 0, { changes: {} } ]);
/* the claim code and the key are behind these: not for the cloud */
eq('cloud card', rpc('zentra.cloud', 'status').result, [ 6 ]);
eq('cloud key', rpc('zentra.cloud', 'own_key').error, viewonly);
eq('cloud shared key', rpc('zentra.cloud', 'shared_key').error, viewonly);
for (let f in [ 'key', 'key.shared', 'id', 'adopted' ])
	eq(`read the cloud ${f}`, rpc('file', 'read', { path: `/etc/zentra-cloud.${f}` }).result, [ 6 ]);
eq('read the claim code', rpc('file', 'read', { path: '/var/run/zentra-cloud/claim' }).result, [ 6 ]);
eq('list', json(run({ op: 'rpc', batch: [ { jsonrpc: '2.0', id: 'init', method: 'list' } ] }).body)[0].result, {});
eq('refused calls were not made', made, []);

/* changing */
for (let c in [ 'uci set', 'uci add', 'uci delete', 'uci commit', 'uci apply', 'uci confirm', 'uci rename', 'uci order', 'uci revert',
		'file write', 'file remove', 'system reboot', 'luci setPassword', 'luci setLocaltime', 'iwinfo scan', 'hostapd.phy0-ap0 del_client',
		'luci.wireguard generateKeyPair', 'luci.adblock-fast setInitAction', 'rc init', 'cortex.wan upstream6', 'cortex.multiwan set',
		'cortex.speedtest start', 'cortex.speedtest set_schedule', 'cortex.chanai apply', 'cortex.latency set_targets', 'cortex.setup set_done',
		'zentra.net arm', 'zentra.update install', 'zentra.update check', 'zentra.system image_flash', 'zentra.system factory_reset',
		'zentra.system backup_restore', 'zentra.system service', 'zentra.system ssh_key_add', 'zentra.wan connection',
		'zentra.wan ddns_save', 'zentra.vpn store', 'zentra.vpn person_file', 'zentra.sec threat_lists_set' ]) {
	const p = split(c, ' ');

	eq(`${c} refused`, rpc(p[0], p[1], { config: 'network' }).error, viewonly);
}
for (let c in [ 'session login', 'session create', 'session grant', 'file stat', 'network restart', 'uci state' ]) {
	const p = split(c, ' ');

	ok(`${c} refused`, rpc(p[0], p[1]).result?.[0] != 0);
}
eq('no changing call was made', made, []);

/* files and commands */
const exec = (command, params) => rpc('file', 'exec', { command, params });

made = [];
for (let c in [ [ '/bin/sh', [ '-c', 'id' ] ], [ '/sbin/reboot' ], [ '/sbin/logread', [ '-f' ] ], [ '/sbin/uci', [ 'show' ] ],
		[ '/usr/libexec/zentra-traffic', [ 'download', '-g', 'a;reboot' ] ], [ '/usr/bin/rrdtool', [ 'fetch', '/tmp/rrd/../../etc/x.rrd', 'AVERAGE', '-s', '-1h', '-r', '60' ] ],
		[ '/usr/bin/rrdtool', [ 'dump', '/tmp/rrd/a/b/c.rrd' ] ], [ '/sbin/ip', [ 'link', 'set', 'eth0', 'down' ] ] ])
	eq(`exec ${c[0]} ${c[1]} refused`, exec(c[0], c[1]).error, viewonly);
eq('exec with env refused', rpc('file', 'exec', { command: '/sbin/logread', env: { X: '1' } }).error, viewonly);
for (let p in [ '/etc/shadow', '/etc/config/wireless', '/etc/zentra-cloud.key', '/sys/class/net/../../etc/shadow', '/proc/stat/../../etc/shadow' ])
	eq(`read ${p} refused`, rpc('file', 'read', { path: p }).result, [ 6 ]);
eq('list /etc refused', rpc('file', 'list', { path: '/etc' }).result, [ 6 ]);
eq('nothing ran', made, []);
for (let c in [ [ '/sbin/logread' ], [ '/bin/dmesg', [ '-r' ] ], [ '/usr/libexec/zentra-traffic', [ 'periods' ] ],
		[ '/usr/libexec/zentra-traffic', [ 'download', '-g', 'proto,port', '-o', '-rx_bytes' ] ], [ '/usr/sbin/cortex-present' ],
		[ '/usr/bin/rrdtool', [ 'fetch', '/tmp/rrd/Zentra-HX21/interface-eth1/if_octets.rrd', 'MAX', '-s', '-1d', '-r', '300' ] ] ])
	eq(`exec ${c[0]} allowed`, exec(c[0], c[1]).result?.[0], 0);

eq('cgi-exec words', cloud.splitCommand('/usr/libexec/zentra-traffic download -g a\\ b'), [ '/usr/libexec/zentra-traffic', 'download', '-g', 'a b' ]);
answers['file exec'] = { code: 0, data: { code: 0, stdout: 'line wifi-pass-123 end\nurl http://bob:hunter22@example.net/\n' } };
eq('log output masked', run({ op: 'exec', command: '/sbin/logread' }).body, 'line ******** end\nurl http://********@example.net/\n');
made = [];
eq('cgi-exec refused', run({ op: 'exec', command: '/bin/cat /etc/shadow' }).status, 403);
eq('cgi-exec ran nothing', made, []);

/* static files and pages */
for (let p in [ '/luci-static/resources/luci.js', '/luci-static/cortex/fonts/GoogleSans-Latin.woff2' ])
	eq(`static ${p}`, run({ op: 'static', path: p }).status, 200);
for (let p in [ '/etc/passwd', '/luci-static/../../etc/passwd', '/luci-static/.x.js', '/luci-static/a//b.js', '/luci-static/x.sh', '/cgi-bin/luci', '/luci-static/%2e%2e/x.js' ])
	eq(`static ${p} refused`, run({ op: 'static', path: p }).status, 404);
for (let p in [ '/cgi-bin/luci', '/cgi-bin/luci/admin/dashboard', '/cgi-bin/luci/admin/settings/system/access', '/cgi-bin/luci/admin/menu', '/cgi-bin/luci/admin/settings/wifi/chanai' ])
	eq(`page ${p}`, run({ op: 'page', path: p }).status, 200);
for (let p in [ '/cgi-bin/luci/admin/uci/apply_unchecked', '/cgi-bin/luci/admin/uci/confirm', '/cgi-bin/luci/admin/logout', '/cgi-bin/luci/admin/setup',
		'/cgi-bin/luci/admin/ubus', '/cgi-bin/cgi-backup', '/cgi-bin/luci/admin/dashboard\'', '/cgi-bin/luci/admin/settings/..' ])
	eq(`page ${p} refused`, run({ op: 'page', path: p }).status, 404);
has('page masked', run({ op: 'page', path: '/cgi-bin/luci' }), 'wifi-pass-123');

/* a second line must not slip past a check */
made = [];
for (let p in [ "/cgi-bin/luci\n';id;'", "/cgi-bin/luci/admin/dashboard\nx", "x\n/cgi-bin/luci" ])
	eq('page with a second line', run({ op: 'page', path: p }).status, 404);
eq('static with a second line', run({ op: 'static', path: "/luci-static/a.js\n/etc/shadow" }).status, 404);
eq('file with a second line', rpc('file', 'read', { path: "/proc/stat\n/etc/shadow" }).result, [ 6 ]);
eq('command with a second line', exec('/usr/libexec/zentra-traffic', [ "periods\nreboot" ]).error, viewonly);
eq('device with a second line', rpc('iwinfo', 'info', { device: "a\nb" }).result, [ 6 ]);
eq('none of them ran', made, []);

/* secrets */
answers = {
	'uci get': { code: 0, data: { values: {
		a: { '.type': 'wifi-iface', ssid: 'Home', key: 'wifi-pass-123', sae_password: 'x1', auth_secret: 's', wps_pin: '12345670', encryption: 'psk2' },
		b: { '.type': 'interface', private_key: 'wg-private-AAAA=', username: 'isp-user', password: 'isp-pass', public_key: 'PUB' },
		c: { '.type': 'peer', preshared_key: 'psk-value', allowed_ips: [ '192.0.2.0/24' ] },
		d: { '.type': 'service', update_url: 'https://example.net/?t=abc', param_opt: 'token=abc', rpcd_token: 'tok', key1: 'wepkey' } } } },
	'luci-rpc getWirelessDevices': { code: 0, data: { radio0: { interfaces: [ { config: { ssid: 'Home', key: 'other-key' } } ] } } },
	'zentra.vpn status': { code: 0, data: { vpns: { v: { user: 'vpnname', has_pass: true, needs_keypass: false, server: '192.0.2.1' } } } },
	'zentra.system tasks': { code: 0, data: { tasks: [ { kind: 'managed', command: '/usr/libexec/x', line: '* x' }, { kind: 'custom', command: 'curl -H k', line: '* curl -H k' } ] } },
	'service list': { code: 0, data: { 'https-dns-proxy': { instances: { i: { running: true, command: [ 'x', '--token', 'abc' ], env: { T: '1' } } } } } },
	'system info': { code: 0, data: { note: 'quote"and\\slash and wifi-pass-123', list: [ 'wifi-pass-123' ] } }
};
const got = rpc('uci', 'get', { config: 'wireless' }).result[1].values;

eq('wifi', [ got.a.ssid, got.a.key, got.a.sae_password, got.a.auth_secret, got.a.wps_pin, got.a.encryption ], [ 'Home', '********', '********', '********', '********', 'psk2' ]);
eq('wan and wireguard', [ got.b.private_key, got.b.username, got.b.password, got.b.public_key, got.c.preshared_key, got.c.allowed_ips ],
	[ '********', '********', '********', 'PUB', '********', [ '192.0.2.0/24' ] ]);
eq('ddns', [ got.d.update_url, got.d.param_opt, got.d.rpcd_token, got.d.key1 ], [ '********', '********', '********', '********' ]);
has('wireless devices', rpc('luci-rpc', 'getWirelessDevices'), 'other-key');
eq('vpn', rpc('zentra.vpn', 'status').result[1].vpns.v, { user: '********', has_pass: true, needs_keypass: false, server: '192.0.2.1' });
eq('tasks', map(rpc('zentra.system', 'tasks').result[1].tasks, (t) => t.command), [ '/usr/libexec/x', '********' ]);
eq('service', rpc('service', 'list').result[1], { 'https-dns-proxy': { instances: { i: { running: true } } } });
eq('a stored value anywhere', rpc('system', 'info').result[1], { note: '******** and ********', list: [ '********' ] });
ok('secret values', redact.secretValue('key', 'abcdefgh') && !redact.secretValue('key', '/etc/x.key') && !redact.secretValue('key', 'abc') &&
	!redact.secretValue('ssid', 'abcdefgh') && !redact.secretValue('RootPasswordAuth', 'enabled') && !redact.secretName('PasswordAuth'));

/* stored user names in free text */
const names = [ 'long-secret-1', { name: 'ann' }, { name: 'isp@example.net' } ];
eq('names are masked as words', redact.text("PAP ann ok; user 'isp@example.net'; channel banned ann-phone long-secret-1", names),
	"PAP ******** ok; user '********'; channel banned ********-phone ********");
ok('user name fields', redact.userName('username') && redact.userName('user') && !redact.userName('password') && !redact.userName('user_agent'));
const stored = io.secrets;
io.secrets = () => [ { name: 'status' } ];
eq('a name in a log', rpc('system', 'info').result[1].note != null, true);
io.secrets = stored;

/* too deep to read is still answered */
let nest = '';
for (let i = 0; i < 2000; i++)
	nest = `[${nest}]`;
const deep = run(`{ "id": "0a-1", "op": "rpc", "batch": ${nest} }`);
eq('deep nesting is answered', [ deep?.id, deep?.status ], [ '0a-1', 400 ]);
eq('unreadable without an id', run('{ nonsense'), null);

/* the session's own grants still count */
io.access = () => false;
made = [];
eq('no grant, no call', rpc('system', 'board').result, [ 6 ]);
eq('nothing made', made, []);

print(`${pass} passed, ${fail} failed\n`);
exit(fail ? 1 : 0);
