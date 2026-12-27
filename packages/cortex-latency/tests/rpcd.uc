// Host test of the rpcd plugin: set_targets only stages, in the caller's
// session, and a second save builds on the first. Run by run.sh.
'use strict';

let bad = 0;

function eq(a, b, what) {
	if (sprintf('%J', a) != sprintf('%J', b)) {
		bad++;
		warn(`FAIL ${what}\n   got:  ${sprintf('%J', a)}\n   want: ${sprintf('%J', b)}\n`);
	}
}

global.CALLS = [];
global.LIVE = {
	settings: { '.type': 'settings', '.index': 0, enabled: '1' },
	one: { '.type': 'target', '.index': 1, name: 'One', host: 'one.example.com', enabled: '1', method: 'auto' },
	two: { '.type': 'target', '.index': 2, name: 'Two', host: 'two.example.com' }
};

const before = sprintf('%J', global.LIVE);
const plugin = loadfile(PLUGIN)()['cortex.latency'];

function save(targets, interval) {
	let out = null;

	global.CALLS = [];

	const r = plugin.set_targets.call({ args: { targets, interval, ubus_rpc_session: 'sess' }, reply: (v) => { out = v; return v; } });

	return out ?? r;
}

const done = () => map(filter(global.CALLS, (c) => c.method != 'get'), (c) => `${c.method} ${c.args.section ?? c.args.name ?? join(',', c.args.sections)}`);
const order = () => filter(sort(keys(global.STAGED), (a, b) => global.STAGED[a]['.index'] - global.STAGED[b]['.index']), (n) => n != 'settings');

const one = { id: 'one', name: 'One', host: 'one.example.com', enabled: true, method: 'auto' };
const two = { id: 'two', name: 'Two', host: 'two.example.com', enabled: true, method: 'auto' };
const neu = { name: 'Three', host: 'three.example.com', enabled: true };

let r = save([ one, two ], 60);

eq([ r.ok, r.staged, done() ], [ true, true, [] ], 'nothing changed: nothing staged');

r = save([ one, two, neu ], 30);
eq([ r.ok, r.targets[2].id, done() ], [ true, 'three', [ 'set settings', 'add three' ] ], 'a new target and the interval');

r = save([ one, { ...two, name: 'Zwei' }, { ...neu, id: 'three', host: 'drei.example.com' } ], 30);
eq(done(), [ 'set two', 'set three' ], 'a second save edits what is only staged');
eq([ global.STAGED.three.host, global.STAGED.settings.interval ], [ 'drei.example.com', '30' ], 'both saves are staged');

save([ { ...neu, id: 'three', host: 'drei.example.com' }, one ], 30);
eq([ done(), order() ], [ [ 'delete two', 'order settings,three,one' ], [ 'three', 'one' ] ], 'removed and moved');

save([ one ], 30);
eq([ done(), order() ], [ [ 'delete three' ], [ 'one' ] ], 'a target that is only staged can be removed');

eq(save([ { name: 'X', host: 'http://x' } ]).field, 'host', 'a bad host is refused');
eq(done(), [], 'and nothing is staged');
eq(save([ one ], 45).field, 'interval', 'a bad interval is refused');

/* what is in use is untouched, and that is what status shows */
eq(sprintf('%J', global.LIVE), before, 'nothing is written to the settings in use');
eq(map(plugin.status.call({}).targets, (t) => t.id), [ 'one', 'two' ], 'status shows the targets in use');

print(bad ? `rpcd: ${bad} failed\n` : 'rpcd: ok\n');
exit(bad ? 1 : 0);
