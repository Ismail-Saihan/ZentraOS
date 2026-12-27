import * as u from 'zentra.update';

let pass = 0, fail = 0;
const eq = (n, got, want) => { if (sprintf('%J', got) == sprintf('%J', want)) pass++; else { fail++; printf('FAIL %s: %J, not %J\n', n, got, want); } };
const M = (x) => sprintf('%J', { version: '2.4', board: u.BOARD, file: u.image_name('2.4'), size: 14000000, sha256: sprintf('%064d', 1), ...(x ?? {}) });

eq('version of a release line', [ u.version_of('ZentraOS 2.3.1\n'), u.version_of('2.4'), u.version_of('ZentraOS'), u.version_of('2.4;reboot') ], [ '2.3.1', '2.4', null, null ]);
eq('newer', [ u.newer('2.4', '2.3.1'), u.newer('2.10', '2.9'), u.newer('2.4', '2.4.0'), u.newer('2.3', '2.3.1') ], [ true, true, false, false ]);
eq('version file', u.manifest(M()).url, `${u.REPO}/releases/download/v2.4/ZentraOS-2.4-HX21-sysupgrade.itb`);
eq('refused: other router', u.manifest(M({ board: 'x,y' })).error, 'board');
eq('refused: odd file name, sum, size, version, text', map([ { file: '../x' }, { sha256: 'x' }, { size: 5 }, { version: '2.4 ' } ], (x) => u.manifest(M(x)).error), [ 'manifest', 'manifest', 'manifest', 'manifest' ]);
eq('refused: not JSON', u.manifest('<html>').error, 'manifest');
eq('notes: only the three lists of text', u.manifest(M({ notes: { New: [ 'a', 5 ], Other: [ 'b' ] } })).notes, { New: [ 'a' ] });

print(`${pass} passed, ${fail} failed\n`);
exit(fail ? 1 : 0);
