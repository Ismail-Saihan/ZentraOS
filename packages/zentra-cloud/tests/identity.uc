// The router's id, key, claim code and adopted state (identity.uc), in a
// folder of its own. No router needed.
import * as fs from 'fs';
import * as identity from 'zentra.identity';

let pass = 0, fail = 0;
const eq = (n, got, want) => { if (sprintf('%J', got) == sprintf('%J', want)) pass++; else { fail++; printf('FAIL %s: %J\n', n, got); } };
const ok = (n, v) => eq(n, !!v, true);

let clock = 1000000, count = 0;
/* a router of its own */
const router = () => {
	const dir = `${ARGV[0]}/r${++count}`;

	fs.mkdir(dir);
	fs.mkdir(`${dir}/etc`);

	return { etc: `${dir}/etc`, run: `${dir}/run`, model: 'Imou HX21', name: 'Home', now: () => clock };
};
const headers = (h) => { const o = {}; for (let e in h.headers) o[e[0]] = e[1]; return o; };
const file = (path) => trim(fs.readfile(path) ?? '');
const cfg = { mode: 'view', host: 'cloud.example.net' };

/* a new router makes its id and key, and a code */
let env = router(), p = identity.paths(env), first = identity.hello(env), h = headers(first);

ok('key', match(h.authorization, /^Bearer [0-9a-f]{64}$/));
ok('id', match(h['x-router-id'], /^[0-9a-f]{16}$/));
ok('code', match(h['x-claim-code'], /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/));
eq('model and name', [ h['x-router-model'], h['x-router-name'] ], [ 'Imou%20HX21', 'Home' ]);
eq('the code lasts half an hour', first.deadline, 1800);
eq('kept', [ file(p.key), file(p.id) ], [ substr(h.authorization, 7), h['x-router-id'] ]);
eq('for root only', [ fs.stat(p.key).mode & 0777, fs.stat(p.claim).mode & 0777 ], [ 0600, 0600 ]);

/* the same again for the next connection, until the code runs out */
clock += 600;
let next = identity.hello(env);
eq('same code', [ headers(next)['x-claim-code'], next.deadline ], [ h['x-claim-code'], 1200 ]);
clock += 1200;
next = identity.hello(env);
ok('new code after half an hour', headers(next)['x-claim-code'] != h['x-claim-code'] && next.deadline == 1800);
eq('same id and key', [ headers(next)['x-router-id'], headers(next).authorization ], [ h['x-router-id'], h.authorization ]);
clock -= 86400;
eq('a clock set back gives a new code', identity.hello(env).deadline, 1800);

/* what the card shows */
let s = identity.status(env, cfg);
eq('connecting: no code yet', [ s.state, s.adopted, s.claim, s.shared ], [ 'connecting', false, null, false ]);
identity.up(env);
s = identity.status(env, cfg);
eq('connected: the code', [ s.state, s.claim, s.expires, s.host ], [ 'connected', identity.claim(env).code, 1800, 'cloud.example.net' ]);
identity.down(env);
eq('lost', identity.status(env, cfg).state, 'connecting');
identity.down(env, 'refused');
s = identity.status(env, cfg);
eq('refused, and no code shown', [ s.state, s.claim ], [ 'refused', null ]);
identity.hello(env);
eq('still refused while trying again', identity.status(env, cfg).state, 'refused');
identity.down(env, 'busy');
eq('asked to wait', identity.status(env, cfg).state, 'busy');
identity.down(env, 'down');
eq('and back to trying', identity.status(env, cfg).state, 'connecting');
identity.up(env);
eq('off', [ identity.status(env, { mode: 'off', host: 'cloud.example.net' }).state, identity.status(env, {}).state ], [ 'off', 'off' ]);
eq('off: no code', identity.status(env, {}).claim, null);
eq('no address', identity.status(env, { mode: 'view', host: '' }).state, 'setup');
eq('the choices', s.modes, [ 'off', 'view', 'manage' ]);
eq('manage is a mode', identity.status(env, { mode: 'manage', host: 'cloud.example.net' }).state, 'connected');

/* when the connection in force was begun, on the steady clock */
let up = 500;
env.uptime = () => up;
identity.hello(env);
up = 530;
identity.up(env);
eq('begun before it was up', identity.since(env), 500);
identity.down(env);
eq('gone with the connection', identity.since(env), null);
delete env.uptime;

