'use strict';
'require baseclass';
'require ui';
'require rpc';
'require poll';

/*
 * Cortex theme navigation: the icon rail (main pages, Settings, Logs), the
 * settings navigation with its collapsible groups, the account menu and the
 * phone drawers. Only pages listed here, or registered under one of the
 * settings groups below, are ever shown.
 * Licensed to the public under the Apache License 2.0.
 */

/* [ menu node under admin, icon, label, group ]: the main pages, then
   Settings and Logs below the divider. */
const RAIL = [
	[ 'dashboard', 'gauge', _('Dashboard'), 0 ],
	[ 'topology', 'waypoints', _('Topology'), 0 ],
	[ 'devices', 'router', _('Devices'), 0 ],
	[ 'clients', 'monitor-smartphone', _('Client Devices'), 0 ],
	[ 'ports', 'ethernet-port', _('Ports'), 0 ],
	[ 'insights', 'chart-column', _('Insights'), 0 ],
	[ 'settings', 'settings', _('Settings'), 1 ],
	[ 'logs', 'scroll-text', _('Logs'), 1 ]
];

/*
 * The settings navigation, top to bottom; a null is a divider. name is the
 * menu node under admin/settings. A group's pages are the titled children of
 * its node in menu order; own is a page of the group that keeps its older
 * address directly under admin/settings, and comes first.
 */
const NAV = [
	{ name: 'overview', icon: 'binoculars' },
	null,
	{ name: 'wifi', icon: 'wifi' },
	{ name: 'network', icon: 'network', title: _('Networks'), own: 'networks' },
	{ name: 'internet', icon: 'globe', title: _('Internet') },
	{ name: 'vpn', icon: 'monitor-check' },
	{ name: 'cybersecure', icon: 'shield' },
	null,
	{ name: 'policy', icon: 'list', title: _('Policy Engine') },
	{ name: 'system', icon: 'server-cog', title: _('System'), own: 'management' }
];

/* Icons of the pages inside a group; any other page gets a plain ring. */
const PAGE_ICON = {
	networks: 'layers', 'network/dns': 'map-pin',
	'internet/connections': 'cable', 'internet/ddns': 'tag', 'internet/upnp': 'plug',
	'policy/zones': 'grid-2x2', 'policy/objects': 'box', 'policy/table': 'list-checks', 'policy/forwards': 'arrow-down-up', 'policy/routing': 'route',
	management: 'router', 'system/access': 'key-round', 'system/lights': 'sun', 'system/backup': 'archive', 'system/firmware': 'hard-drive-download',
	'system/schedule': 'calendar-days', 'system/services': 'layout-grid', 'system/diagnostics': 'activity'
};

/* What people type for a page whose title does not say it. */
const FIND = {
	wifi: _('wireless ssid password channel ai airview radio guest country region schedule'),
	networks: _('lan vlan ip address subnet dhcp ipv6'),
	'network/dns': _('fixed address lease host name'),
	'internet/connections': _('wan pppoe connection provider'),
	'internet/ddns': _('ddns host name'),
	'internet/upnp': _('nat-pmp open ports games'),
	vpn: _('wireguard remote access tunnel'),
	cybersecure: _('ad blocking content filter region blocking encrypted dns'),
	'policy/table': _('firewall rules block allow'),
	'policy/forwards': _('open port nat'),
	'policy/routing': _('static route'),
	management: _('name time zone language restart reboot'),
	'system/access': _('password ssh key https certificate'),
	'system/lights': _('led'),
	'system/backup': _('restore factory reset'),
	'system/firmware': _('update upgrade image'),
	'system/schedule': _('cron timer'),
	'system/diagnostics': _('ping traceroute dns lookup processes connections')
};

function media() {
	return document.body.getAttribute('data-media') || '';
}

function icon(name, cls) {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');
	const use = document.createElementNS(ns, 'use');

	svg.setAttribute('class', cls || 'cx-icon');
	svg.setAttribute('aria-hidden', 'true');
	use.setAttribute('href', `${media()}/icons.svg?v=${L.env.resource_version}#i-${name}`);
	svg.appendChild(use);

	return svg;
}

