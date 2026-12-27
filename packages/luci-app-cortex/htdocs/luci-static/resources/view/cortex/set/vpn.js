'use strict';
'require view';
'require dom';
'require uci';
'require cortex.set as set';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.wg as wg';
'require cortex.wgtun as tun';
'require cortex.ovpn as ov';
'require cortex.zwan as zwan';

/*
 * Settings > VPN (UniFi Network 11.1): VPN Server (WireGuard servers on
 * this router and their clients), VPN Client and Site-to-Site (WireGuard
 * tunnels this router dials, cortex/wgtun.js). A server is a network
 * interface with proto wireguard in the LAN zone plus a rule opening its UDP
 * port from the WAN; each client is a wireguard_<iface> peer. Keys are made
 * on the router; a tunnel's private key is never shown again. Edits are
 * staged as UCI and used once they are confirmed under Unsaved Changes.
 * OpenVPN servers and clients (cortex/ovpn.js) are in the same
 * lists.
 * Licensed to the public under the Apache License 2.0.
 */

const enVal = (s, on) => on ? (s && s.disabled != '1' ? (s.disabled ?? null) : null) : '1';

/* a profile with its certificates; the router takes no larger one */
const FILE_MAX = 131072;

/* a status, for section sid of the network settings: what is saved is not in use before it is applied */
const stateText = (sid, text) => zwan.isNew('network', sid) ? zwan.WAITS :
	zwan.waits('network', sid) ? _('%s (change not applied yet)').format(text) : text;

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'network', 'firewall', 'dhcp' ]), wg.instances(), set.ifaces(), ov.status(), data.load(false, { bandwidth: false }).catch(() => null), ov.ddns(),
			zwan.loadWaiting() ]);
	},

	render([ , , live, ifaces, ovst, snap, ddns ]) {
		const wan = ifaces.filter((i) => i.interface == 'wan' && i.up)[0];

		this.live = live || {};
		this.ov = ovst || {};
		this.snap = snap;
		this.ddns = ddns;
		/* subnets other connections use now, which a new server must avoid */
		this.taken = ifaces.filter((i) => i.up).flatMap((i) => (i['ipv4-address'] || []).filter((a) => ov.servers().every((x) => x['.name'] != i.interface)).map((a) => `${a.address}/${a.mask}`));
		this.pfx6 = wg.lanPrefix(ifaces);
		/* behind CGNAT or a private WAN address nobody can reach the IPv4
		   address: clients connect to the router's IPv6 */
		const v4 = wan?.['ipv4-address']?.[0]?.address || '';
		const unreachable = data.isPrivate4(v4);

		this.wanIp = unreachable && this.pfx6 ? `${this.pfx6}::1` : v4;
		this.cgnat = unreachable;
		this.tab = [ 'client', 's2s' ].indexOf(location.hash.slice(1)) >= 0 ? location.hash.slice(1) : 'server';
		this.root = E('div', { 'class': 'u-set' });
		this.draw();
		if (location.hash == '#new') {
			history.replaceState(null, '', '#server');
			this.editServer(null);
		}
		data.poll(() => Promise.all([ wg.instances(), ov.all().length ? ov.status() : this.ov ]).then(([ l, o ]) => { this.live = l || {}; this.ov = o || {}; if (!this.root.contains(document.activeElement)) this.draw(); }), 10);

		return this.root;
	},

	draw() {
		const tabs = [ { id: 'server', label: _('VPN Server') }, { id: 'client', label: _('VPN Client') }, { id: 's2s', label: _('Site-to-Site VPN') } ];

		dom.content(this.root, [
			cui.cap(tabs, this.tab, (t) => { this.tab = t; history.replaceState(null, '', `#${t}`); this.draw(); }, 'u-stabs'),
			...(this.tab == 'server' ? this.serverTab() : this.tunnelTab(this.tab))
		]);
	},

	livePeer(iface, key) {
		return (this.live[iface]?.peers || []).filter((x) => x.public_key == key)[0];
	},

	handshake(iface, key) {
		return wg.handshake(this.livePeer(iface, key)?.latest_handshake);
	},

	/* received and sent since the tunnel started */
	transfer(iface, key) {
		const p = this.livePeer(iface, key);

		return p ? `↓ ${data.fmtBytes(+p.transfer_rx || 0)} · ↑ ${data.fmtBytes(+p.transfer_tx || 0)}` : null;
	},

	/* ----- OpenVPN: state and texts */

	st(n) { return ov.state(this.ov, n); },


	/* [ up, text ] of an OpenVPN connection */
	ovState(s) {
		const [ up, text ] = this.ovNow(s);

		return [ up && !zwan.isNew('network', s['.name']), stateText(s['.name'], text) ];
	},

	ovNow(s) {
		const x = this.st(s['.name']);

		if (s.cortex_vpn_off == '1') return [ false, _('Off by its schedule') ];
		if (s.disabled == '1') return [ false, _('Off') ];
		if (x.up) return [ true, s.cortex_role == 'server' ? _('On') : _('Connected') ];

		return [ false, x.reason ? _(x.reason.text) : _('Connecting…') ];
	},

	bytes: (x) => x && (x.rx || x.tx) ? `↓ ${data.fmtBytes(x.rx || 0)} · ↑ ${data.fmtBytes(x.tx || 0)}` : '-',
	since: (x) => x?.since ? data.ago(x.since) : '-',

	/* "LAN, Laptop, 2 more": who uses a VPN client */
	users(s) {
		const names = L.toArray(s.cortex_vpn_nets).map(data.netLabel)
			.concat(tun.devices(this.snap, L.toArray(s.cortex_vpn_macs)).filter((d) => L.toArray(s.cortex_vpn_macs).some((m) => m.toUpperCase() == d.mac)).map((d) => d.name));

		return !names.length ? _('Nobody') : names.length > 3 ? _('%s and %d more').format(names.slice(0, 2).join(', '), names.length - 2) : names.join(', ');
	},

	isOv: (s) => s.proto == ov.PROTO,

	serverTab() {
		const servers = wg.servers().concat(ov.servers());
		const peers = wg.servers().flatMap((s) => wg.peers(s['.name']).map((p) => ({ p, srv: s['.name'] })))
			.concat(ov.servers().flatMap((s) => ov.people(s['.name']).map((p) => ({ p, srv: s['.name'], o: this.st(s['.name']).people?.[p['.name']] || {}, ov: true }))));
		const on = ov.servers().filter((s) => s.disabled != '1')[0];
		const up = on && this.st(on['.name']).upnp;

		return [
			set.box(_('VPN Server'), 'monitor-check', [
				E('p', { 'class': 'u-muted' }, [ _('Accept connections from remote clients.') ]),
				on && this.cgnat ? set.info(up?.ok && up.outside && !data.isPrivate4(up.outside) ? _('The router in front of this one forwards port %d to it. Your public address is %s.').format(up.port, up.outside)
					: _('This router has no public address of its own, so OpenVPN cannot be reached from outside yet. It works inside your home. Ask your provider for a public IP address, or forward port %s on the router in front of this one.').format(on.cortex_port)) : '',
				set.table([
					[ _('Name'), (s) => set.status(this.isOv(s) ? this.ovState(s)[0] : s.disabled != '1' && !!this.live[s['.name']], s['.name']) ],
					[ _('VPN Type'), (s) => this.isOv(s) ? 'OpenVPN' : 'WireGuard' ],
					[ _('Subnet'), (s) => wg.net(this.isOv(s) ? s.cortex_subnet : wg.v4(s)) || '-' ],
					[ _('IPv6 Subnet'), (s) => s.cortex_ip6share == '1' ? (this.pfx6 ? `${this.pfx6}::/64 (${_('LAN')})` : _('LAN /64 (no prefix now)')) : (wg.v6(s) || '-'), 'hide-sm' ],
					[ _('Port'), (s) => this.isOv(s) ? `${s.cortex_port} ${String(s.cortex_transport).toUpperCase()}` : `${s.listen_port} UDP` ],
					[ _('Clients'), (s) => String((this.isOv(s) ? ov.people(s['.name']) : wg.peers(s['.name'])).length) ],
					[ _('Status'), (s) => this.isOv(s) ? this.ovState(s)[1] : stateText(s['.name'], s.disabled == '1' ? _('Off') : this.live[s['.name']] ? _('On') : _('Not running')) ]
				], servers, (s) => this.isOv(s) ? this.editOvServer(s) : this.editServer(s), _('No VPN servers yet.'))
			], [ [ _('Create New'), () => this.pickType(_('Create New VPN Server'), () => this.editServer(null), () => this.editOvServer(null), ov.servers().length ? _('There is one already. One OpenVPN server is what this router can carry.') : null) ] ]),
			servers.length ? set.box(_('Clients'), 'users', [
				set.table([
					[ _('Name'), (r) => set.status(r.ov ? !!r.o.since : r.p.disabled != '1' && !zwan.isNew('network', r.p['.name']), r.p.description || _('Unnamed')) ],
					[ _('VPN Server'), (r) => r.srv ],
					[ _('Address'), (r) => r.ov ? r.p.cortex_ip || '-' : L.toArray(r.p.allowed_ips).join(', ') || '-' ],
					[ _('Last Connection'), (r) => stateText(r.p['.name'], r.ov ? r.p.disabled == '1' ? _('Off') : r.o.since ? _('Connected %s').format(data.ago(r.o.since)) : _('Not connected') : this.handshake(r.srv, r.p.public_key)) ],
					[ _('From'), (r) => r.ov ? r.o.from || '-' : this.livePeer(r.srv, r.p.public_key)?.endpoint || '-', 'hide-sm' ],
					[ _('Traffic'), (r) => r.ov ? this.bytes(r.o) : this.transfer(r.srv, r.p.public_key), 'hide-sm' ]
				], peers, (r) => r.ov ? this.editPerson(r.srv, r.p) : this.editPeer(r.srv, r.p), _('No clients yet. Add one to get its configuration.'))
			], [ [ _('Create New'), () => {
				const wgs = wg.servers(), ovs = ov.servers();
				const forWg = () => this.editPeer(wgs[0]['.name'], null), forOv = () => this.editPerson(ovs[0]['.name'], null);

				return wgs.length && ovs.length ? this.pickType(_('Create New Client'), forWg, forOv) : wgs.length ? forWg() : forOv();
			} ] ]) : ''
		];
	},

	/* WireGuard or OpenVPN? noOv: why OpenVPN is not offered */
	pickType(title, forWg, forOv, noOv) {
		cui.drawer(title, (close) => {
			const f = new set.Form();

			f.cards('type', _('VPN Type'), 'wg', [
				[ 'wg', 'WireGuard', _('Fast and light. The better choice when both sides can use it.'), 'zap' ],
				[ 'ov', 'OpenVPN', noOv || _('For companies and apps that ask for it. Keeps one processor core of this router busy at high speed.'), 'shield', !!noOv ] ]);

			return E('div', { 'class': 'u-editor' }, [ f.node, E('div', { 'class': 'u-ebar' }, [
				E('button', { 'type': 'button', 'class': 'btn', 'click': close }, [ _('Cancel') ]),
				E('button', { 'type': 'button', 'class': 'btn cbi-button-positive important', 'click': () => { close(); (f.values().type == 'ov' ? forOv : forWg)(); } }, [ _('Continue') ])
			]) ]);
		});
	},

	/* role 'client': a tunnel for chosen devices and networks; 's2s': one to remote subnets */
	tunnelTab(role) {
		const client = role == 'client';
		const rows = wg.tunnels().filter((s) => tun.role(s) == role).concat(client ? ov.clients() : []);
		const peer = (s) => tun.peer(s['.name']);
		/* a handshake is renewed every two minutes while there is traffic */
		const up = (s) => {
			const t = +this.livePeer(s['.name'], peer(s).public_key)?.latest_handshake || 0;

			return this.isOv(s) ? this.ovState(s)[0] : s.disabled != '1' && !!t && Date.now() / 1000 - t < 180;
		};
		const server = (s) => {
			const r = this.isOv(s) ? this.st(s['.name']).remotes?.[0] : null;

			return this.isOv(s) ? r ? `${r.host}:${r.port}` : '-' : peer(s).endpoint_host ? `${peer(s).endpoint_host}:${peer(s).endpoint_port || wg.PORT}` : _('Waits for the other side');
		};
		const clash = rows.filter((s) => this.isOv(s) && this.st(s['.name']).clash)[0];

		return [ set.box(client ? _('VPN Client') : _('Site-to-Site VPN'), client ? 'globe' : 'waypoints', [
			E('p', { 'class': 'u-muted' }, [ client ? _('Connect this router to an office, a VPN provider or another router, and choose which devices use it.') : _('Connect this network with the network behind another WireGuard gateway.') ]),
			clash ? set.info(_('%s uses the addresses %s, and so does your own network. Devices there cannot be reached. Change the subnet of your network under Networks to solve it.').format(clash['.name'], this.st(clash['.name']).clash)) : '',
			set.table([
				[ _('Name'), (s) => set.status(up(s), s['.name']) ],
				client ? [ _('VPN Type'), (s) => this.isOv(s) ? 'OpenVPN' : 'WireGuard', 'hide-sm' ] : null,
				[ _('Server'), server ],
				[ client ? _('Used By') : _('Remote Subnets'), (s) => client ? this.users(s) : L.toArray(peer(s).allowed_ips).join(', ') || _('None') ],
				[ client ? _('Status') : _('Last Handshake'), (s) => this.isOv(s) ? this.ovState(s)[1] : stateText(s['.name'], s.cortex_vpn_off == '1' ? _('Off by its schedule') : s.disabled == '1' ? _('Off') : this.handshake(s['.name'], peer(s).public_key)) ],
				[ _('Traffic'), (s) => this.isOv(s) ? this.bytes(this.st(s['.name'])) : this.transfer(s['.name'], peer(s).public_key), 'hide-sm' ]
			].filter(Boolean), rows, (s) => this.isOv(s) ? this.editOvClient(s) : this.editTunnel(role, s), _('None configured.'))
		], [ [ _('Create New'), () => client ? this.pickType(_('Create VPN Client'), () => this.editTunnel(role, null), () => this.importTunnel(role)) : this.editTunnel(role, null) ],
			[ _('Import File'), () => this.importTunnel(role) ] ]) ];
	},

	/* a .conf (WireGuard) or, for a client, an .ovpn file: chosen or pasted */
	importTunnel(role) {
		const both = role == 'client';

		cui.drawer(both ? _('Import VPN File') : _('Import WireGuard Configuration'), (close) => {
			const msg = E('div', { 'class': 'u-ferr', 'role': 'alert' });
			const ta = E('textarea', { 'class': 'u-mono', 'rows': 12, 'spellcheck': 'false', 'autocomplete': 'off', 'aria-label': _('Configuration'), 'placeholder': both ? _('The contents of an .ovpn or .conf file') : '[Interface]\n…\n\n[Peer]\n…' });
			const go = async (text, name) => {
				if (both && !/^\s*\[interface\]/im.test(text)) {
					try {
						const p = await ov.check(text);

						if (p.error) return dom.content(msg, [ _(p.error) ]);
						close();
						return this.editOvClient(null, { text, p, files: {} }, name);
					}
					catch (e) { return dom.content(msg, [ e.message ]); }
				}

				const r = tun.parse(text);

				if (r.error) return dom.content(msg, [ r.error ]);
				close();
				this.editTunnel(role, null, r, name);
			};
			const file = set.filePick(both ? '.ovpn,.conf,text/plain' : '.conf,text/plain', _('Configuration file'), FILE_MAX,
				(t, name) => go(t, name.replace(/\.(conf|ovpn)$/i, '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, set.ZONE_NAME_MAX)), (m) => dom.content(msg, [ m ]));

			return E('div', { 'class': 'u-editor' }, [
				E('div', { 'class': 'u-form' }, [
					E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }, [ _('File') ]), E('div', { 'class': 'u-fctl' }, [ file ]) ]),
					E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }, [ _('Or Paste It') ]), E('div', { 'class': 'u-fctl' }, [ ta, msg ]) ])
				]),
				E('div', { 'class': 'u-ebar' }, [
					E('button', { 'type': 'button', 'class': 'btn', 'click': close }, [ _('Cancel') ]),
					E('button', { 'type': 'button', 'class': 'btn cbi-button-positive important', 'click': () => go(ta.value) }, [ _('Continue') ])
				])
			]);
		});
	},

	/* s: the tunnel, or null for a new one; imp: tun.parse()'s answer */
	editTunnel(role, s, imp, fname) {
		const n = s?.['.name'];
		const client = role == 'client';
		const c = s ? tun.read(s) : Object.assign({ enabled: true, addresses: [], mtu: '', port: '', pub: '', allowed: client ? tun.ALL.slice() : [], host: '', hport: '',
			keepalive: tun.KEEPALIVE, nets: [], macs: [], ports: [], times: {}, kill: true, access: tun.ACCESS.both, masq: false }, imp?.v);
		const f = new set.Form();
		const words = data.splitList;
		const vKey = (req) => (v) => !v && !req ? null : wg.KEY.test(v) ? null : _('Enter a WireGuard key (44 characters).');
		const vCidrs = (msg) => (v) => words(v).length && words(v).every(tun.isCidr) ? null : msg;

		if (imp?.skipped.length)
			f.text('', set.info(_('Not used from the file: %s.').format(imp.skipped.join(', '))));
		if (!s)
			f.input('name', _('Name'), fname && !tun.vName(fname) ? fname : wg.freeName(), { validate: tun.vName });
		f.check('enabled', _('Status'), c.enabled, _('Enabled'));

		if (client) {
			this.whoForm(f, c);
			f.check('kill', _('Kill Switch'), c.kill, _('Block this traffic while the VPN is down'), {
				help: _('Off: these devices use the normal Internet connection until the VPN is back. Turning this VPN off ends the block.') });
			this.portsField(f, 'ports', c.ports, { devices: true });
			set.timesForm(f, 'times', c.times, { text: _('Turn this VPN off at set times'), help: _('While it is off, its devices use the normal Internet connection.') });
		}

		f.head(_('Other Side'));
		f.input('host', client ? _('Server Address') : _('Address'), c.host, { placeholder: client ? 'vpn.example.com' : _('Waits for the other side'),
			help: client ? null : _('Leave empty when only the other side can connect; then set a Listen Port below.'),
			validate: (v, a) => !v ? (client ? _('Enter the server\'s address or host name.') : a.port ? null : _('Enter an address, or a Listen Port below.')) : tun.isHost(v) ? null : _('Enter an address or host name.') });
		f.input('hport', _('Port'), c.hport || String(wg.PORT), { show: (v) => !!v.host, validate: (v) => tun.isPort(v) ? null : _('Enter a port from 1 to 65535.') });
		f.input('pub', _('Public Key'), c.pub, { validate: vKey(true) });
		f.input('psk', _('Preshared Key'), imp?.v.psk || '', { password: true, placeholder: c.has_psk ? _('Saved. Leave empty to keep it.') : _('None'), validate: vKey(false) });
		if (c.has_psk)
			f.check('dropPsk', '', false, _('Remove the saved preshared key'), { show: (v) => !v.psk });
		f.input('allowed', client ? _('Traffic Through the VPN') : _('Remote Subnets'), c.allowed.join(' '), {
			placeholder: client ? tun.ALL.join(' ') : '192.168.50.0/24',
			help: client ? _('0.0.0.0/0 and ::/0 mean everything.') : _('The networks behind the other gateway, separated by spaces.'),
			validate: (v) => vCidrs(_('Enter subnets, such as 192.168.50.0/24.'))(v) || (client ? null :
				words(v).some((x) => tun.ALL.indexOf(x) >= 0) ? _('For all traffic, create a VPN Client instead.') : words(v).map((x) => wg.clash(x, n)).filter(Boolean)[0] || null) });

		f.head(_('This Router'));
		f.input('addresses', _('Tunnel Address'), c.addresses.join(' '), { placeholder: '10.0.0.2/32', help: client ? _('From your VPN provider.') : _('This router\'s address inside the tunnel.'),
			validate: vCidrs(_('Enter an address, such as 10.0.0.2/32.')) });
		f.input('key', _('Private Key'), imp?.v.key || '', { password: true, validate: vKey(false),
			placeholder: s ? _('Saved. Leave empty to keep it.') : _('Made by the router when empty'), help: _('Stored on the router and never shown again.') });
		if (s) {
			const pub = E('span', { 'class': 'u-mono' }, [ '…' ]);

			wg.pub(s.private_key || '').then((k) => dom.content(pub, [ k || _('Not available') ]));
			f.text(_('Public Key'), pub, { help: _('Enter this one on the other side.') });
		}
		if (!client) {
			f.input('port', _('Listen Port'), c.port, { placeholder: _('Off'), help: _('Opened on the Internet connection, so the other side can start the tunnel.'),
				validate: (v) => v ? wg.vPort(v, n) : null });
			f.radios('access', _('Access'), c.access, [ [ tun.ACCESS.both, _('Both ways') ], [ tun.ACCESS.out, _('Only from here') ] ], {
				help: _('Both ways: the remote networks reach your LAN and this router as local devices do.') });
			f.check('masq', '', c.masq, _('Hide this network behind the tunnel address'), { show: (v) => v.access == tun.ACCESS.out,
				help: _('Needed when the other side has no route back to your network.') });
		}
		f.fold();
		f.input('keepalive', _('Keepalive'), c.keepalive || '', { adv: true, placeholder: _('Off'), help: _('Seconds between empty packets that keep the tunnel open through NAT; 25 fits most.'),
			validate: (v) => !v || (/^\d+$/.test(v) && +v <= 65535) ? null : _('Enter 0-65535 seconds.') });
		f.input('mtu', _('MTU'), c.mtu, { adv: true, placeholder: '1420', validate: (v) => set.vMtu(v) });

		if (client)
			f.text('', _('Devices keep asking this router for names, and it asks the servers set for the Internet connection, not the VPN\'s. Without an IPv6 tunnel address, IPv6 to the Internet is blocked for these devices, so it cannot bypass the VPN.'));

		const title = s ? n : client ? _('Create VPN Client') : _('Create Site-to-Site VPN');
		let made = null, name = n;

		cui.drawer(title, (close) => set.editor({
			title, form: f, creating: !s, saveLabel: s ? null : _('Create'),
			back: () => { close(); this.draw(); },
			saved: () => { this.draw(); made ? this.showPub(name, made) : close(); },
			save: async (v) => {
				name = n || v.name;
				made = await tun.save(name, !s, role, Object.assign({}, v, { addresses: words(v.addresses), allowed: words(v.allowed), hport: v.hport }));
			},
			remove: s ? () => tun.remove(n) : null,
			removeLabel: _('Remove VPN'),
			removeText: _('Remove %s? Once this is applied, its devices go back to the normal Internet connection.').format(n)
		}));
	},

	/* who uses a VPN client: single devices and whole networks */
	whoForm(f, c) {
		const devs = tun.devices(this.snap, c.macs), up = c.macs.map((m) => m.toUpperCase());

		f.head(_('Who Uses It'));
		f.multi('macs', _('Devices'), up, devs.map((d) => [ d.mac, d.name, d.ip ]), { list: true,
			help: devs.length ? _('A device is recognised by its MAC address. Phones change theirs unless "Private WiFi Address" is off for your WiFi.') : _('No devices found yet.') });
		f.multi('nets', _('Whole Networks'), c.nets, tun.nets().map((x) => [ x, data.netLabel(x) ]), { list: true,
			help: _('Every device of these networks. Everything else, and the router itself, keeps using the Internet connection.') });
	},

	/* a list of open ports: [ { port, proto, ip, to } ]; o.devices: with the device they go to */
	portsField(f, key, val, o) {
		const box = E('div', { 'class': 'u-vports' }), rows = [];
		const devs = tun.devices(this.snap).filter((d) => data.IP4.test(d.ip));
		const PROTOS = [ [ 'tcp udp', 'TCP + UDP' ], [ 'tcp', 'TCP' ], [ 'udp', 'UDP' ] ];
		const pick = (label, cur, l) => E('select', { 'class': 'cbi-input-select', 'aria-label': label, 'change': () => f.changed() }, l.map(([ v, t ]) => E('option', { 'value': v, 'selected': v == cur ? '' : null }, [ t ])));
		const add = (p) => {
			const list = devs.map((d) => [ d.ip, `${d.name} (${d.ip})` ]);

			if (p.ip && !list.some((x) => x[0] == p.ip)) list.push([ p.ip, p.ip ]);
			const r = {
				port: E('input', { 'type': 'text', 'class': 'cbi-input-text', 'inputmode': 'numeric', 'placeholder': '51413', 'aria-label': _('Port'), 'value': p.port || '', 'input': () => f.changed() }),
				proto: pick(_('Protocol'), p.proto || 'tcp udp', PROTOS), dev: o.devices ? pick(_('Device'), p.ip || '', [ [ '', _('Choose a device') ] ].concat(list)) : null, to: p.to != p.port ? p.to : null };

			r.node = E('div', { 'class': 'u-vport' }, [ r.port, r.proto, r.dev || '', E('button', { 'type': 'button', 'class': 'u-icon-btn', 'aria-label': _('Remove port'), 'click': () => {
				rows.splice(rows.indexOf(r), 1); r.node.remove(); f.changed(); } }, [ data.icon('trash-2') ]) ]);
			rows.push(r);
			box.insertBefore(r.node, more);
		};
		const more = E('button', { 'type': 'button', 'class': 'u-link', 'click': () => { add({}); f.changed(); rows[rows.length - 1].port.focus(); } }, [ _('Add Port') ]);

		box.appendChild(more);
		val.forEach(add);

		f.add({ key, ctl: box, show: o.show, get: () => rows.map((r) => ({ port: r.port.value.trim(), proto: r.proto.value, ip: r.dev?.value || '', to: r.to || r.port.value.trim() })),
			help: o.help || _('What arrives on this port at the router\'s VPN address goes to the device, for example 51413 for torrents. The other side has to send the port to that address. Give the device a fixed address under DNS & DHCP.'),
			validate: (v) => {
				const bad = v.map((p) => set.vPort(p.port, true) || (o.devices && !p.ip ? _('Choose the device for port %s.').format(p.port) : null)).filter(Boolean)[0];
				const used = v.flatMap((p) => p.proto.split(' ').map((x) => `${p.port} ${x}`));

				return bad || (new Set(used).size < used.length ? _('A port is in the list twice.') : null);
			} }, o.label || _('Open Ports'));
	},

	/* s: an OpenVPN client, or null for a new one from file imp { text, p, files } */
	editOvClient(s, imp, fname) {
		const n = s?.['.name'], st = s ? this.st(n) : {};
		const c = s ? ov.read(s) : { enabled: true, scope: ov.SCOPE.pushed, subnets: [], nets: [], macs: [], ports: [], kill: true, dns: ov.DNS.usual, dns_server: [], dns_domains: [], times: {} };
		const f = new set.Form(), words = data.splitList;
		const PART = { ca: _('Authority certificate'), cert: _('Certificate'), key: _('Private key'), 'extra-certs': _('Extra certificates'), 'tls-auth': _('TLS key'), 'tls-crypt': _('TLS key'), 'tls-crypt-v2': _('TLS key') };
		const files = {};
		let cur = imp || null, shut = null;
		const info = () => cur?.p || { remotes: st.remotes || [], user: st.needs_user, keypass: st.needs_keypass, missing: [], refused: [], unused: [] };
		const about = E('div'), msg = E('div', { 'class': 'u-ferr', 'role': 'alert' });
		const tell = () => dom.content(about, [
			E('div', { 'class': 'u-mono' }, [ info().remotes.map((r) => `${r.host}:${r.port} ${r.proto.toUpperCase()}`).join(', ') || '-' ]),
			info().open ? set.info(_('This file asks for a connection without encryption. Anyone on the way can read it: ask for a new file.')) : '',
			info().unchecked ? set.info(_('This file does not check that it reaches the real server: anyone else who has a file for this VPN could pose as it. Ask for a file with "remote-cert-tls server".')) : '',
			info().refused.length ? set.info(_('Refused, because these lines would run commands or reach files on the router: %s. The VPN works without them in most cases.').format(info().refused.join(', '))) : '',
			info().unused.length ? set.info(_('Not used from the file: %s.').format(info().unused.join(', '))) : ''
		]);
		const needs = (k) => () => !!info()[k];
		/* the file, again with the parts chosen so far */
		const check = async (text) => {
			dom.content(msg, '');
			const p = await ov.check(text, files);

			if (p.error) throw new Error(`${p.part ? `${PART[p.part]}: ` : ''}${_(p.error)}`);
			cur = { text, p };
			tell();
			f.changed();
		};
		const chooser = (accept, label, done) => set.filePick(accept, label, FILE_MAX, done, (m) => dom.content(msg, [ m ]));

		if (!s)
			f.input('name', _('Name'), fname && !tun.vName(fname) ? fname : ov.freeName('office'), { validate: tun.vName });
		f.check('enabled', _('Status'), c.enabled, _('Enabled'), { help: ov.other(n) ? _('One OpenVPN connection at a time: turning this one on turns %s off.').format(ov.other(n)['.name']) : null });
		if (s && s.disabled != '1') {
			const [ up, text ] = this.ovState(s);

			const again = () => ov.reconnect(n).then(() => ov.status()).then((o) => { this.ov = o; shut?.(); this.draw(); }, (e) => dom.content(msg, [ e.message ]));
			const to = ov.reach(st.routes), traffic = this.bytes(st);

			f.text('', E('div', { 'class': 'u-vst' }, [
				E('div', { 'class': 'u-vst-h' }, [ set.status(up, text), zwan.isNew('network', n) ? '' : set.links([ [ _('Connect Again'), again ] ]) ]),
				st.reason?.detail ? E('div', { 'class': 'u-muted' }, [ st.reason.detail ]) : '',
				...(up ? cui.kv([ [ _('VPN Address'), st.ip ], [ _('Connected'), this.since(st) ], [ _('Traffic'), traffic ] ]) : []),
				...(up && st.routes?.length ? [
					E('div', { 'class': 'u-vst-t' }, [ _('Reached Through the VPN') ]),
					...(to.all ? cui.kv([ [ _('All Internet traffic'), '0.0.0.0/0' ] ]) : cui.kv(to.nets.map((r) => [ `${r.from} – ${r.to}`, r.net ]))),
					!to.all && to.hosts.length ? E('div', { 'class': 'u-vst-s' }, [ _('Single addresses') ]) : '',
					!to.all && to.hosts.length ? E('div', { 'class': 'u-vst-a' }, to.hosts.map((a) => E('span', {}, [ a ]))) : ''
				] : [])
			]));
		}

		f.head(_('Connection'));
		f.text(_('Server'), about);
		f.add({ key: 'file', ctl: E('div', {}, [ s ? chooser('.ovpn,.conf,text/plain', _('Replace the file'), (t) => check(t)) : '', msg ]), get: () => cur?.text || '' }, s ? _('Replace the File') : '');
		Object.keys(PART).forEach((k) => f.add({ key: `part_${k}`, show: () => (info().missing.indexOf(k) >= 0 || files[k] != null) && !!cur,
			ctl: chooser('', PART[k], (t) => { files[k] = t; return check(cur.text).catch((e) => { delete files[k]; throw e; }); }), get: () => files[k] || '',
			help: _('The file names it, but does not contain it. Choose the file that came with it (%s).').format(k), validate: () => info().missing.indexOf(k) >= 0 ? _('Choose this file.') : null }, PART[k]));
		const saved = (on) => on ? _('Saved. Leave empty to keep it.') : '';
		const same = () => !!s && !!st.has_pass;

		f.input('user', _('User Name'), st.user || '', { show: needs('user'), validate: (v) => v || cur?.p.login ? null : _('Enter the user name of this VPN.') });
		f.input('pass', _('Password'), '', { password: true, trim: false, show: needs('user'), placeholder: cur?.p.login ? _('From the file') : saved(st.has_pass),
			help: _('Stored on the router and never shown again.'),
			validate: (v, a) => v || cur?.p.login || (same() && a.user == st.user) ? null : _('Enter the password of this VPN.') });
		f.input('keypass', _('Password of the Key'), '', { password: true, trim: false, show: needs('keypass'), placeholder: saved(st.has_keypass),
			help: _('The key in this file is protected with a password.'), validate: (v) => v || (st.has_keypass && !cur) ? null : _('Enter the password of the key.') });

		this.whoForm(f, c);

		f.head(_('What Goes Through It'));
		f.radios('scope', _('Traffic'), c.scope, [ [ ov.SCOPE.pushed, _('What the other side announces (usual for an office)') ], [ ov.SCOPE.own, _('Only these subnets') ], [ ov.SCOPE.all, _('Everything') ] ]);
		f.input('subnets', _('Subnets'), c.subnets.join(' '), { placeholder: '10.20.0.0/16', show: (v) => v.scope == ov.SCOPE.own, help: _('Separated by spaces.'),
			validate: (v) => words(v).length && words(v).every((x) => tun.isCidr(x) && x.indexOf(':') < 0) ? null : _('Enter subnets, such as 10.20.0.0/16.') });
		f.check('kill', _('Kill Switch'), c.kill, _('Block this traffic while the VPN is down'), { show: (v) => v.scope != ov.SCOPE.pushed,
			help: _('Off: these devices use the normal Internet connection until the VPN is back. Turning this VPN off ends the block.') });
		f.radios('dns', _('Names (DNS)'), c.dns, [ [ ov.DNS.usual, _('As usual, from this router') ], [ ov.DNS.domains, _('Only the office\'s names from the VPN') ], [ ov.DNS.vpn, _('All names from the VPN, for its devices') ] ], {
			help: _('With "All names from the VPN" the content filter of this router does not apply to these devices.') });
		f.input('dns_domains', _('Domains'), c.dns_domains.join(' '), { placeholder: st.domains?.length ? st.domains.join(' ') : _('As announced by the other side'), show: (v) => v.dns == ov.DNS.domains,
			help: _('For example office.example. Every device can look them up; only the chosen ones reach the addresses.'), validate: (v) => words(v).every((x) => tun.isHost(x) && !data.isIp(x)) ? null : _('Enter domains, separated by spaces.') });
		f.input('dns_server', _('DNS Server'), c.dns_server.join(' '), { placeholder: st.dns?.length ? st.dns.join(' ') : _('As announced by the other side'), show: (v) => v.dns != ov.DNS.usual,
			validate: (v) => words(v).every((x) => data.IP4.test(x)) ? null : _('Enter IPv4 addresses.') });
		this.portsField(f, 'ports', c.ports, { devices: true });
		f.check('keep', _('Stay Connected'), c.keep, _('Keep the connection in use'), {
			help: _('A tiny ping every 2 minutes, for servers that end a connection without traffic. Ask the owner of the server first: such a limit may be there on purpose.') });
		set.timesForm(f, 'times', c.times, { text: _('Turn this VPN off at set times'), help: _('While it is off, its devices use the normal Internet connection.') });

		tell();

		const title = s ? n : _('Create VPN Client');

		cui.drawer(title, (close) => (shut = close, set.editor({
			title, form: f, creating: !s, saveLabel: s ? null : _('Create'),
			back: () => { close(); this.draw(); },
			saved: () => { this.draw(); close(); },
			save: async (v) => {
				const name = n || v.name;
				const creds = v.pass || v.keypass || (needs('user')() && v.user != st.user);
				const rev = cur || creds ? await ov.store(name, { text: cur?.text, files, user: v.user, pass: v.pass, keypass: v.keypass }) : null;

				/* what the router tells about the file that was just stored */
				if (rev) this.ov = await ov.status();

				ov.saveClient(name, !s, Object.assign({}, v, { subnets: words(v.subnets), dns_server: words(v.dns_server), dns_domains: words(v.dns_domains) }), rev);
			},
			remove: s ? () => ov.removeClient(n) : null,
			removeLabel: _('Remove VPN'),
			removeText: _('Remove %s? Once this is applied, its file and password are deleted from the router, and its devices go back to the normal Internet connection.').format(n)
		})));
	},

	/* the name people's files connect to: typed, or Dynamic DNS, or the address */
	ovHost(s) {
		return s?.cortex_endpoint || this.ddns[0] || this.wanIp;
	},

	editOvServer(s) {
		const n = s?.['.name'], x = s ? this.st(n) : {};
		const c = s ? ov.readServer(s) : { enabled: true, transport: 'udp', port: String(this.ov.port || ''), subnet: ov.freeSubnet(this.taken), scope: ov.HOME, dns: [], endpoint: '', upnp: true };
		const f = new set.Form(), words = data.splitList;

		if (!s)
			f.input('name', _('Name'), ov.freeName('ovpn'), { help: _('Also the name of the network interface.'), validate: tun.vName });
		f.check('enabled', _('Status'), c.enabled, _('Enabled'), { help: _('While it is on, its port is open on the Internet connection. Turning it off closes the port.') });
		if (s && zwan.isNew('network', n))
			f.text('', set.info(_('Not applied yet. The server starts once you apply it under Unsaved Changes.')));
		else if (s && x.reason && !x.up && c.enabled)
			f.text('', set.info(_(x.reason.text) + (x.reason.detail ? ` (${x.reason.detail})` : '')));
		f.radios('transport', _('Protocol'), c.transport, [ [ 'udp', _('UDP (faster)') ], [ 'tcp', _('TCP (passes stricter firewalls)') ] ]);
		f.input('port', _('Port'), c.port, { help: _('Opened by itself on the Internet connection; no port forward is needed on this router.'), validate: (v, a) => ov.vPort(v, n, a.transport) });
		f.input('subnet', _('VPN Subnet'), c.subnet, { placeholder: ov.subnetAt(0), help: _('The router\'s address inside the VPN; people get addresses from this subnet.'),
			validate: (v) => s && v == c.subnet ? null : ov.vSubnet(v, n, this.taken) });
		f.radios('scope', _('People Reach'), c.scope, [ [ ov.HOME, _('Your home network only') ], [ ov.SCOPE.all, _('Your home network, and the Internet through this router') ] ]);
		f.input('endpoint', _('Public Address'), c.endpoint, { placeholder: this.ddns[0] || this.wanIp || 'home.example.net',
			help: this.cgnat ? _('This router has no public address of its own, so people cannot connect from outside yet. It works inside your home, and from outside once your provider gives you a public address.')
				: _('The address or name people connect to. Empty: your Dynamic DNS name, or the current address.'),
			validate: (v) => !v || tun.isHost(v) ? null : _('Enter an address or host name.') });
		f.fold();
		f.input('dns', _('DNS Server'), c.dns.join(' '), { adv: true, placeholder: _('The router'), validate: (v) => words(v).every((a) => data.IP4.test(a)) ? null : _('Enter IPv4 addresses.') });
		f.check('upnp', _('Router in Front'), c.upnp, _('Ask it to forward the port (UPnP)'), { adv: true, help: _('Only used when this router is behind another one that allows it.') });
		if (s)
			f.text('', _('After a change of the port, protocol, subnet or public address, people need their file again. The new file works once the change is applied.'));

		const title = s ? n : _('Create New VPN Server');

		cui.drawer(title, (close) => set.editor({
			title, form: f, creating: !s, saveLabel: s ? null : _('Create'),
			back: () => { close(); this.draw(); },
			saved: () => { close(); this.draw(); },
			save: (v) => ov.saveServer(n || v.name, !s, Object.assign({}, v, { dns: words(v.dns) })),
			remove: s ? () => ov.removeServer(n) : null,
			removeLabel: _('Remove VPN Server'),
			removeText: _('Remove this VPN server and all of its clients? They can connect until this is applied.')
		}));
	},

	editPerson(srv, p) {
		const f = new set.Form(), sid = p?.['.name'], s = uci.get('network', srv);
		const live = this.st(srv).people?.[sid], msg = E('div', { 'class': 'u-ferr', 'role': 'alert' });

		f.input('name', _('Name'), p?.description || '', { placeholder: _('Phone'), help: p ? null : _('One entry for each device: two devices cannot use the same file at once.'), validate: (v) => v ? null : _('Enter a name.') });
		f.check('enabled', _('Status'), p ? p.disabled != '1' : true, _('Allowed to connect'));
		if (live)
			f.text('', E('div', { 'class': 'u-vst' }, [ E('div', { 'class': 'u-vst-h' }, [ set.status(true, _('Connected')) ]),
				...cui.kv([ [ _('From'), live.from ], [ _('Connected'), data.ago(live.since) ], [ _('Traffic'), this.bytes(live) ] ]) ]));
		f.input('ip', _('Address'), p?.cortex_ip || '', { placeholder: _('Automatic'), help: _('The device always gets this address in the VPN.'), validate: (v) => v ? ov.vPersonIp(v, srv, sid) : null });
		if (s?.cortex_scope == ov.SCOPE.all || (p && ov.personPorts(sid).length))
			this.portsField(f, 'ports', p ? ov.personPorts(sid) : [], { help: _('What arrives on this port at your Internet connection goes to this device through the VPN.') });
		if (p)
			f.text(_('File for the Device'), E('div', {}, [ E('button', { 'type': 'button', 'class': 'btn', 'click': () => {
				dom.content(msg, '');
				ov.personFile(srv, sid, this.ovHost(s)).then((t) => data.download(`${(p.description || 'client').replace(/[^\w.-]+/g, '_').slice(0, 32)}.ovpn`, t)).catch((e) => dom.content(msg, [ e.message ]));
			} }, [ _('Download .ovpn') ]), msg ]), { help: _('Open it with the OpenVPN app on the device. It holds the device\'s key: share it only with that device.') });
		if (p && (zwan.waits('network', sid) || zwan.waits('network', srv)))
			f.text('', set.info(_('This file works once you apply the saved changes under Unsaved Changes. You can download it now.')));

		const title = p ? (p.description || _('Client')) : _('Create New Client');
		let id = null;

		cui.drawer(title, (close) => set.editor({
			title, form: f, creating: !p, saveLabel: p ? null : _('Create'),
			back: () => { close(); this.draw(); },
			/* a new person: next is the download; the file works once the change is applied */
			saved: () => { this.draw(); const q = !p && id ? ov.people(srv).filter((x) => x['.name'] == id)[0] : null; q ? this.editPerson(srv, q) : close(); },
			save: async (v) => { id = await ov.savePerson(srv, p, Object.assign({ ports: [] }, v)); },
			remove: p ? () => ov.removePerson(sid) : null,
			removeLabel: _('Revoke Client'),
			removeText: _('Revoke %s? Once this is applied, its file stops working, and everyone else connected is interrupted for a few seconds.').format(p?.description || _('this client'))
		}));
	},

	/* the key pair was made here: the other side needs the public key */
	showPub(name, pub) {
		cui.drawer(name, (close) => E('div', {}, [
			set.info(_('The router made a key pair for this tunnel. Enter this public key on the other side. The tunnel starts once you apply it under Unsaved Changes.')),
			E('p', { 'class': 'u-mono' }, [ pub ]),
			set.links([ [ _('Close'), close ] ])
		]));
	},

	editServer(s) {
		const name = s?.['.name'];
		const f = new set.Form();

		if (!s)
			f.input('name', _('Name'), wg.freeName(), { help: _('Also the name of the network interface.'),
				validate: set.vNewNet });
		f.check('enabled', _('Enabled'), s ? s.disabled != '1' : true);
		f.input('port', _('Port'), s?.listen_port || wg.freePort(), { help: _('UDP port opened on the WAN for this server.'),
			validate: (v) => wg.vPort(v, name) });
		f.input('addr', _('Gateway IP/Subnet'), s ? wg.v4(s) : wg.freeSubnet(), { placeholder: wg.subnetAt(wg.SUBNET_FIRST),
			help: _('The router\'s address inside the VPN; clients get addresses from this subnet.'),
			validate: (v) => set.vCidr(v) || wg.clash(v, name) });
		f.check('v6', _('IPv6'), s ? s.cortex_ip6share == '1' : true, _('Give clients IPv6 from the LAN\'s /64'), {
			help: _('Each client gets an address from the LAN\'s IPv6 prefix and reaches the IPv6 Internet; the router answers neighbour discovery for it on the LAN (NDP proxy). Works with an ISP that delegates a single /64.') });
		f.input('dns', _('DNS Server'), s?.cortex_dns || '', { placeholder: _('The router'),
			help: _('Given to clients in their configuration.'),
			validate: (v) => data.splitList(v).every(data.isIp) ? null : _('Enter IP addresses.') });
		f.input('endpoint', _('Public Address'), s?.cortex_endpoint || '', { placeholder: this.wanIp || 'vpn.example.com',
			help: this.cgnat ? _('The WAN\'s IPv4 address is behind the ISP\'s NAT (CGNAT) and cannot be reached from the Internet, so clients connect over IPv6 to the router\'s address. That address changes if the ISP changes the prefix: a Dynamic DNS name is better.')
				: _('The address or host name clients connect to. Empty: the current WAN address.'),
			validate: (v) => !v || /^[A-Za-z0-9.:-]+$/.test(v) ? null : _('Enter an address or host name.') });

		const zones = uci.sections('firewall', 'zone').map((z) => z.name).filter((z) => z && z != 'wan');
		if (!s && zones.length > 1)
			f.select('zone', _('Network Access'), zones.indexOf('lan') >= 0 ? 'lan' : zones[0], zones.map((z) => [ z, data.netLabel(z) ]), {
				help: _('Clients are treated like this firewall zone.') });
		f.input('mtu', _('MTU'), s?.mtu || '', { placeholder: '1420', validate: (v) => v && (!/^\d+$/.test(v) || +v < 1280 || +v > 9200) ? _('Enter 1280 to 9200, or leave empty.') : null });

		const done = (close) => () => { close(); this.draw(); };

		cui.drawer(s ? name : _('Create New VPN Server'), (close) => set.editor({
			title: s ? name : _('Create New VPN Server'),
			creating: !s,
			saveLabel: s ? null : _('Create'),
			form: f,
			back: done(close),
			saved: done(close),
			save: async (v) => {
				/* clients reach what their zone reaches: with lan, the LAN and the Internet */
				const sid = s ? name : await wg.createServer({ name: v.name, port: v.port, addr: v.addr, zone: v.zone || 'lan' });

				wg.setPort(sid, v.port);
				if (v.addr != wg.v4(s))
					set.put('network', sid, 'addresses', [ v.addr ].concat(L.toArray(s?.addresses).filter((a) => a.indexOf(':') >= 0)));
				set.put('network', sid, 'cortex_ip6share', v.v6 ? '1' : null);
				/* clients created before IPv6 was on get their id now; addresses follow on Apply */
				if (v.v6)
					wg.peers(sid).filter((p) => !p.cortex_v6_id).forEach((p) => {
						const id = wg.nextV6Id(uci.get('network', sid) || { '.name': sid });

						if (id) set.put('network', p['.name'], 'cortex_v6_id', String(id));
					});
				set.put('network', sid, 'cortex_dns', v.dns);
				set.put('network', sid, 'mtu', v.mtu || null);
				set.put('network', sid, 'cortex_endpoint', v.endpoint);
				set.put('network', sid, 'disabled', enVal(s, v.enabled));
			},
			remove: s ? () => wg.removeServer(name) : null,
			removeLabel: _('Remove VPN Server'),
			removeText: _('Remove this VPN server and all of its clients? They can connect until this is applied.')
		}));
	},

	editPeer(srvName, p) {
		const f = new set.Form();
		const servers = wg.servers();
		const srvOf = (n) => servers.filter((s) => s['.name'] == n)[0];
		const inNet = (ip, n) => { const r = wg.range(wg.v4(srvOf(n))), x = data.ip2n(ip); return r && x > r[0] && x < r[0] + r[1] - 1; };
		const cur = L.toArray(p?.allowed_ips)[0] || '';

		f.input('name', _('Name'), p?.description || '', { validate: (v) => v ? null : _('Enter a name.') });
		if (!p)
			f.select('server', _('VPN Server'), srvName, servers.map((s) => [ s['.name'], s['.name'] ]));
		f.check('enabled', _('Enabled'), p ? p.disabled != '1' : true);
		f.input('addr', _('Address'), cur.replace(/\/32$/, ''), { placeholder: _('Automatic'),
			help: _('The client\'s address in the VPN subnet.'),
			validate: (v, all) => {
				const n = p ? srvName : all.server;

				if (!v || (p && v == cur.replace(/\/32$/, ''))) return null;
				if (!data.IP4.test(v) || !inNet(v, n)) return _('Enter a free address in the server\'s subnet.');

				return wg.used(srvOf(n)).indexOf(data.ip2n(v)) >= 0 ? _('This address is already in use.') : null;
			} });
		/* new clients get a preshared key by default, made when they are
		   created (wg.pskFor); an edit never makes or drops one by itself */
		const usePsk = (v) => !!p || v.usePsk;
		if (!p)
			f.check('usePsk', _('Preshared Key'), true, _('Use a preshared key'), {
				help: _('On by default. A second, symmetric key mixed into the handshake: it protects the tunnel against traffic recorded now and decrypted later by a quantum computer. The router makes it when you create the client. Turn it off only for a device that cannot use one: its traffic then has no such protection.') });
		const psk = f.input('psk', p ? _('Preshared Key') : '', p?.preshared_key || '', { password: true,
			placeholder: p ? '' : _('Made when the client is created'),
			help: p ? (p.preshared_key ? _('A second, symmetric key mixed into the handshake: it protects the tunnel against traffic recorded now and decrypted later. Changing or clearing it cuts the device off until it imports its configuration again.')
				: p.private_key ? _('Off for this client, so its tunnel has no protection against traffic recorded now and decrypted later. To add one: Generate Preshared Key, save and apply it, then import the configuration again on the device.')
				: _('Off for this client, so its tunnel has no protection against traffic recorded now and decrypted later. The router has no configuration to show for this client: to add one, Generate Preshared Key, show it with the eye button and type it into the tunnel settings on the device, then save and apply.')) : null,
			show: usePsk,
			validate: (v) => !v || wg.KEY.test(v) ? null : _('Enter a WireGuard key (44 characters).') });
		if (!p)
			psk.ctl.querySelector('input')?.setAttribute('aria-label', _('Preshared Key'));
		const gen = E('button', { 'type': 'button', 'class': 'btn', 'click': () => {
			gen.disabled = true;
			wg.psk().then((k) => { psk.set(k); f.changed(); }, (e) => dom.content(psk.err, [ e.message ]))
				.finally(() => gen.disabled = false);
		} }, [ _('Generate Preshared Key') ]);
		f.text('', gen, { show: usePsk });
		if (p?.private_key)
			f.text('', E('button', { 'type': 'button', 'class': 'u-link', 'click': () => this.showConf(srvName, {
				sid: p['.name'], priv: p.private_key, address: cur, id6: p.cortex_v6_id, psk: p.preshared_key, name: p.description }) }, [ _('Show Configuration') ]));

		let made = null;
		const title = p ? (p.description || _('Client')) : _('Create New Client');

		cui.drawer(title, (close) => set.editor({
			title, form: f, creating: !p,
			saveLabel: p ? null : _('Create'),
			back: () => { close(); this.draw(); },
			saved: () => { this.draw(); made ? this.showConf(made.srv, Object.assign({ fresh: true }, made)) : close(); },
			save: async (v) => {
				/* keys, address and preshared key (wg.savePeer): the
				   configuration shown next has the same key as UCI */
				const r = await wg.savePeer(p, v, this.pfx6);
				const sid = r.sid;

				made = r.made;

				set.put('network', sid, 'description', v.name);
				set.put('network', sid, 'disabled', enVal(p, v.enabled));
			},
			remove: p ? () => uci.remove('network', p['.name']) : null,
			removeLabel: _('Revoke Client'),
			removeText: _('Revoke %s? Once this is applied, its configuration stops working and cannot be used again.').format(p?.description || _('this client'))
		}));
	},

	/* the client's configuration, in the drawer */
	async showConf(srvName, c) {
		const s = uci.get('network', srvName) || {};
		const pub = await wg.pub(s.private_key || '');
		const host = s.cortex_endpoint || this.wanIp;
		const gw = wg.v4(s).split('/')[0];
		const a6 = s.cortex_ip6share == '1' ? wg.v6addr(this.pfx6, c.id6) : '';
		const gw6 = a6 ? wg.gw6(this.pfx6) : '';
		const node = !pub ? set.info(_('The router did not answer. Close this and open the client again.')) :
			!host ? set.info(_('Enter the server\'s Public Address first: the WAN has no address now.')) :
			wg.confNode(wg.conf({ priv: c.priv, address: [ c.address ].concat(a6 ? [ `${a6}/128` ] : []).join(', '),
				dns: s.cortex_dns || [ gw ].concat(gw6 ? [ gw6 ] : []).join(', '), pub, psk: c.psk, host, port: s.listen_port }),
				`${(c.name || 'client').replace(/[^\w.-]+/g, '_').slice(0, 32)}.conf`);

		const later = c.fresh || zwan.waits('network', c.sid) || zwan.waits('network', srvName);

		cui.drawer(_('Configuration of %s').format(c.name || _('Client')), () => later ?
			E('div', {}, [ set.info(_('This configuration works once you apply the saved changes under Unsaved Changes.')), node ]) : node);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
