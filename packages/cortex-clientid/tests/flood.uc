// Appended by run.sh to touch(), evict() and may_parse() of the collector.
const mac = (i) => sprintf('02:00:00:00:%02X:%02X', i >> 8, i & 255);
let bad = 0;

function ok(c, what) {
	if (!c) { bad++; warn(`FAIL [flood] ${what}\n`); }
}

/* two real devices: one here now, one known for a day but away */
touch('00:00:5E:00:53:01', '192.0.2.1', false, true);
touch('00:00:5E:00:53:02', null, false, true);
clients['00:00:5E:00:53:02'].first -= 90000;
clients['00:00:5E:00:53:02'].last -= 3600;

let made = 0;

for (let i = 0; i < 5000; i++)
	if (touch(mac(i), null, true)) made++;

ok(made <= 512, `${made} records from made-up addresses`);
ok(length(clients) <= 64, `${length(clients)} records kept`);
ok(clients['00:00:5E:00:53:01'] && clients['00:00:5E:00:53:02'], 'the real devices stay');
ok(touch('00:00:5E:00:53:03', '192.0.2.3', false, true), 'a neighbour that answers is always taken');

let one = 0, all = 0;

for (let i = 0; i < 1000; i++) if (may_parse('a', 100)) one++;
for (let i = 0; i < 1000; i++) if (may_parse(mac(i), 100)) all++;
ok(one == 20 && one + all == 100, `parsed ${one} and ${all}`);
ok(may_parse('a', 111), 'again later');

print(`flood: ${bad ? 'failed' : 'ok'}\n`);
exit(bad ? 1 : 0);
