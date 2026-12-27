'use strict';

import * as z from 'cortex.zentrawan';
import * as dd from 'cortex.zentraddns';
import * as fs from 'realfs';

const root = getenv('ZW_ROOT');
let pass = 0, fail = 0;

function eq(name, a, b) {
	if (sprintf('%J', a) == sprintf('%J', b)) return pass++;
	fail++;
	print(`FAIL ${name}: ${sprintf('%J', a)} != ${sprintf('%J', b)}\n`);
}

/* providers */
const duck = z.provider({ name: 'duckdns.org', ipv4: { url: 'http://www.duckdns.org/update?domains=[DOMAIN]&token=[PASSWORD]&ip=[IP]' } });
eq('provider: token only', duck, { name: 'duckdns.org', v4: true, v6: false, user: false, pass: true, script: null });
eq('provider: script', z.provider({ name: 'x', ipv6: { url: 'update_x.sh' } }), { name: 'x', v4: false, v6: true, user: true, pass: true, script: 'update_x.sh' });
eq('provider: needs a field the page lacks', z.provider({ name: 'x', ipv4: { url: 'http://x/[PARAMENC]' } }), null);

const cf = { name: z.CLOUDFLARE, v4: true, v6: true, user: true, pass: true };
const base = { provider: 'duckdns.org', host: 'home.example.net', zone: '', user: '', pass: 'tok', url: '', iface: 'wan', family: '4', source: 'network', enabled: true };
const opt = (o, old, p) => z.ddns_options({ ...base, ...o }, old, p ?? duck);

let r = opt({});
eq('entry: options', [ r.set.service_name, r.set.password, r.set.lookup_host, r.set.use_https, r.set.use_logfile, r.set.ip_network ], [ 'duckdns.org', 'tok', 'home.example.net', '1', '0', 'wan' ]);
eq('cloudflare: a token cannot leave its quotes', opt({ provider: z.CLOUDFLARE, zone: 'example.net', pass: "x' ;id; '" }).field, 'pass');
eq('cloudflare: a token', opt({ provider: z.CLOUDFLARE, zone: 'example.net', pass: 'aB3_-x' }).set?.password, 'aB3_-x');
eq('entry: no token', opt({ pass: '' }).field, 'pass');
eq('entry: empty token keeps the saved one', 'password' in opt({ pass: '' }, { service_name: 'duckdns.org', password: 'old' }).set, false);
eq('entry: another provider needs a new token', opt({ pass: '' }, { service_name: 'dynv6.com', password: 'old' }).field, 'pass');
eq('entry: IPv6 not offered', opt({ family: '6' }).field, 'family');
for (let h in [ 'home', 'a b.net', "x'.net", '$(x).net', 'a.net;ls', '' ])
	eq(`entry: host ${h}`, opt({ host: h }).field, 'host');
eq('entry: unknown provider', z.ddns_options({ ...base, provider: 'nope' }, null, null).field, 'provider');
eq('entry: interface', opt({ iface: 'wan;x' }).field, 'iface');
r = opt({ provider: z.CLOUDFLARE, zone: 'example.net', host: 'a.b.example.net' }, null, cf);
eq('Cloudflare', [ r.set.domain, r.set.username, r.set.lookup_host ], [ 'a.b@example.net', 'Bearer', 'a.b.example.net' ]);
eq('Cloudflare: the zone itself', opt({ provider: z.CLOUDFLARE, zone: 'example.net', host: 'example.net' }, null, cf).set.domain, '@example.net');
eq('Cloudflare: another zone', opt({ provider: z.CLOUDFLARE, zone: 'ample.net' }, null, cf).field, 'zone');
const url = (u, o, old) => z.ddns_options({ ...base, provider: '', url: u, ...(o ?? {}) }, old, null);
eq('custom address', url('https://dyn.example.net/?h=[DOMAIN]&i=[IP]').set.update_url, 'https://dyn.example.net/?h=[DOMAIN]&i=[IP]');
for (let u in [ "https://x/[IP]'", 'https://x/[IP]$(id)', 'https://x/[IP]`id`', 'ftp://x/[IP]', 'https://x/ [IP]', 'https://x/', 'https://x/[IP];id', 'https://x/[IP]\\', 'https://x/[IP]*', 'https://x/[IP]\nid' ])
	eq(`custom address refused ${u}`, url(u).field, 'url');
