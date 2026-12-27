// Host test of schedule.js: a schedule read into the form and written back
// is the same schedule. node schedule.js path/to/schedule.js
'use strict';
const fs = require('fs');
String.prototype.format = function (...a) { let i = 0; return this.replace(/%[sd]/g, () => String(a[i++])); };
const src = fs.readFileSync(process.argv[2], 'utf8').replace(/return view\.extend\(/, 'return { read, write, words }; (');
// the weekday list is the real one of cortex/set.js
const list = fs.readFileSync(process.argv[2].replace('view/cortex/set/schedule.js', 'cortex/set.js'), 'utf8').match(/const WEEKDAYS = (.*);/)[1];
const m = new Function('_', 'set', src)((s) => s, { WEEKDAYS: new Function('_', `return ${list}`)((s) => s) });
let bad = 0;
const eq = (what, a, b) => { if (JSON.stringify(a) != JSON.stringify(b)) { bad++; console.log('FAIL', what, a, '!=', b); } };

for (const [ when, how ] of [ [ '0 4 * * *', 'daily' ], [ '30 23 * * 1,3', 'weekly' ], [ '5 0 31 * *', 'monthly' ], [ '7 * * * *', 'hourly' ], [ '*/15 * * * *', 'minutes' ],
	[ '0 4 1 1 *', 'custom' ], [ '*/7 * * * *', 'custom' ], [ '0 4 * * 1-5', 'custom' ], [ '0 4 1 * 1', 'custom' ], [ '* * * * *', 'custom' ] ]) {
	eq(`read ${when}`, m.read(when).how, how);
	eq(`write ${when}`, m.write(m.read(when)), when);
}
eq('words', [ m.words('0 4 * * *'), m.words('0 4 * * 0,1'), m.words('*/5 * * * *') ], [ 'Every day at 04:00', 'Mon, Sun at 04:00', 'Every 5 minutes' ]);
console.log(bad ? `schedule.js: ${bad} failed` : 'schedule.js: ok');
process.exit(bad ? 1 : 0);
