'use strict';
'require baseclass';
'require dom';
'require uci';
'require ui';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.vlan as vlan';

/*
 * VLAN pieces of the Cortex views: port profile summaries ("Native: Default ·
 * Tagged: All") from a data snapshot, the Port Manager form for one port, and
 * the lock-out guard shared by the editors that can cut the browser off.
 * The layout logic itself is in cortex/vlan.js. Everything is staged with
 * uci and applied from Unsaved Changes with safe apply (cortex/apply.js: back to the old settings
 * when the browser loses the router). Licensed to the public under the Apache License 2.0.
 */

/* io for cortex/vlan.js on LuCI's uci */
const io = {
	sections: (c, t) => uci.sections(c, t),
	add: (c, t) => uci.add(c, t),
	put: (c, s, o, v) => set.put(c, s, o, v),
	remove: (c, s) => uci.remove(c, s)
};

/* io over a `uci get` result ({ section: { '.type', '.index', ... } }) */
function snapIO(values) {
	return {
		sections: (c, t) => c != 'network' ? [] : Object.values(values || {})
			.filter((s) => !t || s['.type'] == t).sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0))
	};
}

const label = (n) => data.netLabel(n);
const SAVED = _('Saved, but not in use yet. Confirm it under Unsaved Changes.');

/* what the router's ports can do; f, h: full and half duplex */
const SPEEDS = [ [ 'auto', _('Auto') ] ].concat([ [ 1000, 'f' ], [ 100, 'f' ], [ 100, 'h' ], [ 10, 'f' ], [ 10, 'h' ] ].map(([ n, d ]) =>
	[ `${n}${d}`, `${data.linkSpeed(n)} ${d == 'f' ? _('full duplex') : _('half duplex')}` ]));

function netLabel(m, vid) {
	const n = m.netOf(vid);

	return n ? (n.def ? _('Default') : label(n.name)) : `VLAN ${vid}`;
}

function remote() {
	return document.querySelector('meta[name="cx-remote"]')?.content || null;
}

