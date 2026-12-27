'use strict';
'require baseclass';
'require uci';
'require cortex.data as data';
'require cortex.set as set';

/*
 * The UPnP settings (uci upnpd): read and staged writes. Rules are tried in
 * their order, and a port no rule allows is refused by the last one, which
 * save() always puts back. Licensed to the public under the Apache License 2.0.
 */

const CONF = 'upnpd';
const ALL = '0-65535';
const ANY = '0.0.0.0/0';
const isLast = (r) => r.action == 'deny' && (r.ext_ports || ALL) == ALL && (r.int_ports || ALL) == ALL && (r.int_addr || ANY) == ANY;

return baseclass.extend({
	CONF: CONF,

	read() {
		const s = uci.get(CONF, 'config') || {};

		return {
			enabled: s.enabled == '1',
			wan: s.external_iface || 'wan',
			lans: data.splitList([].concat(s.internal_iface || 'lan').join(' ')),
			upnp: s.enable_upnp != '0',
			natpmp: s.enable_natpmp != '0'
		};
	},

	rules: () => uci.sections(CONF, 'perm_rule').filter((r) => !isLast(r)),

	/* v: read()'s values */
	save(v) {
		if (!uci.get(CONF, 'config'))
			uci.add(CONF, 'upnpd', 'config');

		const put = (k, val) => set.put(CONF, 'config', k, val);

		put('enabled', v.enabled ? '1' : '0');
		put('external_iface', v.wan);
		put('internal_iface', v.lans.join(' '));
		put('enable_upnp', v.upnp ? '1' : '0');
		put('enable_natpmp', v.natpmp ? '1' : '0');
		/* a device opens ports to itself only, and never on IPv6 */
		put('secure_mode', '1');
		put('ipv6_disable', '1');
		this.last();
	},

	/* the rule that refuses everything else exists and is the last one */
	last() {
		const l = uci.sections(CONF, 'perm_rule');
		let end = l.filter(isLast).pop()?.['.name'];

		if (!end) {
			end = uci.add(CONF, 'perm_rule');
			uci.set(CONF, end, 'action', 'deny');
			uci.set(CONF, end, 'ext_ports', ALL);
			uci.set(CONF, end, 'int_addr', ANY);
			uci.set(CONF, end, 'int_ports', ALL);
			uci.set(CONF, end, 'comment', 'Refuse the rest');
		}

		const tail = uci.sections(CONF, 'perm_rule').pop()['.name'];

		if (tail != end)
			uci.move(CONF, end, tail, true);
	},

	/* r: the rule or null; v: { action, addr, ports, name } */
	saveRule(r, v) {
		const id = r ? r['.name'] : uci.add(CONF, 'perm_rule');
		const put = (k, val) => set.put(CONF, id, k, val);

		put('action', v.action);
		put('int_addr', v.addr || ANY);
		put('ext_ports', v.ports || ALL);
		put('int_ports', v.ports || ALL);
		put('comment', v.name);
		this.last();
	},

	removeRule: (r) => uci.remove(CONF, r['.name']),

	addrOf: (r) => !r?.int_addr || r.int_addr == ANY ? '' : r.int_addr,
	portsOf: (r) => !r?.ext_ports || r.ext_ports == ALL ? '' : r.ext_ports
});
