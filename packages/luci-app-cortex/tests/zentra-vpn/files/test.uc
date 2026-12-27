// Files of OpenVPN connections that are saved long before they are applied:
// rpc store, status and person_file, and "zentra-ovpn prepare" and "clean",
// on files in $MOCK. ARGV: the options that find the modules.
'use strict';

import { readfile, writefile, mkdir, access, lsdir, popen } from 'fs';

const M = getenv('MOCK'), D = `${M}/files`, DAY = 24 * 60 * 60;
const rpc = loadfile(`${M}/plugin.uc`)()['zentra.vpn'];
let pass = 0, fail = 0;

function eq(name, a, b) {
	if (sprintf('%J', a) == sprintf('%J', b)) return pass++;
	fail++;
	print(`FAIL ${name}: ${sprintf('%J', a)} != ${sprintf('%J', b)}\n`);
}

const config = (o) => writefile(`${M}/network.json`, sprintf('%J', o));
const call = (m, args) => rpc[m].call({ args });
const run = (...a) => system([ getenv('UCODE_BIN'), ...ARGV, `${M}/ovpn`, ...a ]);
const there = (p) => !!access(`${D}/${p}`);
/* a file or directory as old as s seconds */
const age = (p, s) => system([ 'touch', '-d', `@${time() - s}`, `${D}/${p}` ]);
const P = (k) => `-----BEGIN ${k}-----\nQUJD\n-----END ${k}-----`;
const OVPN = (host) => `client\nremote ${host} 1194\nauth-user-pass\n<ca>\n${P('CERTIFICATE')}\n</ca>\n`;
const CLIENT = (rev) => ({ '.type': 'interface', proto: 'openvpn', cortex_role: 'client', cortex_rev: rev });

mkdir(D); mkdir(`${M}/run`);

/* a new client that is only saved */
config({});
const a = call('store', { iface: 'office', rev: '', text: OVPN('a.example.net'), files: {}, user: 'me', pass: 'one', keypass: '' });
eq('store: a revision', [ a.ok, there(`office/rev-${a.rev}/auth`), there('office/auth') ], [ true, true, false ]);
let w = call('status', {}).waiting.office[a.rev];
eq('status: its facts before it is applied', [ w.remotes[0].host, w.needs_user, w.user, w.has_pass ], [ 'a.example.net', true, 'me', true ]);
eq('status: no password', index(sprintf('%J', call('status', {})), 'one'), -1);
age('office', DAY - 600);
run('clean');
eq('clean: it waits for a day', there(`office/rev-${a.rev}/profile.ovpn`), true);

/* saved again before it is applied: only the password */
const b = call('store', { iface: 'office', rev: a.rev, text: '', files: {}, user: '', pass: 'two', keypass: '' });
eq('store again: the rest is kept', [ b.ok, b.rev != a.rev, readfile(`${D}/office/rev-${b.rev}/auth`), readfile(`${D}/office/rev-${b.rev}/profile.ovpn`) == readfile(`${D}/office/rev-${a.rev}/profile.ovpn`) ], [ true, true, 'me\ntwo\n', true ]);

/* applied, then a new file is saved: the one in use stays */
config({ office: CLIENT(b.rev) });
run('prepare', 'office');
const conf = () => readfile(`${M}/run/office/conf`);
eq('prepare: the applied revision', [ index(conf(), `auth-user-pass ${D}/office/rev-${b.rev}/auth`) > 0, index(conf(), 'a.example.net') > 0 ], [ true, true ]);
const c = call('store', { iface: 'office', rev: b.rev, text: OVPN('b.example.net'), files: {}, user: 'me', pass: 'three', keypass: '' });
eq('replaced: files in use are untouched', [ readfile(`${D}/office/rev-${b.rev}/auth`), call('status', {}).vpns.office.remotes[0].host ], [ 'me\ntwo\n', 'a.example.net' ]);
run('prepare', 'office');
eq('replaced: a reconnect before it is applied uses the old file', index(conf(), 'a.example.net') > 0, true);
age(`office/rev-${a.rev}`, DAY + 600);
run('clean');
eq('clean: the replaced file waits, a forgotten one goes', [ there(`office/rev-${b.rev}`), there(`office/rev-${c.rev}`), there(`office/rev-${a.rev}`) ], [ true, true, false ]);
config({ office: CLIENT(c.rev) });
run('prepare', 'office');
eq('applied', index(conf(), 'b.example.net') > 0, true);
run('clean');
eq('clean: the older file goes', [ there(`office/rev-${b.rev}`), there(`office/rev-${c.rev}/auth`) ], [ false, true ]);