function byId(id) {
	return document.getElementById(id);
}

/* the setup wizard's first-run marker (luci-app-cortex, rpcd cortex.setup) */
const callSetupStatus = rpc.declare({ object: 'cortex.setup', method: 'status', expect: { '': {} } });

function store(k, v) {
	try {
		if (v === undefined)
			return localStorage.getItem(k);
		localStorage.setItem(k, v);
	}
	catch (e) {}
	return null;
}

/* the pages under a menu node: titled, permitted, in menu order. The raw
   tree is walked, as ui.menu.getChildren() swaps an alias node's children
   for its target's. */
function pagesOf(node) {
	return Object.entries(node?.children || {})
		.filter(([ , n ]) => n.title && n.satisfied)
		.sort((a, b) => (a[1].order ?? 1000) - (b[1].order ?? 1000) || (a[0] < b[0] ? -1 : 1))
		.map(([ name, n ]) => ({ name, title: _(n.title) }));
}

/*
 * The settings navigation for a menu tree and a search text:
 * [ null | { key, title, icon, kids: null | [ { key, title, icon } ] } ], key
 * being the path under admin/settings. A search matches titles, a group's
 * title (all its pages) and FIND's words; dividers are left out then.
 */
function navModel(settings, query) {
	const words = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
	const hit = (key, ...titles) => {
		const text = titles.concat(FIND[key] || '').join(' ').toLowerCase();

		return words.every((w) => text.includes(w));
	};
	const leaf = (key, title, icon) => ({ key, title, icon: icon || PAGE_ICON[key] || 'circle-dashed', kids: null });
	const out = [];

	NAV.forEach((item) => {
		if (!item) {
			if (!words.length && out.length && out[out.length - 1])
				out.push(null);
			return;
		}

		const node = settings?.children?.[item.name];
		const page = (n) => n?.title && n.satisfied ? _(n.title) : null;

		if (!item.title) {
			const title = page(node);

			if (title && hit(item.name, title))
				out.push(leaf(item.name, title, item.icon));
			return;
		}

		const own = page(settings?.children?.[item.own]);
		const kids = (own ? [ leaf(item.own, own) ] : [])
			.concat(node?.satisfied ? pagesOf(node).map((k) => leaf(`${item.name}/${k.name}`, k.title)) : [])
			.filter((k) => hit(k.key, k.title, item.title));

		if (kids.length)
			out.push({ key: item.name, title: item.title, icon: item.icon, kids });
	});

	if (out.length && !out[out.length - 1])
		out.pop();

	return out;
}

/* the page of a navigation that path (under admin/settings) belongs to: the
   longest key it starts with, so a page's sub-page marks the page */
function navCurrent(model, path) {
	const at = path.join('/');

	return model.flatMap((i) => i ? i.kids || [ i ] : [])
		.filter((p) => at == p.key || at.startsWith(`${p.key}/`))
		.sort((a, b) => b.key.length - a.key.length)[0]?.key || null;
}

const SETUP_SEEN = 'cortex.setup.checked';

/* the phone's break point, as in cascade.css */
const PHONE = '(max-width: 768px)';

/* the phone drawers: body class -> [ drawer id, the button that opens it ] */
const DRAWERS = { 'u-nav-open': [ 'u-rail', '.u-navbtn' ], 'u-side-open': [ 'u-side', '.u-setbar' ] };

