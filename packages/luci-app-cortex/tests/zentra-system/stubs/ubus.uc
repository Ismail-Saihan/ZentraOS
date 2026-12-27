// Host test stub of ucode's ubus module: one connection up, one down.
export function connect() {
	return {
		call: (o, m) => o == 'service' ? { dropbear: { instances: { i: { running: true } } } } :
			o == 'network.interface.wan' ? { up: true, l3_device: 'eth1', 'dns-server': [ '192.0.2.53' ] } :
			o == 'network.interface.wan2' ? { up: false } : null
	};
};
