// Host test stub of ucode's fs module: absolute paths are looked up under
// $ZT_ROOT. The real module is loaded as "realfs" (see run.sh).
let real = require('realfs');
let root = getenv('ZT_ROOT');

function at(p) {
	return substr(p, 0, 1) == '/' ? root + p : p;
}

export function readfile(p, n) { return n == null ? real.readfile(at(p)) : real.readfile(at(p), n); };
export function writefile(p, d) { return real.writefile(at(p), d); };
export function access(p, m) { return real.access(at(p), m ?? 'f'); };
export function lsdir(p) { return real.lsdir(at(p)); };
export function stat(p) { return real.stat(at(p)); };
export function lstat(p) { return real.lstat(at(p)); };
export function unlink(p) { return real.unlink(at(p)); };
export function rename(a, b) { return real.rename(at(a), at(b)); };
export function mkdir(p, m) { return real.mkdir(at(p), m); };
export function rmdir(p) { return real.rmdir(at(p)); };
export function chmod(p, m) { return real.chmod(at(p), m); };
export function popen(c, m) { return real.popen(c, m); };
export function open(p, m) { return real.open(p == '/dev/urandom' ? p : at(p), m); };