eq('custom address: user name missing', url('https://[USERNAME]@x/[IP]').field, 'user');
eq('custom address kept', url('', {}, { update_url: 'https://x/[IP]' }).set.update_url, 'https://x/[IP]');
eq('label hides sign-in and query', z.url_label('https://me:secret@dyn.example.net/up?token=secret'), 'https://dyn.example.net/…');
eq('label hides a token in the path', z.url_label('https://dyn.example.net/u/secret/'), 'https://dyn.example.net/…');
eq('label without a path', z.url_label('http://dyn.example.net?t=secret'), 'http://dyn.example.net');

/* log */
const L1 = "Sun Dec 27 10:00:00 2026 [1000.123] user.err ddns-scripts[12]: ddns1: cURL Error: '6'\n" +
	"Sun Dec 27 10:00:00 2026 [1001.000] user.warn ddns-scripts[12]: ddns1: Transfer failed - retry 1/0 in 60 seconds\n" +
	"Sun Dec 27 10:00:00 2026 [1002.000] user.err ddns-scripts[13]: ddns2: IP update not accepted by DDNS Provider\n" +
	"Sun Dec 27 10:00:00 2026 [1003.000] user.notice ddns-scripts[12]: ddns1: PID '12' started\n";
eq('log: last problem', z.ddns_problem(L1, 'ddns1'), { time: 1001, text: 'The provider could not be reached.' });
eq('log: another entry', z.ddns_problem(L1, 'ddns2')?.time, 1002);
eq('log: none', z.ddns_problem(L1, 'ddns3'), null);
eq('uptime to time', [ z.from_uptime('50\n', 100, 1000), z.from_uptime('', 100, 1000), z.from_uptime('x', 1, 1) ], [ 950, null, null ]);

/* leases */
const LF = 'TCP:5000:192.0.2.10:5001:0:Game: one\nUDP:5000:192.0.2.11:5000:1234:x\nbad\n';
eq('leases', z.leases(LF), [ { proto: 'TCP', port: 5000, address: '192.0.2.10', int_port: 5001, expires: null, name: 'Game: one' },
	{ proto: 'UDP', port: 5000, address: '192.0.2.11', int_port: 5000, expires: 1234, name: 'x' } ]);
eq('drop a lease', z.drop_lease(LF, 'UDP', 5000), { text: 'TCP:5000:192.0.2.10:5001:0:Game: one\nbad\n', address: '192.0.2.11', found: true });
eq('drop: not there', z.drop_lease(LF, 'UDP', 500).found, false);

/* WiFi schedule */
const night = { enabled: '1', days: [ '1', '2' ], off: '23:00', on: '06:30' };
eq('night: Monday 23:00', z.wifi_off(night, 1, 1380), true);
eq('night: Monday 22:59', z.wifi_off(night, 1, 1379), false);
eq('night: Wednesday 06:29 (Tuesday\'s night)', z.wifi_off(night, 3, 389), true);
eq('night: Wednesday 06:30', z.wifi_off(night, 3, 390), false);
eq('night: Monday 03:00 (Sunday is not chosen)', z.wifi_off(night, 1, 180), false);
const sun = { enabled: '1', days: '0', off: '10:00', on: '12:00' };
eq('day: Sunday', [ z.wifi_off(sun, 0, 600), z.wifi_off(sun, 0, 720), z.wifi_off(sun, 1, 600) ], [ true, false, false ]);
eq('Sunday night into Monday', z.wifi_off({ ...night, days: [ '0' ] }, 1, 0), true);
eq('off, equal or broken: never', [ z.wifi_off({ ...night, enabled: '0' }, 1, 1390), z.wifi_off({ ...night, on: '23:00' }, 1, 1390), z.wifi_off({ ...night, off: '25:00' }, 1, 1390), z.wifi_off(null, 1, 1) ], [ false, false, false, false ]);
eq('cron', z.wifi_cron(night, 'X'), { off: '0 23 * * * X', on: '30 6 * * * X' });
eq('cron off', z.wifi_cron({ ...night, enabled: '0' }, 'X'), { off: null, on: null });

/* the plugin */
function put(p, d) {
	let at = root;

	for (let x in slice(split(p, '/'), 1, -1)) fs.mkdir(at = `${at}/${x}`);
	fs.writefile(root + p, d);
}
const have = (p) => fs.readfile(root + p);

