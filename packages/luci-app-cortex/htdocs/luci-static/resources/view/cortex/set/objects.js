'use strict';
'require view';
'require dom';
'require uci';
'require cortex.set as set';
'require cortex.data as data';
'require cortex.fw as fw';

/*
 * Settings > Policy Engine > Objects: named groups of devices (MAC
 * addresses), IP addresses, networks or ports, kept as fw4 ipset sections.
 * A firewall policy can match one object as its source or destination, a
 * port forward as its allowed sources. Licensed to the public under the
 * Apache License 2.0.
 */

const KINDS = [ [ 'mac', _('Devices') ], [ 'ip', _('IP Addresses') ], [ 'net', _('Networks') ], [ 'port', _('Ports') ] ];
const KNAME = Object.fromEntries(KINDS);
const HINT = { mac: '02:00:00:00:00:01', ip: '192.168.1.20', net: '10.0.0.0/8', port: '443' };
const list = data.splitList;
const isV6 = (s) => s?.family == 'ipv6' || s?.family == '6';

/* is x a member of kind k (an address of the IP version six)? */
function member(k, x, six) {
	if (k == 'mac') return data.MAC.test(x);
	if (k == 'port') return /^\d{1,5}$/.test(x) && +x >= 1 && +x <= 65535;
	if (x[0] == '!' || x.indexOf('-') >= 0 || fw.family(x) != (six ? 6 : 4)) return false;

	return (x.indexOf('/') >= 0) == (k == 'net');
}

/* the set's kind from its match: "src_mac" -> mac; '' for a combination
   (such as address and port), which is kept as it is */
function kindOf(s) {
	const m = L.toArray(s.match);

	return m.length > 1 ? '' : (/(mac|net|ip|port)$/.exec(m[0] || '') || [ , 'ip' ])[1];
}

