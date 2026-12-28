#!/bin/sh
# The connector's rules, with the SDK's ucode.  UCODE_HOST=/root/hx21/host sh run.sh
set -e
here=$(cd "$(dirname "$0")" && pwd)
h=${UCODE_HOST:-/root/hx21/host}
t=$(mktemp -d)
mkdir "$t/zentra"
cp "$here"/../files/cloud.uc "$here"/../files/redact.uc "$t/zentra/"
LD_LIBRARY_PATH="$h/lib" "$h/bin/ucode" -L "$h/lib/ucode" -L "$t" "$here/test.uc"