global.COMMITS = 0;
global.SAVES = 0;
global.CALLS = [];
global.RUNS = [];
global.UBUS = { 'network.interface status': { up: true, proto: 'dhcp' }, 'service list': { miniupnpd: { instances: { instance1: { running: true } } } } };
global.UCI = {
	firewall: { z1: { '.type': 'zone', name: 'wan', network: [ 'wan', 'wan6' ] }, z2: { '.type': 'zone', name: 'lan', network: [ 'lan' ] } },
	ddns: { example: { '.type': 'service', lookup_host: z.EXAMPLE_HOST, password: 'p' } }
};
global.system = (cmd) => { push(global.RUNS, join(' ', cmd)); return 0; };

const m = loadfile(ARGV[0], { raw_mode: true })()['zentra.wan'];
const SID = '0123456789abcdef0123456789abcdef';
const ask = (n, args) => { let out; const r = m[n].call({ args, reply: (x) => { out = x; } }); return out ?? r; };
const call = (n, a) => ask(n, { ...(a ?? {}), ubus_rpc_session: SID });
/* Unsaved Changes: what the session saved comes into use, or goes */
const confirm = () => { global.UCI = global.SESSION ?? global.UCI; global.SESSION = null; dd.apply(); };
const discard = () => { global.SESSION = null; };

eq('not installed', [ call('ddns_status').installed, call('upnp_status').installed, call('ddns_save', base).ok ], [ false, false, false ]);

put('/etc/init.d/ddns', '');
put('/usr/share/ddns/default/duckdns.org.json', '{ "name": "duckdns.org", "ipv4": { "url": "http://www.duckdns.org/?t=[PASSWORD]" } }');
put('/usr/share/ddns/default/broken.json', '{');
put('/usr/share/ddns/default/other.json', '{ "name": "other", "ipv4": { "url": "update_other.sh" } }');
put('/proc/uptime', '100.5 3\n');
put('/logread', '');
put('/var/run/x', '');
eq('providers', map(call('ddns_status').providers, (p) => p.name), [ 'duckdns.org' ]);
eq('example entries are hidden', call('ddns_status').services, []);
eq('save', call('ddns_save', { ...base, pass: 'topsecret' }), { ok: true, id: 'ddns1' });
eq('only saved in the session', [ global.SESSION.ddns.ddns1.password, global.UCI.ddns.ddns1, global.SAVES > 0, global.COMMITS, global.RUNS ],
	[ 'topsecret', null, true, 0, [] ]);
