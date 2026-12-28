#!/bin/sh
# Run ON a router with zentra-cloud installed and mode 'view': ask the handler
# for everything the cloud may ask, and look for the router's stored secrets in
# the answers. Prints counts only, never a value.
#   ssh root@ROUTER sh < leak.sh
umask 077
d=$(mktemp -d /tmp/zleak.XXXXXX) || exit 1
H=/usr/libexec/zentra-cloud-rpc

# the secrets, collected here without the connector's help
{
	uci -q show | grep -E "\.(key|key[1-4]|password|psk|sae_password|private_key|preshared_key|secret|auth_secret|token|[a-z_]*_token)=" |
		sed "s/^[^=]*=//; s/^'//; s/'$//"
	for f in /etc/openvpn/zentra/*/auth; do [ -f "$f" ] && sed -n 2p "$f"; done
	cat /etc/openvpn/zentra/*/askpass /etc/zentra-cloud.key /etc/zentra-cloud.key.shared 2>/dev/null
	cut -d' ' -f1 /var/run/zentra-cloud/claim 2>/dev/null
	sed -n 's/^root:\([^:]*\):.*/\1/p' /etc/shadow
} | awk 'length($0) >= 6 && substr($0,1,1) != "/" && substr($0,1,3) != "$p$"' | sort -u > "$d/secrets"

n=0
ask() {
	n=$((n + 1))
	echo "$1" | $H > "$d/a$n"
	[ -s "$d/a$n" ] || echo "NO ANSWER: $1"
}
rpc() { a=$3; [ -n "$a" ] || a='{}'; ask "{\"id\":\"t\",\"op\":\"rpc\",\"batch\":{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"x\",\"$1\",\"$2\",$a]}}"; }

for c in adblock-fast banip cortex cortex-chanai cortex-latency cortex-led cortex-limit cortex-multiwan cortex-speedtest cortex-tasks \
	ddns dhcp dropbear firewall https-dns-proxy luci network nlbwmon sqm system uhttpd upnpd wireless zentra-update; do
	rpc uci get "{\"config\":\"$c\"}"
