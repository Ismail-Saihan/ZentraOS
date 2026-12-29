#!/bin/sh
# The speed limit rules made from the settings (/etc/init.d/cortex-limit). The
# address goes into an eval: only a whole, well formed one may get there.
here=$(cd "$(dirname "$0")" && pwd)
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
pass=0 fail=0
. "$here/../../root/etc/init.d/cortex-limit"

config_get() { eval "$1=\$opt_$3"; }

# $1 name, $2 mac, $3 down -> the rules in $DOWN
limit() {
	opt_mac=$2 opt_down=$3 opt_up= DOWN= UP=
	add_limit cfg
}
check() {
	if eval "$2"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "FAIL $1"; fi
}

limit good 02:00:00:00:00:01 8
check 'a limit' 'case "$DOWN" in *"daddr 02:00:00:00:00:01 limit rate over 1000000 bytes/second"*) true ;; *) false ;; esac'

for bad in '' 2:00:00:00:00:01 '02:00:00:00:00:01 ' '02:00:00:00:00:01;true' \
	"02:00:00:00:00:01
\$(touch $t/ran)" "\$(touch $t/ran)
02:00:00:00:00:01"; do
	limit bad "$bad" 8
	check "no rule for '$bad'" '[ -z "$DOWN" ]'
done
check 'nothing was run' '[ ! -e "$t/ran" ]'

limit speed 02:00:00:00:00:01 "8
\$(touch $t/ran)"
check 'no rule for a speed of two lines' '[ -z "$DOWN" ] && [ ! -e "$t/ran" ]'

echo "speed limits: $pass passed, $fail failed"
[ "$fail" = 0 ]