return baseclass.extend({
	io: io,
	label: label,
	netLabel: netLabel,
	remote: remote,

	/* Model from a data.js snapshot (no extra request). */
	fromSnap(snap) {
		try { return snap?.netcfg ? vlan.model(snapIO(snap.netcfg)) : null; }
		catch (e) { return null; }
	},

	model() {
		return vlan.model(io);
	},

	/* the LAN bridge's device section (cortex/vlan.js lanBridge()), or null */
	lanBridge() {
		return vlan.lanBridge(io);
	},

	/* { native, tagged, text } for a port, or null */
	summary(m, port) {
		const s = m ? vlan.summary(m, port, (n) => netLabel(m, m.vidOfNet(n))) : null;

		if (!s)
			return null;

		const native = s.native ?? _('None');
		const tagged = s.tagged == 'all' ? _('All') : s.tagged == 'none' ? _('None') : s.tagged.length ? s.tagged.join(', ') : _('None');

		return { native, tagged, text: _('Native: %s · Tagged: %s').format(native, tagged), short: `${native} · ${tagged}` };
	},

	/*
	 * The browser's session: { ip, mac, port, vid, net } or null. The port is
	 * the bridge port its MAC was learned on, the network the one whose subnet
	 * holds its address (else the one the page was loaded from, else lan).
	 */
	session(snap, m) {
		const s = vlan.session(snap, remote(), m);

		if (!s || !m)
			return s;

		/* the addresses in use come first: a saved new one may wait for its
		   confirmation, and this browser still uses the old one */
		const live = (ip) => (snap?.ifaces || []).filter((i) => i.interface != 'loopback' && uci.get('network', i.interface) &&
			(i['ipv4-address'] || []).some((a) => a.mask && data.inCidr(ip, `${a.address}/${a.mask}`)))[0]?.interface;
		const inNet = (ip) => uci.sections('network', 'interface').filter((i) => {
			const sb = set.subnet(i);

			return !!sb && data.inCidr(ip, sb);
		})[0]?.['.name'];
		const net = live(s.ip) || inNet(s.ip) || inNet(location.hostname) || m.defNet;

		return Object.assign(s, { net, vid: m.vidOfNet(net) });
	},

	/* Message for vlan.cuts() reasons, or null. */
	cutText(sess, why, m) {
		if (!why)
			return null;

		const where = _('This browser reaches the router through %s on %s (VLAN %d).').format(data.portLabel(sess.port), netLabel(m, sess.vid), sess.vid);

		return `${where} ${{
			native: _('After this change that port no longer carries it untagged, so this page and SSH would be cut off.'),
			tagged: _('After this change that port no longer carries it tagged, so this page and SSH would be cut off.'),
			removed: _('This change takes that port out of the LAN bridge, so this page and SSH would be cut off.'),
			vlan: _('This change removes that VLAN, so this page and SSH would be cut off.')
		}[why] || ''}`;
	},

	/*
	 * The port itself: on or off (LAN ports), speed and flow control.
	 * o as for portForm(). netifd sets the link through the device section
	 * named after the port. A chosen speed is still negotiated, with only
	 * that one offered: 1 Gbit/s over copper needs that.
	 */
	linkForm(o) {
		const root = E('div', { 'class': 'u-pm' }, [ E('div', { 'class': 'u-muted' }, [ _('Loading…') ]) ]);

		Promise.all([ set.useStyles(), uci.load([ 'network', 'firewall', 'wireless' ]) ]).then(() => this.drawLink(root, o)).catch((e) => {
			console.warn('cortex.vlanui linkForm', e);
			dom.content(root, set.info(_('The router did not answer. Reload this page to try again.')));
		});

		return root;
	},

	/* the device section of a port, and what it asks for: { sid, speed: 'auto' or SPEEDS key, flow } */
	link(port) {
		const d = uci.sections('network', 'device').filter((x) => x.name == port && !x.type)[0];
		const off = (v) => v != null && [ '0', 'off', 'false', 'no', 'disabled' ].indexOf(v) >= 0;

		return { sid: d?.['.name'] || null, speed: d?.speed ? `${d.speed}${off(d.duplex) ? 'h' : 'f'}` : 'auto',
			flow: !(off(d?.rxpause) && off(d?.txpause)) && !off(d?.pause) };
	},

	/* stage a port's speed and flow control; Auto is written out, as netifd leaves the last speed on the port when the options just go */
	saveLink(port, v) {
		const cur = this.link(port);

		if (v.speed == cur.speed && v.flow == cur.flow)
			return;

		const sid = cur.sid || uci.add('network', 'device');
		const m = /^([0-9]+)([fh])$/.exec(v.speed);

		set.put('network', sid, 'name', port);
		set.put('network', sid, 'speed', m ? m[1] : null);
		set.put('network', sid, 'duplex', m ? (m[2] == 'f' ? '1' : '0') : null);
		set.put('network', sid, 'autoneg', '1');
		if (v.flow != cur.flow) {
			[ 'rxpause', 'txpause' ].forEach((k) => set.put('network', sid, k, v.flow ? '1' : '0'));
			[ 'pause', 'asym_pause' ].forEach((k) => set.put('network', sid, k, null));
		}
	},

	drawLink(root, o, note) {
		const m = this.model();
		const lan = !!m && (m.bridge.ports.indexOf(o.port) >= 0 || !!m.off[o.port]);
		const cur = this.link(o.port);
		const sess = m ? this.session(o.snap, m) : null;
		const risk = (v) => lan && v.state == 'off' && sess?.port == o.port ? 'removed' : null;
		const f = new set.Form();

		if (note)
			f.text('', E('div', { 'class': 'u-sinfo' }, [ data.icon('check'), E('span', {}, [ note ]) ]));
		if (lan) {
			f.radios('state', _('Port State'), m.off[o.port] ? 'off' : 'on', [ [ 'on', _('Active') ], [ 'off', _('Off') ] ], {
				validate: (v, all) => risk(all) && !all.override ? this.cutText(sess, 'removed', m) : null });
			f.check('override', '', false, _('I have another way in; save anyway'), { show: (v) => !!risk(v) });
		}
		f.select('speed', _('Link Speed'), cur.speed, SPEEDS.concat(SPEEDS.some((x) => x[0] == cur.speed) ? [] : [ [ cur.speed, cur.speed ] ]), {
			show: (v) => v.state != 'off', helpPopover: true, help: _('Auto takes the fastest speed both ends support. Choose a speed only for a device or cable that fails with Auto.') });
		f.check('flow', _('Flow Control'), cur.flow, _('Let either end pause the other when it is too fast'), { show: (v) => v.state != 'off' });

		dom.content(root, set.editor({
			flat: true, form: f,
			back: () => this.drawLink(root, o),
			save: (v) => {
				this.saveLink(o.port, v);
				if (lan) vlan.setPort(io, m, o.port, v.state == 'on');
			},
			saved: () => { this.drawLink(root, o, SAVED); o.saved?.(); }
		}));
	},

	/*
	 * Port Manager for one port: Native VLAN / Network and Tagged VLAN
	 * Management, staged as bridge-vlan changes. o: { port, snap, saved() }
	 * Returns a node (kept per port by the caller, so the 5 s panel refresh
	 * does not reset a form being edited).
	 */
	portForm(o) {
		const root = E('div', { 'class': 'u-pm' }, [ E('div', { 'class': 'u-muted' }, [ _('Loading…') ]) ]);

		Promise.all([ set.useStyles(), uci.load([ 'network', 'firewall', 'wireless' ]) ]).then(() => this.drawPort(root, o)).catch((e) =>
			dom.content(root, set.info(_('Could not load the network configuration: %s').format(e?.message || e))));

		return root;
	},

	drawPort(root, o, note) {
		const m = this.model();

		if (m?.off[o.port]) {
			dom.content(root, set.info(_('This port is off. It keeps its networks for when it is switched on again.')));

			return;
		}

		if (!m || m.bridge.ports.indexOf(o.port) < 0) {
			dom.content(root, set.info(m ? _('This port is not in the LAN bridge (it is used for the Internet), so it has no VLAN settings.')
				: _('The LAN is not on a bridge, so ports have no VLAN settings here.')));

			return;
		}

		const cur = m.ports[o.port];
		const sess = this.session(o.snap, m);
		const nets = m.nets.filter((n, i) => m.nets.findIndex((x) => x.vid == n.vid) == i).sort((a, b) => b.def - a.def || a.vid - b.vid);
		const sub = (n) => set.subnet(uci.get('network', n.name) || {}) || '';
		const natives = nets.map((n) => [ String(n.vid), `${netLabel(m, n.vid)} (${n.vid})${sub(n) ? ` · ${sub(n)}` : ''}` ])
			.concat(cur.native != null && m.managed.indexOf(cur.native) < 0 ? [ [ String(cur.native), `VLAN ${cur.native} (${_('no network')})` ] ] : [])
			.concat([ [ '', _('None (tagged only)') ] ]);
		const want = (v) => ({ native: v.native === '' ? null : +v.native, mode: v.mode, custom: v.mode == 'custom' ? v.custom.map(Number) : [] });
		const risk = (v) => sess?.port == o.port ? vlan.cuts(m, sess, { profiles: { [o.port]: want(v) } }) : null;
		const f = new set.Form();

		if (note)
			f.text('', E('div', { 'class': 'u-sinfo' }, [ data.icon('check'), E('span', {}, [ note ]) ]));

		if (sess?.port == o.port)
			f.text('', set.info(_('You are connected through this port (%s, %s).').format(sess.ip, netLabel(m, sess.vid))));

		if (!m.filtering)
			f.text('', set.info(_('The first VLAN change turns on VLAN filtering on the LAN bridge. Default stays untagged on every port, so devices already connected are not affected.')));

		f.head(_('Core Settings'));
		f.select('native', _('Native VLAN / Network'), cur.native == null ? '' : String(cur.native), natives, {
			helpPopover: true, help: _('Untagged traffic on this port belongs to this network. "None" accepts tagged frames only.'),
			validate: (v, all) => { const r = risk(all); return r && !all.override ? this.cutText(sess, r, m) : null; } });
		f.radios('mode', _('Tagged VLAN Management'), cur.mode, [ [ 'all', _('Allow All') ], [ 'none', _('Block All') ], [ 'custom', _('Custom') ] ], {
			helpPopover: true, help: _('Allow All also carries networks created later.') });
		f.multi('custom', _('Tagged VLANs'), cur.custom.map(String), nets.map((n) => [ String(n.vid), `${netLabel(m, n.vid)} (${n.vid})` ]), {
			show: (v) => v.mode == 'custom',
			validate: (v, all) => v.some((x) => x == all.native) ? _('The native network cannot also be tagged.') : null });
		f.check('override', '', false, _('I have another way in; save anyway'), {
			show: (v) => !!risk(v),
			help: _('If this browser cannot reach the router once the change is applied, the router goes back to the settings from before by itself.') });

		const draw = () => dom.content(root, set.editor({
			flat: true,
			form: f,
			back: () => this.drawPort(root, o),
			save: (v) => {
				const pr = want(v);
				const now = m.ports[o.port];

				if (m.filtering && pr.native === now.native && pr.mode == now.mode && JSON.stringify(pr.custom) == JSON.stringify(now.custom))
					return;

				vlan.write(io, m, { profiles: { [o.port]: pr } });
			},
			/* redraw from the staged state, so a second save starts from it */
			saved: () => { this.drawPort(root, o, SAVED); o.saved?.(); }
		}));

		draw();
	},

	/* Ports picked for the Internet: the session's port is refused. */
	wanGuard(snap, port) {
		const m = this.model();
		const sess = m ? this.session(snap, m) : null;

		return sess?.port && sess.port == port ? this.cutText(sess, 'removed', m) : null;
	}
});
