'use strict';
'require baseclass';
'require dom';
'require rpc';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.fw as fw';

/*
 * Port forwards (fw4 "redirect" sections with target DNAT) and NAT rules
 * ("nat" sections): the editors and the facts Settings > Policy Engine >
 * Port Forwarding and the Policy Table share. fw4 takes one address or
 * subnet and one port or range per forward; a list there makes it skip the
 * whole section, so several sources need an object. Licensed to the public
 * under the Apache License 2.0.
 */

const callHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
const callPorts = rpc.declare({ object: 'zentra.sec', method: 'ports', expect: { ports: [] } });

const list = data.splitList;
const one = (v) => list(v)[0] || '';
const isPF = (s) => (s.target || 'DNAT').toUpperCase() == 'DNAT';
const proto = (v) => v.proto == 'custom' ? v.proto_custom : v.proto;
const hasPorts = (v) => /tcp|udp/.test(proto(v));
const vProto = (v) => v && list(v).every((x) => /^[a-z][a-z0-9-]*$|^\d{1,3}$/i.test(x)) ? null : _('Protocol names or numbers, e.g. esp gre 47.');
const OTHER = '-';

const NAT = [ [ 'MASQUERADE', _('Router\'s Address') ], [ 'SNAT', _('Fixed Address') ], [ 'ACCEPT', _('Keep the Source Address') ] ];

/* { devices: [ { ip, name } ], open: [ { proto, port, name } ] } for the editors */
function around() {
	return Promise.all([ set.leases(), set.quiet(callHints(), {}), set.quiet(callPorts(), []) ]).then(([ leases, hints, open ]) => {
		const by = new Map();
		const add = (ip, name) => { if (data.isIp(ip) && !data.isLinkLocal(ip) && (!by.has(ip) || (name && !by.get(ip)))) by.set(ip, name || ''); };

		(leases?.dhcp_leases || []).forEach((l) => add(l.ipaddr, l.hostname));
		(leases?.dhcp6_leases || []).forEach((l) => L.toArray(l.ip6addrs || l.ip6addr).forEach((a) => add(String(a).split('/')[0], l.hostname)));
		Object.values(hints || {}).forEach((h) => L.toArray(h.ipaddrs).concat(L.toArray(h.ip6addrs)).forEach((a) => add(a, String(h.name || '').replace(/\..*$/, ''))));

		/* the router's own addresses are no device to forward to */
		uci.sections('network', 'interface').forEach((s) => by.delete((set.cidr(s) || '').split('/')[0]));

		const wg = uci.sections('network', 'interface').filter((s) => set.VPN_PROTO.test(s.proto || '') && (s.listen_port || s.cortex_port))
			.map((s) => ({ proto: s.cortex_transport || 'udp', port: +(s.listen_port || s.cortex_port), name: `${_('VPN')} ${data.netLabel(s['.name'])}` }));

		return { open: (open || []).concat(wg), devices: [ ...by ].map(([ ip, name ]) => ({ ip, name }))
			.sort((a, b) => (a.ip.indexOf(':') >= 0) - (b.ip.indexOf(':') >= 0) || a.ip.localeCompare(b.ip, undefined, { numeric: true })) };
	});
}

/* the options of a forward from the form's values: what clashes() and save() read */
function forwardOf(v) {
	const p = proto(v);
	const six = v.dest_ip.indexOf(':') >= 0;

	return {
		src: v.src, dest: v.dest, dest_ip: v.dest_ip, family: six ? 'ipv6' : 'ipv4', proto: p,
		src_dport: hasPorts(v) && v.scope == 'port' ? v.src_dport.replace(':', '-') : null,
		dest_port: hasPorts(v) && v.scope == 'port' && v.dest_port != v.src_dport ? v.dest_port : null,
		src_ip: v.src_kind == 'ip' ? v.src_ip : null,
		src_mac: v.src_kind == 'mac' ? list(v.src_mac) : null,
		src_port: hasPorts(v) ? v.src_port : null,
		src_dip: v.src_dip || null
	};
}

/* clashes() -> sentences */
function clashText(m, f, sid, open) {
	return m.clashes(f, sid, open).map((c) => c.kind == 'router' ?
		(c.name ? _('The router itself answers on port %d (%s). With this forward that service is no longer reachable from there.').format(c.port, c.name)
			: _('The router itself answers on port %d. With this forward that service is no longer reachable from there.').format(c.port))
		: c.first ? _('"%s" already takes some of this traffic and is checked first.').format(c.name)
			: _('This forward takes traffic away from "%s", which is checked later.').format(c.name));
}