return view.extend({
	load() {
		return Promise.all([ fw.load(), set.leases() ]);
	},

	render([ m, leases ]) {
		this.m = m;
		this.leases = (leases?.dhcp_leases || []).filter((l) => l.macaddr);
		this.root = E('div', { 'class': 'u-set' });
		this.list();

		return this.root;
	},

	/* the policies and port forwards that match the object */
	users: (name) => uci.sections('firewall', 'rule').concat(uci.sections('firewall', 'redirect')).filter((r) => fw.setOf(r)?.name == name),

	list() {
		const sets = uci.sections('firewall', 'ipset');
		const host = (mac) => this.leases.filter((l) => l.macaddr.toLowerCase() == mac.toLowerCase())[0]?.hostname;

		dom.content(this.root, [
			set.box(null, null, [
				set.info(_('An object names a group of devices, addresses, networks or ports once, so policies and port forwards can match the whole group.')),
				set.table([
					[ _('Name'), (s) => E('strong', {}, [ s.name || '-' ]) ],
					[ _('Type'), (s) => { const k = kindOf(s); return k ? `${KNAME[k]}${isV6(s) && k != 'mac' && k != 'port' ? ' (IPv6)' : ''}` : _('Combination'); } ],
					[ _('Members'), (s) => {
						const e = kindOf(s) ? list(s.entry) : L.toArray(s.entry);
						const t = e.slice(0, 3).map((x) => kindOf(s) == 'mac' && host(x) ? `${host(x)} (${x})` : x);

						return s.loadfile ? _('From a file') : e.length > 3 ? `${t.join(', ')} +${e.length - 3}` : t.join(', ') || '-';
					} ],
					[ _('Used By'), (s) => this.users(s.name).map((r) => r.name || _('Unnamed policy')).join(', ') || '-' ],
					[ _('Description'), (s) => s.comment || '-' ],
					[ _('Status'), (s) => set.status(s.enabled != '0') ]
				], sets, (s) => this.edit(s), _('No objects yet.')),
				set.links([ [ _('Create New Object'), () => this.edit(null) ], [ _('Policy Table'), L.url('admin/settings/policy/table') ] ])
			])
		]);
	},

	edit(s) {
		const f = new set.Form();
		const kind = s ? kindOf(s) : 'mac';
		const ent = list(s?.entry);
		const nets = set.lans().map((i) => set.subnet(i)).filter(Boolean);
		const known = { mac: this.leases.map((l) => [ l.macaddr.toLowerCase(), `${l.hostname || l.ipaddr} (${l.macaddr.toLowerCase()})` ]),
			ip: this.leases.map((l) => [ l.ipaddr, `${l.hostname || l.macaddr} (${l.ipaddr})` ]), net: nets.map((n) => [ n, n ]), port: [] };
		const pick = (k) => ent.filter((x) => known[k].some(([ v ]) => v == x.toLowerCase()));
		const others = (k) => ent.filter((x) => pick(k).indexOf(x) < 0);
		const used = s ? this.users(s.name) : [];
		/* the pick lists hold IPv4 addresses only */
		const picks = (v) => v.kind == 'mac' || v.family != 'ipv6';

		f.input('name', _('Name'), s?.name || '', { validate: (v) => !/^[a-zA-Z_][a-zA-Z0-9_]{0,30}$/.test(v) ? _('Use 1-31 letters, digits or underscores, not starting with a digit.')
			: uci.sections('firewall', 'ipset').some((x) => x.name == v && x['.name'] != s?.['.name']) ? _('This name is taken.') : null });
		f.input('comment', _('Description'), s?.comment || '', { validate: (v) => v.length > 120 || /["\\]/.test(v) ? _('At most 120 characters, without quotes or backslashes.') : null });

		if (kind) {
			f.radios('kind', _('Type'), kind, KINDS.map(([ k, t ]) => [ k, t, s && k != kind ]),
				{ help: s ? _('The type of an existing object stays as created.') : null });
			f.radios('family', _('IP Version'), isV6(s) ? 'ipv6' : 'ipv4', [ [ 'ipv4', 'IPv4', s && isV6(s) ], [ 'ipv6', 'IPv6', s && !isV6(s) ] ], { show: (v) => v.kind == 'ip' || v.kind == 'net' });

			KINDS.forEach(([ k ]) => {
				if (known[k].length)
					f.multi(`pick_${k}`, k == 'mac' ? _('Clients') : k == 'net' ? _('Networks') : _('Known Addresses'), k == kind ? pick(k).map((x) => x.toLowerCase()) : [],
						known[k], { show: (v) => v.kind == k && picks(v) });
				f.input(`more_${k}`, known[k].length ? _('Others') : _('Members'), k == kind ? others(k).join(' ') : '', { show: (v) => v.kind == k, placeholder: HINT[k],
					help: _('Separate entries with spaces.'),
					validate: (v, a) => {
						const bad = list(v).filter((x) => !member(k, x, a.family == 'ipv6'));

						return bad.length ? _('Not valid here: %s').format(bad.join(', '))
							: !list(v).length && !(picks(a) && a[`pick_${k}`]?.length) && !s?.loadfile && !+s?.timeout ? _('Add at least one member.') : null;
					} });
			});
		}
		else
			f.text(_('Members'), L.toArray(s.entry).join(', ') || '-', { help: _('This object combines several values per entry. Its members are kept as they are.') });

		f.check('enabled', _('Enabled'), s ? s.enabled != '0' : true, null, { validate: (v) => !v && used.length ? _('Policies that use this object would stop working: %s.').format(used.map((r) => r.name || _('Unnamed policy')).join(', ')) : null });
		f.fold();
		f.input('timeout', _('Entry Lifetime'), +s?.timeout ? s.timeout : '', { adv: true, placeholder: _('forever'), validate: fw.vNum, help: _('Seconds after which entries added while the router runs are forgotten.') });
		f.input('maxelem', _('Size Limit'), +s?.maxelem ? s.maxelem : '', { adv: true, placeholder: _('no limit'), validate: (v, a) => fw.vNum(v) || (v && s && +v < ent.length ? _('The object already has more members.') : null) });

		fw.host(this.m, s ? s.name : _('Create New Object'), {
			creating: !s, saveLabel: !s ? _('Add') : null, form: f,
			save: (v) => {
				const sid = s ? s['.name'] : uci.add('firewall', 'ipset');
				const put = (k, x) => set.put('firewall', sid, k, x);

				/* everything that matches the object follows a new name */
				if (s && v.name != s.name)
					used.forEach((r) => fw.putObject(r['.name'], fw.setOf(r), Object.assign(fw.setOf(r), { name: v.name })));

				put('name', v.name);
				put('comment', v.comment);

				if (kind) {
					const entries = (picks(v) ? v[`pick_${v.kind}`] || [] : []).concat(list(v[`more_${v.kind}`]));
					/* keep the stored spelling of unchanged members (MAC case) */
					const kept = [ ...new Set(entries.map((x) => ent.filter((e) => e.toLowerCase() == x.toLowerCase())[0] || x)) ];

					if (!(kept.length == ent.length && kept.every((x) => ent.indexOf(x) >= 0))) put('entry', kept);
				}

				put('enabled', v.enabled ? (s?.enabled == '1' ? '1' : null) : '0');
				[ 'timeout', 'maxelem' ].forEach((k) => { if (v[k] || +s?.[k]) put(k, v[k]); });

				if (!s) {
					put('match', [ v.kind == 'port' ? 'dest_port' : `src_${v.kind}` ]);
					if (v.kind == 'ip' || v.kind == 'net') put('family', v.family);
				}
			},
			remove: s ? () => {
				if (used.length)
					throw new Error(_('In use by %s. Change those first.').format(used.map((r) => r.name || _('Unnamed policy')).join(', ')));

				uci.remove('firewall', s['.name']);
			} : null,
			removeLabel: _('Remove Object'),
			removeText: s ? _('Remove the object %s?').format(s.name) : null
		}, () => this.list());
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
