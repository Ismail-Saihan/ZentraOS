'use strict';
/* The frame: menu-cortex.js's navigation model against the shipped menu
   files, and the links and wording of the main pages. */
const fs = require('fs');
const path = require('path');

const pkg = path.resolve(__dirname, '../..');
const theme = path.resolve(pkg, '../luci-theme-cortex');
const read = (f) => fs.readFileSync(f, 'utf8');
let passed = 0, failed = 0;
const check = (ok, what) => { ok ? passed++ : (failed++, console.error(`FAIL ${what}`)); };
const same = (a, b, what) => check(JSON.stringify(a) == JSON.stringify(b), `${what}: ${JSON.stringify(a)}`);

/* the menu tree as the dispatcher builds it: every menu.d file, by name */
const dir = `${pkg}/root/usr/share/luci/menu.d`;
const tree = { children: {} };
const paths = {};
for (const f of fs.readdirSync(dir).sort())
	for (const [ p, spec ] of Object.entries(JSON.parse(read(`${dir}/${f}`)))) {
		let n = tree;
		for (const s of p.split('/')) {
			n.children ??= {};
			n = n.children[s] ??= { satisfied: true };
		}
		Object.assign(n, spec, { satisfied: true });
		paths[p] = n;
	}
const settings = tree.children.admin.children.settings;

/* the theme script, without a browser */
const src = read(`${theme}/htdocs/luci-static/resources/menu-cortex.js`);
const menu = new Function('baseclass', 'ui', 'rpc', 'poll', '_', 'L', src)(
	{ extend: (o) => o }, {}, { declare: () => () => null }, {}, (s) => s, { env: {} });

