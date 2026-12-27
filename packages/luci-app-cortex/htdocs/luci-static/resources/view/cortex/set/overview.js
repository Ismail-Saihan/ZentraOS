'use strict';
'require view';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.vlanui as vlanui';
'require cortex.wg as wg';

/*
 * Settings > Overview, the 10.6 inventory: one collapsible box per area
 * (WiFi, Networks, VPN Server) with its table and shortcuts. Internet has
 * its own page. Everything is edited on the area's own page.
 * Licensed to the public under the Apache License 2.0.
 */

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'network', 'dhcp', 'firewall', 'wireless', 'system' ]), set.ifaces(), set.leases(),
			L.resolveDefault(data.wireless(), null) ]);
	},

	render([ , , ifaces, leases, wireless ]) {
		const live = {};
		const host = uci.get('system', '@system[0]', 'hostname') || _('This router');
		const S = (p) => L.url('admin/settings', p);
		const lname = data.netLabel;
		const dhcp = set.dhcpOf;
		const radios = {};
		const lst = leases.dhcp_leases || [];
		const vlans = vlanui.model();
		const capacity = (s) => {
			const d = dhcp(s['.name']), sub = set.subnet(s);
			if (!set.dhcpOn(d) || !sub)
				return null;
			/* dnsmasq's pool: an empty start or limit is the default */
			const { first, size } = set.dhcpPool(data.ip2n(sub.split('/')[0]), d);
			if (!Number.isFinite(first) || !(size >= 1))
				return null;
			const used = lst.filter((lease) => {
				const ip = data.ip2n(lease.ipaddr || '');
				return ip != null && ip >= first && ip < first + size && data.inCidr(ip, sub);
			}).length;
			return { used, limit: size };
		};

		ifaces.forEach((i) => live[i.interface] = i);
		uci.sections('wireless', 'wifi-device').forEach((d) => radios[d['.name']] = d);

		const ssids = {};

		/* a station is the WiFi Internet connection (Settings › Internet), not a WiFi network of this router */
		uci.sections('wireless', 'wifi-iface').filter((s) => s.mode != 'sta').forEach((s) => (ssids[s.ssid || '?'] ??= []).push(s));

		const servers = wg.servers();

		return E('div', { 'class': 'u-set u-ov' }, [
			set.box(_('WiFi'), 'wifi', set.table([
				[ _('Name'), (l) => l[0].ssid || '?' ],
				[ _('Network'), (l) => L.toArray(l[0].network).map(data.netLabel).join(', ') ],
				/* match the live interface by its UCI section, not by ssid/mode:
				 * once an AP is up, iwinfo overwrites w.mode ("Master") and
				 * w.ssid with runtime values, so ssid/mode comparisons fail
				 * (as the WiFi page does, wifi.js) */
				[ _('Broadcasting APs'), (l) => wireless?.wifaces ? ((l[0].mode || 'ap') == 'ap' &&
					wireless.wifaces.some((w) => w.up && l.some((s) => s['.name'] == w.section)) ? 1 : 0) : null ],
				[ _('Radio Band'), (l) => E('span', { 'class': 'u-chips-ro' }, l.map((s) => set.chip(data.BAND[radios[s.device]?.band] || s.device, s.disabled == '1' ? 'off' : ''))) ],
				[ _('Clients'), (l) => (wireless?.wifaces || []).filter((w) => l.some((s) => s['.name'] == w.section)).reduce((sum, w) => sum + w.clients.length, 0) ],
				[ _('Security'), (l) => Array.from(new Set(l.map((s) => set.SEC_NAME[s.encryption || 'none'] || s.encryption))).filter(Boolean).join(', ') ]
			], Object.values(ssids), () => location.href = S('wifi'),
			Object.keys(radios).length ? _('No WiFi networks yet.') : _('This router has no WiFi radios.')),
			[ Object.keys(radios).length && [ _('Create New'), `${S('wifi')}#new` ], [ _('Manage'), S('wifi') ] ], 'ov-wifi'),

			set.box(_('Networks'), 'network', set.table([
				[ _('Name'), (s) => set.status(live[s['.name']]?.up, lname(s['.name'])) ],
				[ _('VLAN ID'), (s) => vlans?.vidOfNet(s['.name']) ],
				[ _('Router'), () => host ],
				[ _('Subnet'), (s) => set.subnet(s) ],
				[ _('IPv6 Subnet'), (s) => { const p = (live[s['.name']]?.['ipv6-prefix-assignment'] || [])[0]; return p ? `${p.address}/${p.mask}` : null; } ],
				[ _('DHCP'), (s) => set.dhcpOn(dhcp(s['.name'])) ? _('Server') : _('None') ],
				[ _('IP Leases'), (s) => { const pool = capacity(s); return pool ? `${pool.used} / ${pool.limit}` : null; } ],
				[ _('Available'), (s) => { const pool = capacity(s); return pool ? Math.max(0, pool.limit - pool.used) : null; } ]
			], set.lans(), () => location.href = S('networks'), _('No local networks.')),
			[ [ _('Create New'), `${S('networks')}#new` ], [ _('Manage'), S('networks') ] ], 'ov-net'),

			/* B01: the VPN table keeps its header when there is no server, as 10.6 */
			set.box(_('VPN Server'), 'lock', [ set.table([
				[ _('Name'), (s) => set.status(live[s['.name']]?.up, s['.name']) ],
				[ _('VPN Type'), () => 'WireGuard' ],
				[ _('Subnet'), (s) => L.toArray(s.addresses).filter((a) => a.indexOf(':') < 0).join(', ') ],
				[ _('IPv6 Subnet'), (s) => L.toArray(s.addresses).filter((a) => a.indexOf(':') >= 0).join(', ') ],
				[ _('Address'), (s) => (live[s['.name']]?.['ipv4-address'] || []).map((a) => a.address)[0] ],
				[ _('Port'), (s) => s.listen_port ],
				[ _('Interface'), (s) => s['.name'] ],
				[ _('Active Clients'), (s) => String(wg.peers(s['.name']).filter((p) => p.disabled != '1').length) ]
			], servers, () => location.href = S('vpn')), servers.length ? '' : E('div', { 'class': 'u-sempty' }, [ _('No VPN servers.') ]) ],
			[ [ _('Create New'), `${S('vpn')}#new` ], [ _('Manage'), S('vpn') ] ], 'ov-vpn')
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