done
for c in "system board" "system info" "network.interface dump" "network.wireless status" "luci getBuiltinEthernetPorts" "luci getTimezones" "luci getFeatures" \
	"luci-rpc getNetworkDevices" "luci-rpc getWirelessDevices" "luci-rpc getHostHints" "luci-rpc getDHCPLeases" "luci.wireguard getWgInstances" \
	"uci changes" "cortex.live sample" "cortex.health status" "cortex.hw offload" "cortex.isp status" "cortex.clientid list" "cortex.clientid get_settings" \
	"cortex.latency status" "cortex.multiwan status" "cortex.setup status" "cortex.speedtest status" "cortex.speedtest get_schedule" "cortex.speedtest history" \
	"cortex.chanai status" "cortex.chanai get_settings" "cortex.chanai history" "zentra.net status" "zentra.sec ports" "zentra.sec routes" "zentra.sec threat" \
	"zentra.sec threat_lists" "zentra.system status" "zentra.system services" "zentra.system tasks" "zentra.system ssh_keys" "zentra.system processes" \
	"zentra.system connections" "zentra.update status" "zentra.vpn status" "zentra.wan ddns_status" "zentra.wan upnp_status"; do
	rpc ${c% *} ${c#* }
done
rpc iwinfo info '{"device":"phy0-ap0"}'
rpc iwinfo assoclist '{"device":"phy0-ap0"}'
rpc luci.adblock-fast getInitStatus '{"name":"adblock-fast"}'
rpc service list '{"name":"https-dns-proxy"}'
rpc service list '{}'
# the cloud's own setting, key and claim code: never answered
for c in 'zentra.cloud status {}' 'uci get {"config":"zentra-cloud"}' 'file read {"path":"/var/run/zentra-cloud/claim"}'; do
	set -- $c
	rpc "$1" "$2" "$3"
	grep -q 'result[^0-9]*\[ 6 \]' "$d/a$n" || echo "NOT REFUSED: $1 $2"
done
rpc file read '{"path":"/proc/stat"}'
rpc file exec '{"command":"/sbin/logread"}'
rpc file exec '{"command":"/bin/dmesg","params":["-r"]}'
rpc file exec '{"command":"/sbin/ip","params":["-4","route","show","table","all"]}'
for c in /sbin/logread '/bin/dmesg -r' '/usr/libexec/zentra-traffic periods' '/usr/libexec/zentra-traffic download -g mac,proto,port -o -rx_bytes'; do
	ask "{\"id\":\"t\",\"op\":\"exec\",\"command\":\"$c\"}"
done
for p in dashboard topology devices clients ports insights logs menu settings/overview settings/wifi settings/wifi/chanai settings/networks \
	settings/network/dns settings/internet/connections settings/internet/ddns settings/internet/upnp settings/vpn settings/cybersecure \
	settings/policy/zones settings/policy/objects settings/policy/table settings/policy/forwards settings/policy/routing settings/management \
	settings/system/access settings/system/lights settings/system/backup settings/system/firmware settings/system/schedule \
	settings/system/services settings/system/diagnostics; do
	ask "{\"id\":\"t\",\"op\":\"page\",\"path\":\"/cgi-bin/luci/admin/$p\"}"
	grep -q '"status": *200' "$d/a$n" || echo "page $p: $(head -c 80 "$d/a$n")"
done

echo "secrets looked for: $(wc -l < "$d/secrets")"
echo "answers checked: $n ($(cat "$d"/a* | wc -c) bytes)"
leaks=0
i=1
while [ $i -le $n ]; do
	if grep -qF -f "$d/secrets" "$d/a$i"; then leaks=$((leaks + 1)); echo "LEAK in answer $i: $(head -c 60 "$d/a$i")" | cut -c1-30; fi
	i=$((i + 1))
done
sid=$(cat /var/run/zentra-cloud/session 2>/dev/null)
echo "answers with a secret: $leaks"
# stored user names, as words, in everything but the pages (masked in logs and data)
{
	uci -q show | grep -E "\.(username|user|identity|anonymous_identity)=" | sed "s/^[^=]*=//; s/^'//; s/'$//"
	for f in /etc/openvpn/zentra/*/auth; do [ -f "$f" ] && sed -n 1p "$f"; done
} | awk 'length($0) >= 3' | sort -u | while read -r u; do
	grep -q "^$u:" /etc/passwd && continue
	case "$u" in root|admin|user|guest|anonymous|owner) continue;; esac
	printf '%s\n' "$u"
done > "$d/users"
named=0
i=1
while [ $i -le $n ]; do
	if ! grep -q 'text/html' "$d/a$i" && grep -qwF -f "$d/users" "$d/a$i"; then named=$((named + 1)); fi
	i=$((i + 1))
done
echo "user names looked for: $(wc -l < "$d/users"), answers with one: $named"
echo "answers with the session id: $([ -n "$sid" ] && grep -lF "$sid" "$d"/a* | wc -l)"
echo "masked fields seen: $(cat "$d"/a* | grep -o '\*\*\*\*\*\*\*\*' | wc -l)"
echo "answers the session refused (code 6): $(grep -l '"result": \[ 6 \]' "$d"/a* | wc -l)"
echo "calls the router did not answer with data: $(grep -cE '\\\\\\"result\\\\\\": *\\[ [1-9]|\\\\\\"error' "$d"/a* 2>/dev/null | grep -vc ':0$')"
grep -lE 'result[^0-9a-z]+[1-9]|\\\\"error' "$d"/a* 2>/dev/null | while read f; do head -c 200 "$f"; echo; done | head -12
echo "calls that failed: $(grep -L '"status": *200' "$d"/a* | wc -l)"
rm -f "$d"/a* "$d/secrets" "$d/users"
rmdir "$d"