/* the internal port for an external port or range: the same range, or one port */
function vInner(v, a) {
	if (!v) return null;

	const o = fw.portRange(a.src_dport), i = fw.portRange(v);

	if (!i || set.vPort(v.replace(':', '-'))) return _('Enter a port or range (1-65535).');
	if (i[0] != i[1] && (!o || i[0] != o[0] || i[1] != o[1])) return _('A range keeps its port numbers: leave this empty, or enter one port.');

	return null;
}

return baseclass.extend({
	around, forwardOf, clashText, isPF, NAT,

	forwards: () => uci.sections('firewall', 'redirect').filter(isPF),

	/* a port forward; s: section or null; env: around() */
	editForward(m, s, env, back) {
		const f = new set.Form();
		const zones = m.zones().map((z) => [ z.name, m.label(z.name) ]);
		const so = fw.setOf(s);
		const objs = fw.objects(so?.name);
		const pk = s ? fw.protoKey(s) : fw.PROTO_DEFAULT;
		const ip = one(s?.dest_ip);
		const ends = s ? m.redirectEnds(s) : [ m.zone(set.WAN_ZONE) ? set.WAN_ZONE : zones[0]?.[0], 'lan' ];
		const dev = env.devices.map((d) => [ d.ip, d.name ? `${d.name} (${d.ip})` : d.ip ]);
		const known = dev.some(([ x ]) => x == ip);
		const sk = so ? 'object' : list(s?.src_mac).length ? 'mac' : list(s?.src_ip).length ? 'ip' : 'any';
		const warn = E('div');
		const all = s && !s.src_dport;

		f.input('name', _('Name'), s?.name || '', { placeholder: _('What is it for?'), validate: (v) => v ? null : _('Enter a name.') });
		f.check('enabled', _('Enabled'), s ? fw.on(s) : true);

		f.head(_('From'));
		f.select('src', _('Zone'), ends[0], zones, { help: _('Where the connections come from; normally the Internet.') });
		f.radios('src_kind', _('Allowed Sources'), sk, [ [ 'any', _('Anyone') ], [ 'ip', _('IP') ], [ 'mac', _('MAC') ], [ 'object', _('Object'), !objs.length ] ]);
		f.input('src_ip', '', list(s?.src_ip).join(' '), { show: (v) => v.src_kind == 'ip', placeholder: '203.0.113.0/24', validate: (v) => fw.vAddr1(v, true) });
		f.input('src_mac', '', list(s?.src_mac).join(' '), { show: (v) => v.src_kind == 'mac', placeholder: '02:00:00:00:00:01',
			validate: (v) => v && list(v).every((x) => data.MAC.test(x.replace(/^!/, ''))) ? null : _('MAC addresses like 02:00:00:00:00:01.'), help: _('Works only for devices on the zone\'s own network, not over the Internet.') });
		f.select('src_obj', '', so?.name || objs[0]?.[0] || '', objs, { show: (v) => v.src_kind == 'object', validate: fw.vObject });
		f.check('src_not', '', !!so?.neg, _('Everyone except this object'), { show: (v) => v.src_kind == 'object' });
		f.select('proto', _('Protocol'), pk, fw.PROTO);
		f.input('proto_custom', '', pk == 'custom' ? list(s.proto).join(' ') : '', { show: (v) => v.proto == 'custom', placeholder: 'gre', validate: vProto });
		f.radios('scope', _('External Port'), all ? 'all' : 'port', [ [ 'port', _('Port or Range') ], [ 'all', _('All Ports') ] ], { show: hasPorts });
		f.input('src_dport', '', s?.src_dport || '', { show: (v) => hasPorts(v) && v.scope == 'port', placeholder: '8080', validate: (v) => set.vPort((v || '').replace(':', '-'), true) });

		f.head(_('To'));
		f.select('dev', _('Internal Device'), !s ? (dev[0]?.[0] || OTHER) : known ? ip : OTHER, dev.concat([ [ OTHER, _('Other address') ] ]),
			{ help: _('Give the device a fixed address under DNS & DHCP, so the forward keeps working.') });
		f.input('ip', _('IP Address'), known ? '' : ip, { show: (v) => v.dev == OTHER, placeholder: '192.168.1.20',
			validate: (v) => (data.isIp(v) ? null : _('Enter the device\'s IPv4 or IPv6 address.')) });
		f.input('dest_port', _('Internal Port'), s?.dest_port || '', { show: (v) => hasPorts(v) && v.scope == 'port', placeholder: _('same'), validate: vInner });
		f.text('', warn);

		f.head(_('Options'));
		f.check('reflection', _('Hairpin NAT'), s ? s.reflection != '0' : true, _('Also works from inside, through the public address'),
			{ show: (v) => m.zone(v.src)?.masq == '1' });
		fw.extraRows(f, s);
		f.select('dest', _('Destination Zone'), s ? (s.dest ?? '') : 'lan', [ [ '', _('Automatic') ] ].concat(zones), { adv: true });
		f.input('src_dip', _('External Address'), one(s?.src_dip), { adv: true, placeholder: _('any address of the router'), validate: (v) => fw.vAddr1(v),
			help: _('Only connections made to this address; useful with several public addresses.') });
		f.input('src_port', _('Source Port'), s?.src_port || '', { adv: true, show: hasPorts, placeholder: _('any'), validate: (v) => set.vPort((v || '').replace(':', '-')) });
		f.select('reflection_src', _('Hairpin Source'), s?.reflection_src || 'internal', [ [ 'internal', _('Router\'s local address') ], [ 'external', _('Router\'s public address') ] ],
			{ adv: true, show: (v) => v.reflection, help: _('The address the internal device sees for hairpin connections.') });
		f.multi('reflection_zone', _('Hairpin Zones'), list(s?.reflection_zone), zones, { adv: true, show: (v) => v.reflection, help: _('None picked: only the destination zone.') });

		const take = (v) => forwardOf(Object.assign({}, v, { dest_ip: v.dev == OTHER ? v.ip : v.dev }));
		const check = () => {
			const v = f.values();
			const o = take(v);
			const t = [];

			if (hasPorts(v) ? v.scope == 'all' : proto(v) == 'all')
				t.push(_('Every port not used by an earlier forward goes to this device, so it is fully open to the source zone.'));
			/* nothing to compare before a port is entered */
			if (v.enabled && (hasPorts(v) && v.scope != 'all' ? o.src_dport && !set.vPort(o.src_dport) : true))
				t.push(...clashText(m, o, s?.['.name'], env.open));

			dom.content(warn, t.map((x) => E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [ x ]) ])));
		};

		f.node.addEventListener('cortex-form-change', check);
		check();

		return fw.host(m, s ? (s.name || _('Port Forward')) : _('Create Port Forward'), {
			creating: !s, saveLabel: !s ? _('Add') : null, form: f,
			save: (v) => {
				const sid = s ? s['.name'] : uci.add('firewall', 'redirect');
				const put = (k, x) => set.put('firewall', sid, k, x);
				const o = take(v);

				if (o.src_ip && !o.src_ip.startsWith('!') && fw.family(o.src_ip) != (o.family == 'ipv6' ? 6 : 4))
					throw new Error(_('The allowed source and the internal device use different IP versions.'));
				if (o.src_dip && fw.family(o.src_dip) != (o.family == 'ipv6' ? 6 : 4))
					throw new Error(_('The external address and the internal device use different IP versions.'));

				put('name', v.name);
				put('enabled', v.enabled ? (s?.enabled == '1' ? '1' : null) : '0');
				put('target', s && !s.target ? null : 'DNAT');
				[ 'src', 'src_dport', 'dest_ip', 'src_ip', 'src_mac', 'src_port', 'src_dip' ].forEach((k) => put(k, o[k]));
				put('dest', v.dest);
				/* one port kept as typed when it repeats the external one */
				put('dest_port', o.dest_port ?? (s?.dest_port && s.dest_port == o.src_dport ? s.dest_port : null));
				put('proto', fw.protoVal(s, o.proto));
				if ((s?.family || 'ipv4') != o.family || !s) put('family', o.family);
				fw.putObject(sid, so, v.src_kind == 'object' ? { name: v.src_obj, dir: 'src', neg: v.src_not } : null);

				if (v.reflection != (s ? s.reflection != '0' : true)) put('reflection', v.reflection ? null : '0');
				put('reflection_src', v.reflection && v.reflection_src == 'external' ? 'external' : null);
				put('reflection_zone', v.reflection ? v.reflection_zone : null);
				fw.saveExtra(sid, s, v);
			},
			remove: s ? () => uci.remove('firewall', s['.name']) : null,
			removeLabel: _('Remove Port Forward'),
			removeText: s ? _('Remove the port forward %s? Open connections may last until they are closed.').format(s.name || '') : null
		}, back);
	},

	/* a NAT rule (fw4 "nat"): what source address traffic leaves with */
	editNat(m, s, back) {
		const f = new set.Form();
		const zones = m.zones().map((z) => [ z.name, m.label(z.name) ]);
		const pk = s?.proto ? fw.protoKey(s) : 'all';
		const target = (s?.target || 'MASQUERADE').toUpperCase();

		f.input('name', _('Name'), s?.name || '', { validate: (v) => v ? null : _('Enter a name.') });
		f.check('enabled', _('Enabled'), s ? fw.on(s) : true);

		f.head(_('Traffic'));
		f.select('src', _('Leaving Through'), s ? (s.src || fw.ANY) : set.WAN_ZONE, zones.concat([ [ fw.ANY, _('Any Zone') ] ]));
		f.input('src_ip', _('Source'), one(s?.src_ip), { placeholder: _('any'), validate: (v) => fw.vAddr1(v) });
		f.input('dest_ip', _('Destination'), one(s?.dest_ip), { placeholder: _('any'), validate: (v) => fw.vAddr1(v) });
		f.select('proto', _('Protocol'), pk, fw.PROTO);
		f.input('proto_custom', '', pk == 'custom' ? list(s.proto).join(' ') : '', { show: (v) => v.proto == 'custom', placeholder: 'gre', validate: vProto });
		f.input('src_port', _('Source Port'), s?.src_port || '', { show: hasPorts, placeholder: _('any'), validate: (v) => set.vPort((v || '').replace(':', '-')) });
		f.input('dest_port', _('Destination Port'), s?.dest_port || '', { show: hasPorts, placeholder: _('any'), validate: (v) => set.vPort((v || '').replace(':', '-')) });

		f.head(_('Translation'));
		f.radios('target', _('New Source'), target, NAT, { help: _('Keep the Source Address makes an exception from the zone\'s masquerading.') });
		f.input('snat_ip', _('Address'), one(s?.snat_ip), { show: (v) => v.target == 'SNAT', placeholder: '203.0.113.5',
			validate: (v, a) => !v && !(hasPorts(a) && a.snat_port) ? _('Enter an address.') : v && !data.isIp(v) ? _('Enter one IPv4 or IPv6 address.') : null,
			help: _('Must be an address of this router, or replies will not come back.') });
		f.input('snat_port', _('Port'), s?.snat_port || '', { show: (v) => v.target == 'SNAT' && hasPorts(v), placeholder: _('unchanged'), validate: (v) => set.vPort((v || '').replace(':', '-')) });
		f.radios('family', _('IP Version'), s?.family || 'ipv4', fw.FAMILIES, { validate: (v, a) => {
			const fam = [ a.src_ip, a.dest_ip, a.target == 'SNAT' ? a.snat_ip : '' ].filter(Boolean).map(fw.family);

			return fam.some((x) => (v == 'ipv4' && x == 6) || (v == 'ipv6' && x == 4)) || new Set(fam).size > 1 ? _('The addresses do not match the IP version.') : null;
		} });
		fw.extraRows(f, s);
		f.input('device', _('Network Device'), s?.device || '', { adv: true, placeholder: _('any'), validate: (v) => !v || /^[A-Za-z0-9_.@-]{1,15}$/.test(v) ? null : _('One device name such as eth1 or tun0.') });

		return fw.host(m, s ? (s.name || _('NAT Rule')) : _('Create NAT Rule'), {
			creating: !s, saveLabel: !s ? _('Add') : null, form: f,
			save: (v) => {
				const sid = s ? s['.name'] : uci.add('firewall', 'nat');
				const put = (k, x) => set.put('firewall', sid, k, x);
				const p = proto(v), hp = hasPorts(v);

				put('name', v.name);
				put('enabled', v.enabled ? (s?.enabled == '1' ? '1' : null) : '0');
				put('target', v.target);
				put('src', v.src);
				[ 'src_ip', 'dest_ip', 'device' ].forEach((k) => put(k, v[k]));
				[ 'src_port', 'dest_port' ].forEach((k) => put(k, hp ? v[k].replace(':', '-') : null));
				put('snat_ip', v.target == 'SNAT' ? v.snat_ip : null);
				put('snat_port', v.target == 'SNAT' && hp ? v.snat_port.replace(':', '-') : null);
				/* unlike a rule, a NAT rule without a protocol matches all of them */
				if (p != (s?.proto ? fw.protoKey(s) : 'all') || p == 'custom') put('proto', p == 'all' ? null : list(p));
				if (v.family != (s?.family || 'ipv4')) put('family', v.family);
				fw.saveExtra(sid, s, v);
			},
			remove: s ? () => uci.remove('firewall', s['.name']) : null,
			removeLabel: _('Remove NAT Rule'),
			removeText: s ? _('Remove the NAT rule %s?').format(s.name || '') : null
		}, back);
	}
});