/* removed, and its name saved again before the files were deleted */
config({});
const e = call('store', { iface: 'office', rev: '', text: OVPN('c.example.net'), files: {}, user: 'me', pass: 'four', keypass: '' });
run('clean');
eq('clean: a new VPN with the name of a removed one', there(`office/rev-${e.rev}/auth`), true);
config({ office: CLIENT(e.rev) }); run('clean'); config({}); run('clean');
eq('clean: a removed VPN', there('office'), false);

/* files from before there were revisions */
mkdir(`${D}/old`);
writefile(`${D}/old/profile.ovpn`, 'remote old.example.net 1194\n'); writefile(`${D}/old/info.json`, '{"remotes":[],"user":true}'); writefile(`${D}/old/auth`, 'me\nzero\n');
config({ old: CLIENT('5') });
run('prepare', 'old');
eq('old files are still used', index(readfile(`${M}/run/old/conf`), `auth-user-pass ${D}/old/auth`) > 0, true);
const f = call('store', { iface: 'old', rev: '5', text: '', files: {}, user: '', pass: 'five', keypass: '' });
eq('old files: a new password', [ readfile(`${D}/old/auth`), readfile(`${D}/old/rev-${f.rev}/auth`) ], [ 'me\nzero\n', 'me\nfive\n' ]);
config({ old: CLIENT(f.rev) }); run('clean');
eq('old files go once replaced', [ there('old/auth'), there(`old/rev-${f.rev}/auth`) ], [ false, true ]);

/* a server and its people */
const SERVER = { '.type': 'interface', proto: 'openvpn', cortex_role: 'server', cortex_port: '1194', cortex_transport: 'udp' };
const NEW = 'p_00000001', OLD = 'p_00000002';
const put = (p) => { for (let x in [ 'key', 'crt' ]) writefile(`${D}/srv/people/${p}.${x}`, P(x == 'key' ? 'PRIVATE KEY' : 'CERTIFICATE')); };

mkdir(`${D}/srv`); mkdir(`${D}/srv/people`);
writefile(`${D}/srv/ca.crt`, P('CERTIFICATE')); writefile(`${D}/srv/tc.key`, P('OpenVPN Static key V1'));
put(NEW); put(OLD);
config({});
let t = call('person_file', { iface: 'srv', person: NEW, host: 'home.example.net', port: '443', transport: 'tcp' });
eq('a file for the device before the server is applied', [ t.ok, index(t.text, 'remote home.example.net 443\n') > 0, index(t.text, 'tcp-client') > 0 ], [ true, true, true ]);
config({ srv: SERVER, [OLD]: { '.type': 'openvpn_srv' } });
run('clean');
eq('clean: a person that is not applied yet', there(`srv/people/${NEW}.key`), true);
t = call('person_file', { iface: 'srv', person: NEW, host: 'home.example.net' });
eq('without the page\'s port: the one in use', index(t.text, 'remote home.example.net 1194\n') > 0, true);
config({ srv: SERVER });
for (let x in [ 'key', 'crt' ]) age(`srv/people/${NEW}.${x}`, DAY + 600);
run('clean');
eq('clean: a revoked person, and one that was never applied', lsdir(`${D}/srv/people`), []);
eq('no key left: a plain sentence', call('person_file', { iface: 'srv', person: NEW, host: 'home.example.net' }).ok, false);

print(`${pass} passed, ${fail} failed\n`);
exit(fail ? 1 : 0);