/* adopted and released */
eq('released while waiting: nothing to do', identity.told(env, '{"op":"released"}'), 0);
eq('adopted', identity.told(env, '{"op":"adopted"}'), identity.ADOPTED);
eq('adopted again', identity.told(env, '{"op":"adopted"}'), identity.ADOPTED);
s = identity.status(env, cfg);
eq('no code once adopted', [ s.adopted, s.claim, identity.claim(env) ], [ true, null, null ]);
next = identity.hello(env);
eq('connects without a code', [ headers(next)['x-claim-code'], next.deadline ], [ null, 0 ]);
eq('removed: connect again', identity.told(env, '{"op":"released"}'), identity.RECONNECT);
ok('with a code', headers(identity.hello(env))['x-claim-code']);
for (let m in [ 'junk', '[]', '{"id":"a","op":"adopted"}', '{"op":"live"}', '{}' ])
	eq(`not for this: ${m}`, identity.told(env, m), null);
eq('an own key is not given up', identity.ownKey(env), 'failed');

/* a router set up by hand with the shared key: nothing changes */
env = router();
p = identity.paths(env);
fs.writefile(p.key, 'shared-key-of-the-test-0123456789abcdef\n');
next = identity.hello(env);
eq('shared: headers', [ headers(next).authorization, headers(next)['x-router-id'], headers(next)['x-claim-code'], next.deadline ],
	[ 'Bearer shared-key-of-the-test-0123456789abcdef', null, null, 0 ]);
eq('shared: key and no id', [ file(p.key), fs.stat(p.id) ], [ 'shared-key-of-the-test-0123456789abcdef', null ]);
identity.up(env);
eq('shared: adopted means nothing', [ identity.told(env, '{"op":"adopted"}'), identity.told(env, '{"op":"released"}'), fs.stat(p.adopted) ], [ 0, 0, null ]);
s = identity.status(env, cfg);
eq('shared: status', [ s.shared, s.adopted, s.claim, s.accounts, s.backup ], [ true, null, null, false, false ]);

/* the shared key is given up only for a server with accounts */
const SHARED = 'shared-key-of-the-test-0123456789abcdef';
eq('no accounts: refused', [ identity.ownKey(env), file(p.key), fs.stat(p.shared) ], [ 'server', SHARED, null ]);
eq('the server says it has accounts', identity.told(env, '{"op":"accounts"}'), 0);
ok('and the card knows', identity.status(env, cfg).accounts);
identity.down(env);
eq('gone with the connection', [ identity.status(env, cfg).accounts, identity.ownKey(env) ], [ false, 'server' ]);
identity.told(env, '{"op":"accounts"}');
identity.hello(env);
identity.up(env);
eq('a new connection starts without', identity.ownKey(env), 'server');
identity.told(env, '{"op":"accounts"}');
eq('given up', identity.ownKey(env), null);
eq('and kept', [ file(p.shared), fs.stat(p.shared).mode & 0777, fs.stat(p.key) ], [ SHARED, 0600, null ]);
next = identity.hello(env);
ok('then a key of its own', headers(next)['x-router-id'] && headers(next)['x-claim-code'] && match(headers(next).authorization, /^Bearer [0-9a-f]{64}$/));
identity.down(env, 'refused');
s = identity.status(env, cfg);
eq('refused: the way back is there', [ s.shared, s.state, s.backup ], [ false, 'refused', true ]);
ok('back to the shared key', identity.sharedKey(env));
next = identity.hello(env);
eq('as before', [ headers(next).authorization, headers(next)['x-router-id'], fs.stat(p.shared), fs.stat(p.id) ], [ `Bearer ${SHARED}`, null, null, null ]);
ok('nothing to go back to', !identity.sharedKey(env));

/* once adopted with its own key the shared one is dropped */
identity.up(env);
identity.told(env, '{"op":"accounts"}');
identity.ownKey(env);
identity.hello(env);
identity.told(env, '{"op":"adopted"}');
eq('adopted: no backup left', [ fs.stat(p.shared), identity.status(env, cfg).backup ], [ null, false ]);

/* an id whose key was never written: both are made again */
env = router();
p = identity.paths(env);
fs.writefile(p.id, '0123456789abcdef\n');
fs.writefile(p.adopted, '1\n');
ok('half a pair', headers(identity.hello(env))['x-router-id'] != '0123456789abcdef' && !fs.stat(p.adopted));

/* headers */
eq('encoded', identity.headerValue('a b/ü'), 'a%20b%2F%C3%BC');
eq('not cut inside a character', length(identity.headerValue('ü' + 'üüüüüüüüüüüüüüüüüüü')), 60);
eq('at most 64', length(identity.headerValue('abcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghijabcdefghij')), 64);

print(`identity: ${pass} passed, ${fail} failed\n`);
exit(fail ? 1 : 0);
