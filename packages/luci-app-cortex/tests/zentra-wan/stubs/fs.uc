// Host test stub of ucode's fs module: absolute paths are looked up under
// $ZW_ROOT; popen answers with the file $ZW_ROOT/logread. The real module
// is loaded as "realfs" (run.sh links it).
let real = require('realfs');
let root = getenv('ZW_ROOT');

const at = (p) => substr(p, 0, 1) == '/' ? root + p : p;

export function readfile(p, n) { return real.readfile(at(p), n); }
export function writefile(p, d) { return real.writefile(at(p), d); }
export function access(p, m) { return real.access(at(p), m); }
export function lsdir(p) { return real.lsdir(at(p)); }
export function unlink(p) { return real.unlink(at(p)); }
export function mkdir(p, m) { return real.mkdir(at(p), m); }
export function open(p, m, o) { return real.open(at(p), m, o ?? 0644); }
export function popen(cmd, m) { return real.open(`${root}/logread`, 'r'); }
