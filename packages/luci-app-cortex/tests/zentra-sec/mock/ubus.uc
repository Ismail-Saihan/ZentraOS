// ubus stand-in: the interfaces the zone lookups need (documentation addresses)
'use strict';

const dump = { interface: [
	{ interface: 'lan', up: true, l3_device: 'br-lan', device: 'br-lan', 'ipv4-address': [ { address: '192.0.2.1', mask: 24 } ], 'ipv6-address': [], 'ipv6-prefix-assignment': [], route: [], data: {} },
	{ interface: 'wan', up: true, l3_device: 'eth1', device: 'eth1', 'ipv4-address': [ { address: '203.0.113.9', mask: 24 } ], 'ipv6-address': [], 'ipv6-prefix-assignment': [], route: [], data: {} }
] };

return {
	error: () => null,
	connect: () => ({ call: (o, m) => o == 'network.interface' ? dump : {}, disconnect: () => true })
};