eq('waits for its confirmation', map(call('ddns_status').services, (x) => [ x.host, x.waiting, 'running' in x ]), [ [ 'home.example.net', true, false ] ]);
eq('edited while it waits', [ call('ddns_save', { ...base, id: 'ddns1', pass: '', host: 'b.example.net' }).ok, global.SESSION.ddns.ddns1.password, global.SESSION.ddns.ddns1.lookup_host ], [ true, 'topsecret', 'b.example.net' ]);
eq('no update of an entry that waits', call('ddns_update', { id: 'ddns1' }).ok, false);
eq('removed while it waits', [ call('ddns_remove', { id: 'ddns1' }).ok, call('ddns_status').services ], [ true, [] ]);
discard();
eq('discarded', [ call('ddns_status').services, global.RUNS ], [ [], [] ]);
call('ddns_save', { ...base, pass: 'topsecret' });
eq('another session does not see it', ask('ddns_status', {}).services, []);
confirm();
eq('in use', [ global.UCI.ddns.ddns1.password, call('ddns_status').services[0].waiting ], [ 'topsecret', false ]);
eq('started', global.RUNS, [ '/etc/init.d/ddns stop ddns1', '/etc/init.d/ddns enable', '/etc/init.d/ddns start ddns1' ]);
global.RUNS = [];
confirm();
eq('nothing changed: nothing restarts', global.RUNS, []);
put('/var/run/ddns/ddns1.update', '40\n');
put('/var/run/ddns/ddns1.ip', '203.0.113.5\n');
let s = call('ddns_status');
eq('status', [ s.services[0].host, s.services[0].has_pass, s.services[0].ip, s.now - s.services[0].updated ], [ 'home.example.net', true, '203.0.113.5', 60 ]);
eq('status never holds the token', index(sprintf('%J', s), 'topsecret'), -1);
put('/logread', `x [${s.now}.000] user.err ddns-scripts[1]: ddns1: IP update not accepted by DDNS Provider topsecret\n`);
s = call('ddns_status');
eq('problem shown, without the log line', [ s.services[0].problem != null, index(sprintf('%J', s), 'topsecret') ], [ true, -1 ]);
eq('clear', call('ddns_clear', { id: 'ddns1' }), { ok: true });
eq('cleared', call('ddns_status').services[0].problem, null);
eq('update now', [ call('ddns_update', { id: 'ddns1' }), have('/var/run/ddns/ddns1.update') ], [ { ok: true }, null ]);
eq('wrong ids', [ call('ddns_update', { id: '../x' }).ok, call('ddns_clear', { id: 'a;b' }).ok, call('ddns_remove', {}).ok ], [ false, false, false ]);
eq('only an Internet connection', call('ddns_save', { ...base, iface: 'lan' }).field, 'iface');
eq('edit keeps the token', [ call('ddns_save', { ...base, id: 'ddns1', pass: '', enabled: false }).ok, global.SESSION.ddns.ddns1.password, global.SESSION.ddns.ddns1.enabled, global.UCI.ddns.ddns1.enabled ], [ true, 'topsecret', '0', '1' ]);
global.RUNS = [];
confirm();
eq('switched off: it stops', global.RUNS, [ '/etc/init.d/ddns stop ddns1' ]);
call('ddns_save', { ...base, id: 'ddns1', pass: '' });
confirm();
put('/var/run/ddns/ddns1.ip', '203.0.113.5\n');
eq('remove', [ call('ddns_remove', { id: 'ddns1' }).ok, call('ddns_status').services, global.UCI.ddns.ddns1?.enabled ], [ true, [], '1' ]);
global.RUNS = [];
confirm();
eq('removed: it stops', [ global.UCI.ddns.ddns1, global.RUNS, have('/var/run/ddns/ddns1.ip') ], [ null, [ '/etc/init.d/ddns stop ddns1' ], null ]);
eq('nothing commits by itself', global.COMMITS, 0);
eq('the copy with the sign-ins is for root only', fs.stat(`${root}/var/run/zentra-ddns/in-use.json`).mode & 0777, 0600);

put('/usr/sbin/miniupnpd', '');
put('/var/run/miniupnpd.leases', LF);
put('/proc/net/nf_conntrack', '');
eq('mappings', length(call('upnp_status').mappings), 2);
global.RUNS = [];
eq('remove a mapping', call('upnp_remove', { proto: 'TCP', port: 5000 }), { ok: true });
eq('its line is gone, the device\'s connections end', [ index(have('/var/run/miniupnpd.leases'), 'TCP:'), have('/proc/net/nf_conntrack'), global.RUNS ],
	[ -1, '192.0.2.10\n', [ '/etc/init.d/miniupnpd stop', '/etc/init.d/miniupnpd start' ] ]);
eq('bad mappings', [ call('upnp_remove', { proto: 'X', port: 1 }).ok, call('upnp_remove', { proto: 'TCP', port: 0 }).ok, call('upnp_remove', { proto: 'TCP', port: 5000 }).ok ], [ false, false, false ]);

const acts = (a, i) => { global.CALLS = []; const r = call('connection', { iface: i ?? 'wan', action: a }); return [ r.ok, map(filter(global.CALLS, (c) => c[1] != 'status'), (c) => c[1]) ]; };
eq('renew', acts('renew'), [ true, [ 'renew' ] ]);
eq('release', acts('release'), [ true, [ 'down' ] ]);
eq('reconnect', acts('reconnect'), [ true, [ 'down', 'up' ] ]);
eq('not the LAN', acts('release', 'lan'), [ false, [] ]);
eq('unknown action', acts('x'), [ false, [] ]);
global.UBUS['network.interface status'].proto = 'pppoe';
eq('renew of PPPoE dials again', acts('renew'), [ true, [ 'down', 'up' ] ]);

/* the scripts compile */
eq('Dynamic DNS script', type(loadfile(ARGV[2], { raw_mode: true })), 'function');
eq('schedule script', type(loadfile(ARGV[1], { raw_mode: true })), 'function');

print(`${pass} passed, ${fail} failed\n`);
exit(fail ? 1 : 0);