return baseclass.extend({
	/* pure, for the host tests */
	navModel: navModel,
	navCurrent: navCurrent,

	__init__() {
		this.bindChrome();
		this.quietApply();
		ui.menu.load().then((tree) => { this.render(tree); return this.setupGate(tree); }).catch(() => {});
		/* the update notice, and the screen of a running update (luci-app-cortex) */
		if (L.env.sessionid)
			L.require('cortex.update').then((u) => u.start()).catch(() => {});
	},

	/*
	 * The setup wizard (admin/setup) opens by itself once per login (browser
	 * session and LuCI session), while the router has not finished or skipped
	 * it (cortex.setup.done). Without the wizard's menu node (package or ACL
	 * missing) it asks nothing.
	 */
	setupGate(tree) {
		const path = L.env.dispatchpath || [];
		const node = tree?.children?.admin?.children?.setup;

		if (path[0] != 'admin' || !L.env.sessionid)
			return null;
		if (path[1] == 'setup' || !node?.satisfied)
			return null;

		try {
			if (sessionStorage.getItem(`${SETUP_SEEN}.${L.env.sessionid}`))
				return null;
			sessionStorage.setItem(`${SETUP_SEEN}.${L.env.sessionid}`, '1');
		}
		catch (e) {
			return null;
		}

		return L.resolveDefault(callSetupStatus(), null).then((st) => {
			if (st?.done === false)
				location.href = L.url('admin/setup');
		});
	},

	/*
	 * Apply progress as a toast, as UniFi shows it: "Applying changes…" with
	 * a spinner (no rollback countdown), then "Changes applied" with a tick,
	 * and the page stays visible. Only LuCI's plain progress and success
	 * notices move to the toast; anything that needs a decision (rollback,
	 * connectivity change, unreachable, failures) is still LuCI's dialog.
	 */
	quietApply() {
		const ch = ui.changes;
		const orig = ch.displayStatus;
		const pre = (s) => s.split('%')[0].replace(/[\s…]+$/, '');
		const MAP = [
			[ pre(_('Starting configuration apply…')), 'busy', _('Applying changes…') ],
			[ pre(_('Applying configuration changes… %ds')), 'busy', _('Applying changes…') ],
			[ pre(_('Configuration changes applied.')), 'ok', _('Changes applied') ],
			[ pre(_('Reverting configuration…')), 'busy', _('Reverting changes…') ],
			[ pre(_('Changes have been reverted.')), 'ok', _('Changes reverted') ],
			[ pre(_('There are no changes to apply')), 'info', _('No changes to apply') ]
		];
		let box = null;
		const show = (kind, text) => {
			if (!box) {
				box = E('div', { 'id': 'u-toast', 'class': 'u-toast', 'role': 'status', 'aria-live': 'polite' }, [ E('span', { 'class': 'u-toast-i', 'aria-hidden': 'true' }), E('span', { 'class': 'u-toast-t' }) ]);
				document.body.appendChild(box);
				requestAnimationFrame(() => box && box.classList.add('in'));
			}
			box.dataset.kind = kind;
			if (box.lastChild.textContent != text)
				box.lastChild.textContent = text;
			/* LuCI reloads the page right after success: carry the toast over */
			try { kind == 'ok' ? sessionStorage.setItem('u-toast', text) : sessionStorage.removeItem('u-toast'); } catch (e) {}
		};
		const hide = () => {
			if (!box)
				return;
			const b = box;
			box = null;
			b.classList.remove('in');
			window.setTimeout(() => b.remove(), 250);
		};

		/* a page's own short message, for example after a save (cortex/set.js) */
		let timer = null;
		document.addEventListener('cortex-toast', (ev) => {
			if (box?.dataset.kind == 'busy')
				return;
			show('info', ev.detail);
			window.clearTimeout(timer);
			timer = window.setTimeout(() => box?.dataset.kind == 'info' && hide(), 4000);
		});

		let carried = null;
		try { carried = sessionStorage.getItem('u-toast'); sessionStorage.removeItem('u-toast'); } catch (e) {}
		if (carried) {
			show('ok', carried);
			try { sessionStorage.removeItem('u-toast'); } catch (e) {}
			window.setTimeout(() => box?.dataset.kind == 'ok' && hide(), 2500);
		}

		ch.displayStatus = function(type, content) {
			const t = String(type || '');
			const text = (Array.isArray(content) ? '' : content?.textContent || '').trim();
			const hit = /^notice\b/.test(t) && (!content ? [ '', 'busy', _('Applying changes…') ] : MAP.find((m) => m[0] && text.indexOf(m[0]) == 0));

			if (hit) {
				/* LuCI pauses polling while its dialog is up; keep that */
				if (!this.was_polling) {
					this.was_polling = poll.active();
					poll.stop();
				}
				ui.hideModal();
				show(hit[1], hit[2]);
				return;
			}

			hide();
			return orig.call(this, type, content);
		};
	},

	bindChrome() {
		const body = document.body;
		const user = byId('u-user');
		const menu = byId('u-usermenu');
		const scrim = byId('u-scrim');
		const root = document.documentElement;

		const closeMenu = () => {
			if (!menu || menu.hidden)
				return;

			menu.hidden = true;
			user.setAttribute('aria-expanded', 'false');
		};

		const syncMode = () => {
			const m = root.getAttribute('data-cx-mode') || 'auto';

			menu?.querySelectorAll('[data-mode]').forEach((b) =>
				b.setAttribute('aria-pressed', String(b.getAttribute('data-mode') == m)));
		};

		user?.addEventListener('click', (ev) => {
			ev.stopPropagation();
			menu.hidden = !menu.hidden;
			user.setAttribute('aria-expanded', String(!menu.hidden));
			syncMode();
		});

		menu?.addEventListener('click', (ev) => {
			const b = ev.target.closest('[data-mode]');

			ev.stopPropagation();

			if (b && typeof window.cortexSetMode == 'function') {
				window.cortexSetMode(b.getAttribute('data-mode'));
				syncMode();
			}
		});

		document.addEventListener('click', closeMenu);

		byId('u-menu')?.addEventListener('click', () => this.setDrawer('u-nav-open', true));
		document.querySelectorAll('.u-nav-close').forEach((b) => b.addEventListener('click', () => this.setDrawer(null)));
		byId('u-rail')?.addEventListener('click', (ev) => {
			if (ev.target.closest('a'))
				this.setDrawer(null, false, false);
		});

		scrim?.addEventListener('click', () => this.setDrawer(null));

		/* leaving the phone layout, or coming back to a kept page */
		window.matchMedia(PHONE).addEventListener?.('change', (ev) => {
			if (!ev.matches)
				this.setDrawer(null, false, false);
		});
		window.addEventListener('pageshow', (ev) => {
			if (ev.persisted)
				this.setDrawer(null, false, false);
		});

		document.addEventListener('keydown', (ev) => {
			if (body.classList.contains('modal-overlay-active'))
				return;

			const open = this.drawer();

			if (ev.key == 'Escape') {
				const inMenu = menu && !menu.hidden && menu.contains(document.activeElement);

				closeMenu();
				if (inMenu)
					user.focus();
				this.setDrawer(null);
			}
			if (ev.key != 'Tab' || !open)
				return;

			const items = Array.from(byId(DRAWERS[open][0]).querySelectorAll('a[href], button:enabled, input:enabled'))
				.filter((el) => el.tabIndex >= 0 && el.getClientRects().length);
			const first = items[0], last = items[items.length - 1];

			if (first && (!items.includes(document.activeElement) || document.activeElement == (ev.shiftKey ? first : last))) {
				ev.preventDefault();
				(ev.shiftKey ? last : first).focus();
			}
		});
	},

	/* the open drawer's body class, or undefined */
	drawer() {
		return Object.keys(DRAWERS).find((c) => document.body.classList.contains(c));
	},

	/* opens one drawer, or (null) closes the open one. The page behind is
	   inert meanwhile; restore puts the focus back on the button. */
	setDrawer(cls, open, restore = true) {
		const was = this.drawer();
		const name = cls || was;

		if (!name || (was == name) == (cls != null && open !== false))
			return;

		const [ id, sel ] = DRAWERS[name];
		const button = document.querySelector(sel);
		const on = was != name;

		document.body.classList.toggle(name, on);
		button?.setAttribute('aria-expanded', String(on));
		for (const e of [ byId('u-header'), byId('u-main') ])
			if (e)
				e.inert = on;

		if (on) {
			const side = byId(id);

			(side.querySelector('[aria-current="page"]:not(.u-snav-i)') || side.querySelector('.u-nav-close'))?.focus();
		}
		else if (restore)
			button?.focus();
	},

	render(tree) {
		const admin = tree?.children?.admin;
		const path = L.env.dispatchpath || [];

		if (!admin)
			return;

		this.renderRail(admin, path);

		if (document.body.classList.contains('u-k-set'))
			this.renderSettingsNav(admin.children?.settings, path.slice(2));
	},

	renderRail(admin, path) {
		const top = byId('u-railtop');
		const bot = byId('u-railbot');

		if (!top || !bot)
			return;

		const items = RAIL.map(([ name, ic, label, group ]) => ({ parts: name.split('/'), ic, label, group }))
			.filter((i) => i.parts.reduce((n, k) => n?.satisfied === false ? null : n?.children?.[k], admin)?.satisfied);
		const on = items.find((i) => i.parts.every((p, n) => path[n + 1] == p));

		items.forEach((i) => (i.group ? bot : top).appendChild(E('li', {}, E('a', {
			'class': `u-rail-i${i == on ? ' active' : ''}`,
			'href': L.url('admin', ...i.parts),
			'data-label': i.label,
			'aria-label': i.label,
			'aria-current': i == on ? 'page' : null
		}, [ icon(i.ic) ]))));
	},

	renderSettingsNav(settings, path) {
		const list = byId('u-snav-list');
		const query = byId('u-snav-q');

		if (!list)
			return;

		const full = navModel(settings, '');
		const current = navCurrent(full, path);
		const draw = (q) => list.replaceChildren(...this.navNodes(navModel(settings, q), current, !!q.trim()));

		draw('');
		query?.addEventListener('input', () => draw(query.value));
		query?.addEventListener('keydown', (ev) => {
			const first = ev.key == 'Enter' && query.value.trim() ? list.querySelector('a[href]') : null;

			if (first) {
				ev.preventDefault();
				first.click();
			}
		});

		/* Phone: a bar above the page names it and opens the navigation as a
		   sheet over the page. */
		const main = byId('maincontent');
		const group = full.find((i) => i?.kids?.some((k) => k.key == current));
		const page = full.flatMap((i) => i ? i.kids || [ i ] : []).find((p) => p.key == current);

		const where = [ group?.title, page?.title ].filter(Boolean).join(' › ') || _('Settings');

		main?.insertBefore(E('button', {
			'type': 'button',
			'class': 'u-setbar',
			'aria-controls': 'u-side',
			'aria-expanded': 'false',
			'aria-label': _('Settings menu: %s').format(where),
			'click': () => this.setDrawer('u-side-open', true)
		}, [ icon('menu'), E('span', {}, [ where ]), E('em', {}, [ _('All settings') ]) ]), main.firstChild);

		list.addEventListener('click', (ev) => {
			if (ev.target.closest('a'))
				this.setDrawer(null, false, false);
		});
	},

	navNodes(model, current, searching) {
		const row = (p) => E('li', {}, E('a', {
			'class': `u-snav-i${p.key == current ? ' active' : ''}`,
			'href': L.url('admin/settings', ...p.key.split('/')),
			'aria-current': p.key == current ? 'page' : null
		}, [ icon(p.icon), E('span', {}, [ p.title ]) ]));

		if (!model.length)
			return [ E('li', { 'class': 'u-snav-none' }, [ _('No settings found.') ]) ];

		return model.map((item) => {
			if (!item)
				return E('li', { 'class': 'u-snav-sep', 'role': 'separator' });

			if (!item.kids)
				return row(item);

			/* a group: open while searching, on one of its own pages, or when
			   it was left open */
			const id = `u-snav-${item.key}`;
			const key = `cortex.snav.${item.key}`;
			let open = searching || item.kids.some((k) => k.key == current) || store(key) == 'open';
			const sub = E('ul', { 'class': 'u-snav-kids', 'id': id, 'hidden': open ? null : '' }, item.kids.map(row));
			const btn = E('button', { 'type': 'button', 'class': 'u-snav-i u-snav-par', 'aria-expanded': String(open), 'aria-controls': id, 'click': () => {
				open = !open;
				sub.hidden = !open;
				btn.setAttribute('aria-expanded', String(open));
				if (!searching)
					store(key, open ? 'open' : 'shut');
			} }, [ icon(item.icon), E('span', {}, [ item.title ]), icon('chevron-up', 'cx-icon u-snav-chev') ]);

			return E('li', {}, [ btn, sub ]);
		});
	}
});
