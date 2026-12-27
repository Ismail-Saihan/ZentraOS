#!/bin/sh
# netifd protocol "openvpn" (Settings > VPN): netifd runs OpenVPN itself, so
# an OpenVPN connection has a state, addresses and routes like every other
# interface. /usr/libexec/zentra-ovpn writes its configuration and reports
# its addresses when it is connected.

[ -n "$INCLUDE_ONLY" ] || {
	. /lib/functions.sh
	. ../netifd-proto.sh
	init_proto "$@"
}

proto_openvpn_init_config() {
	no_device=1
	available=1
	lasterror=1
	# read by zentra-ovpn; listed here so that netifd notices a change
	proto_config_add_string cortex_role
	proto_config_add_string cortex_rev
	proto_config_add_string cortex_scope
	proto_config_add_string cortex_transport
	proto_config_add_string cortex_port
	proto_config_add_string cortex_subnet
	proto_config_add_string cortex_dns_mode
	proto_config_add_string cortex_upnp
	proto_config_add_array 'cortex_subnets:list(string)'
	proto_config_add_array 'cortex_dns:list(string)'
	proto_config_add_array 'cortex_dns_server:list(string)'
	proto_config_add_array 'cortex_dns_domains:list(string)'
	proto_config_add_array 'cortex_vpn_nets:list(string)'
	proto_config_add_array 'cortex_vpn_macs:list(string)'
}

proto_openvpn_setup() {
	local config="$1"

	/usr/libexec/zentra-ovpn prepare "$config" || {
		proto_notify_error "$config" SETUP_FAILED
		proto_block_restart "$config"
		return 1
	}
	# Its log is in RAM, and every bad packet from the Internet adds to it: at
	# most 1 MB (2048 blocks), then OpenVPN goes on without writing. The
	# hourly "zentra-ovpn trim" makes room again.
	proto_run_command "$config" /bin/sh -c 'trap "" XFSZ; ulimit -f 2048; exec /usr/sbin/openvpn --config "$0"' "/var/run/zentra-ovpn/$config/conf"
}

proto_openvpn_teardown() {
	local config="$1"

	# a refused password: asking again and again can lock the account
	/usr/libexec/zentra-ovpn blocked "$config" && proto_block_restart "$config"
	proto_kill_command "$config"
}

[ -n "$INCLUDE_ONLY" ] || add_protocol openvpn