/* the main sidebar: every entry is a page of its own, never a shortcut into Settings */
const rail = [ ...src.slice(src.indexOf('const RAIL'), src.indexOf('];', src.indexOf('const RAIL'))).matchAll(/\[ '([^']+)', '[^']+', _\('([^']+)'\)/g) ];
check(rail.length > 5, 'the sidebar is read');
for (const [ , p, label ] of rail)
	check(!p.includes('/') && (paths[`admin/${p}`]?.title == label || p == 'logs'), `sidebar entry ${label} is its own page`);
same(new Set(rail.map((r) => r[1])).size, rail.length, 'no page is in the sidebar twice');

/* structure: the plan's groups, in order */
const full = menu.navModel(settings, '');
const top = full.filter(Boolean);
const SHOWN = [ 'Overview', 'WiFi', 'Networks', 'Internet', 'VPN', 'CyberSecure', 'Policy Engine', 'System' ];
/* sec's pages may not be in this copy */
const sec = !!paths['admin/settings/policy/zones'];
same(top.map((i) => i.title), SHOWN.filter((t) => sec || (t != 'CyberSecure' && t != 'Policy Engine')), 'settings, top level');
const PLAN = {
	Networks: [ 'networks', 'network/dns' ],
	Internet: [ 'internet/connections', 'internet/ddns', 'internet/upnp' ],
	'Policy Engine': [ 'policy/zones', 'policy/objects', 'policy/table', 'policy/forwards', 'policy/routing' ],
	System: [ 'management', 'system/access', 'system/lights', 'system/backup', 'system/firmware', 'system/schedule', 'system/services', 'system/diagnostics' ]
};
for (const i of top) {
	const kids = i.kids?.map((k) => k.key);

	if (PLAN[i.title])
		/* another area's pages may not be in this copy: compare those that are */
		same(kids, PLAN[i.title].filter((k) => paths[`admin/settings/${k}`]), `pages under ${i.title}`);
	else
		check(!kids, `${i.title} is one page`);
}
check(full[0] && full[full.length - 1], 'no divider at an end');

/* the full plan, with the other areas' pages added */
const plan = structuredClone(settings);
const TITLES = { cybersecure: 'CyberSecure', 'policy/zones': 'Zones', 'policy/objects': 'Objects', 'policy/table': 'Policy Table', 'policy/routing': 'Routing Table', 'network/dns': 'DHCP & DNS', 'internet/ddns': 'Dynamic DNS', 'internet/upnp': 'UPnP', 'policy/forwards': 'Port Forwarding',
	'system/access': 'Access', 'system/lights': 'Lights', 'system/backup': 'Backup & Reset', 'system/firmware': 'Firmware',
	'system/schedule': 'Scheduled Tasks', 'system/services': 'Services', 'system/diagnostics': 'Diagnostics' };
Object.keys(TITLES).forEach((k) => {
	const [ g, n ] = k.split('/');
	if (!n) return plan.children[g] ??= { title: TITLES[k], order: 6, satisfied: true };
	(plan.children[g].children ??= {})[n] ??= { title: TITLES[k], satisfied: true };
	plan.children[g].children[n].order = 20 + Object.values(PLAN).find((l) => l.includes(k)).indexOf(k);
});
const pm = menu.navModel(plan, '');
same(pm.filter(Boolean).map((i) => i.title), SHOWN, 'the full plan, top level');
for (const [ g, keys ] of Object.entries(PLAN))
	same(pm.find((i) => i?.title == g).kids.map((k) => k.key), keys, `plan pages under ${g}`);

/* an unknown or forbidden page never shows */
const odd = structuredClone(plan);
odd.children.storage = { title: 'Storage', satisfied: true };
odd.children.system.children.secret = { title: 'Secret', satisfied: false };
odd.children.system.children.raw = { satisfied: true };
same(menu.navModel(odd, ''), pm, 'unknown, forbidden and untitled pages stay out');

/* search */
const found = (q) => menu.navModel(plan, q).flatMap((i) => i.kids || [ i ]).map((k) => k.title);
same(found('port forw'), [ 'Port Forwarding' ], 'search finds a nested page');
check(found('password').includes('Access'), 'search finds a page by what it does');
same(found('internet').length, 3, 'a group title finds its pages');
same(found('zzz'), [], 'nothing found');
check(menu.navModel(plan, 'dns').every(Boolean), 'no dividers while searching');

/* the current page */
const cur = (p) => menu.navCurrent(pm, p.split('/'));
same([ 'internet/connections', 'internet/ddns', 'networks', 'wifi/chanai', 'management', 'nowhere' ].map(cur),
	[ 'internet/connections', 'internet/ddns', 'networks', 'wifi', 'management', null ], 'current page');

/* pages of other areas, which may not be in this copy */
const later = new Set(Object.keys(TITLES).map((k) => `admin/settings/${k}`).concat('admin/logs'));

/* the older addresses still answer */
for (const p of [ 'settings/networks', 'settings/internet', 'settings/management', 'settings/system', 'settings/security', 'settings/policy/policies', 'status/logs/events' ])
	check(paths[`admin/${p}`]?.action, `admin/${p} answers`);
for (const [ p, n ] of Object.entries(paths))
	if (n.action?.type == 'alias')
		check(paths[n.action.path]?.action?.type == 'view' || later.has(n.action.path), `alias ${p} leads to a page`);
	else if (n.action?.type == 'view')
		check(fs.existsSync(`${pkg}/htdocs/luci-static/resources/view/${n.action.path}.js`), `view of ${p} exists`);

/* every icon the script names is in the sprite */
const sprite = read(`${theme}/htdocs/luci-static/cortex/icons.svg`);
for (const m of pm.flatMap((i) => i ? [ i, ...(i.kids || []) ] : []))
	check(sprite.includes(`id="i-${m.icon}"`), `icon ${m.icon}`);

check(/L\.require\('cortex\.apply'\)/.test(read(`${theme}/ucode/template/themes/cortex/footer.ut`)), 'safe apply is loaded on every page');

/* wording and links of the frame and the main pages */
const V = `${pkg}/htdocs/luci-static/resources/view/cortex`;
const T = `${theme}/ucode/template/themes/cortex`;
const OWN = [ ...[ 'dashboard', 'dashw', 'devices', 'clients', 'topology', 'insights', 'setup', 'set/overview' ].map((n) => [ `${V}/${n}.js`, `${V}/../../cortex/${n}.js` ].find(fs.existsSync)),
	`${theme}/htdocs/luci-static/resources/menu-cortex.js`, `${T}/header.ut`, `${T}/sysauth.ut`, `${T}/footer.ut` ];
for (const f of OWN) {
	const name = path.basename(f);
	const text = read(f).replace(/\/\*[\s\S]*?\*\/|\{#[\s\S]*?#\}/g, '').replace(/(^|\s)\/\/.*$/gm, '');

	for (const m of text.match(/_\(\s*(['`"])(?:\\.|(?!\1)[\s\S])*\1/g) || [])
		check(!/openwrt|luci\b|\buci\b|nokia|gpon|fibre uplink|jiofiber|\bsim card|\bpoe\b|6 ghz|tailscale|amnezia|unifi/i.test(m), `${name}: wording ${m}`);
	check(!/ZentraOS \d/.test(text), `${name}: the version is written out`);
	for (const [ , p ] of text.matchAll(/['"`](admin(?:\/[a-z0-9_-]+)+)/g))
		check(paths[p] || later.has(p) || /^admin\/(logout|menu)$/.test(p), `${name}: link ${p}`);
}

/* the version in the files outside the web interface is the one it shows */
const os = read(`${theme}/root/usr/share/cortex/release`).trim();
const image = `${pkg}/../../image/files`;
if (fs.existsSync(image)) {
	check(read(`${image}/etc/banner`).replace(/(\S) (?=\S )/g, '$1').replace(/ +/g, ' ').toLowerCase().includes(os.toLowerCase()), `login banner says ${os}`);
	check(read(`${image}/usr/lib/os-release`).includes(`PRETTY_NAME="${os}"`), 'os-release');
	check(read(`${image}/etc/openwrt_release`).includes(`DISTRIB_DESCRIPTION='${os}'`), 'release file');
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
