#!/bin/sh
# The connector's rules, with the SDK's ucode.  UCODE_HOST=/root/hx21/host sh run.sh
set -e
here=$(cd "$(dirname "$0")" && pwd)
h=${UCODE_HOST:-/root/hx21/host}
t=$(mktemp -d)
mkdir "$t/zentra"
trap 'rm -rf "${t:?}"' EXIT
cp "$here"/../files/cloud.uc "$here"/../files/manage.uc "$here"/../files/redact.uc "$here"/../files/identity.uc "$t/zentra/"
u() { LD_LIBRARY_PATH="$h/lib" "$h/bin/ucode" -L "$h/lib/ucode" -L "$t" "$@"; }
u "$here/test.uc"
u "$here/manage.uc"
u "$here/identity.uc" "$t"

# programs that need router-only modules: at least they compile
printf 'export function connect() {}; export function cursor() {};\n' > "$t/ubus.uc"
cp "$t/ubus.uc" "$t/uci.uc"
mkdir "$t/cortex"
cp "$here/../../luci-app-cortex/root/usr/share/ucode/cortex/ovpn.uc" \
	"$here/../../luci-app-cortex/root/usr/share/ucode/cortex/safeapply.uc" "$t/cortex/"
for f in handler rpcd.uc; do u -S -L "$here/../../cortex-common/files/lib" -c -o /dev/null "$here/../files/$f"; done
sh -n "$here/../files/init"

# the card's calls are all granted, and only reading is granted for reading
node -e '
const acl = require(process.argv[1])["zentra-cloud"], rpcd = require("fs").readFileSync(process.argv[2], "utf8");
const methods = [ ...rpcd.matchAll(/^\t([a-z_]+): \{$/gm) ].map((m) => m[1]).sort();
const granted = [ ...acl.read.ubus["zentra.cloud"], ...acl.write.ubus["zentra.cloud"] ].sort();
if (!methods.length || String(methods) != String(granted) || String(acl.read.ubus["zentra.cloud"]) != "status") { console.log("FAIL acl", methods, granted); process.exit(1); }
' "$here/../files/acl.json" "$here/../files/rpcd.uc"
