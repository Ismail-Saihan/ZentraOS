'use strict';
'require view';
'require dom';
'require uci';
'require rpc';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.system as sys';

/*
 * Settings > System > General: name, clock, log, online lookups,
 * restart. The other parts of the old Management page have pages of their
 * own; links to its sections (#password, #backups, ...) go there.
 * Licensed to the public under the Apache License 2.0.
 */

/* time zones, the restart call: cortex/set.js; system info: cortex/data.js */
const callSetTime = rpc.declare({ object: 'luci', method: 'setLocaltime', params: [ 'localtime' ], expect: { result: 0 } });

const CONFIGS = [ 'system', 'luci', 'cortex' ];
const MOVED = { '#password': 'access', '#backups': 'backup', '#firmware': 'firmware' };

/* sizes of the log in memory, KiB */
const LOG_SIZES = [ 64, 128, 256, 512, 1024 ];
/* cron's own verbosity: from 9 on it reports no started task */
const CRON_ALL = '7', CRON_QUIET = '9';
/* uci cortex.ui: both lookups are on unless switched off (cortex-clientid icons_on(), cortex-isp.uc enabled()) */
const lookup = (k) => { const v = uci.get('cortex', 'ui', k); return v == null || [ '1', 'true', 'on' ].indexOf(v) >= 0; };

return view.extend({
	load() {
		if (MOVED[location.hash]) {
			location.replace(L.url('admin/settings/system', MOVED[location.hash]));
			return new Promise(() => {});
		}

		return Promise.all([ set.timezones(), data.info(), sys.useStyles(), set.loadOpt(CONFIGS) ]);
	},

	render([ zones, info ]) {
		this.zones = zones || {};
		this.clock = info?.localtime ? info.localtime - Date.now() / 1000 : null;
		this.root = sys.page([]);
		this.draw();

		/* the Restart links of the account menu and the Devices panel */
		const ask = () => {
			if (location.hash != '#maintenance')
				return;
			history.replaceState(null, '', location.pathname);
			sys.restart();
		};
		window.addEventListener('hashchange', ask);
		window.setTimeout(ask, 0);

		return this.root;
	},

	draw() {
		dom.content(this.root, [ this.general(), this.time(), sys.section('controls', _('Controls'), this.controls()) ]);
	},

	general() {
		const s = uci.sections('system', 'system')[0] || {};
		const ntp = uci.get('system', 'ntp') || {};
		const f = new set.Form();
		const zn = Object.keys(this.zones).sort();
		const lang = uci.get('luci', 'main') ? uci.get('luci', 'main', 'lang') || 'auto' : null;
		const langs = Object.entries(Object.assign({ en: 'English' }, uci.get('luci', 'languages'))).filter(([ k ]) => k[0] != '.');
		const size = s.log_size || '128';
		const quietCron = +(s.cronloglevel || CRON_ALL) >= +CRON_QUIET;

		if (s.zonename && zn.indexOf(s.zonename) < 0) zn.unshift(s.zonename);

		f.input('hostname', _('Router Name'), s.hostname || '', { validate: (v) => set.vHost(v), help: _('The name of this router on your network.') });
		if (lang != null && langs.length > 1)
			f.select('lang', _('Language'), lang, [ [ 'auto', _('Same as this browser') ] ].concat(langs));

		f.head(_('Time'));
		f.select('zonename', _('Time Zone'), s.zonename || 'UTC', zn.map((z) => [ z, z.replace(/_/g, ' ') ]));
		f.check('ntp', _('Time Synchronization'), ntp.enabled != '0', _('Set the clock from the Internet'));
		f.input('servers', _('Time Servers'), L.toArray(ntp.server).join(' '), { show: (v) => v.ntp, help: _('Names or addresses, separated by spaces.'),
			validate: (v) => {
				const l = v.split(/\s+/).filter(Boolean);

				return !l.length ? _('Enter at least one server.') : l.every((h) => set.isIp(h) || h.split('.').every((p) => set.HOST.test(p))) ? null : _('Enter names or addresses, separated by spaces.');
			} });
		f.check('ntpd', _('Time Server for Clients'), ntp.enable_server == '1', _('Answer time requests from the local network'), { show: (v) => v.ntp });

		f.head(_('System Log'));
		f.select('log_size', _('Log Size'), size, [ ...new Set(LOG_SIZES.map(String).concat(size)) ].sort((a, b) => a - b).map((n) => [ n, n >= 1024 ? _('%d MB').format(n / 1024) : _('%d KB').format(n) ]),
			{ help: _('Kept in memory. The oldest entries go first, and a restart clears the log.') });
		f.check('cron', _('Scheduled Tasks'), !quietCron, _('Log every start of a scheduled task'));
		f.check('remote', _('Remote Log Server'), !!s.log_ip, _('Also send the log to another computer'));
		f.input('log_ip', _('Server Address'), s.log_ip || '', { show: (v) => v.remote, placeholder: '192.0.2.10',
			validate: (v) => set.isIp(v) || set.HOST.test(v) || (v && v.split('.').every((p) => set.HOST.test(p))) ? null : _('Enter an address or a name.') });
		f.input('log_port', _('Server Port'), s.log_port || '514', { show: (v) => v.remote, validate: (v) => v.indexOf('-') >= 0 ? _('Enter one port (1-65535).') : set.vPort(v, true) });
		f.select('log_proto', _('Protocol'), s.log_proto || 'udp', [ [ 'udp', 'UDP' ], [ 'tcp', 'TCP' ] ], { show: (v) => v.remote });

		f.head(_('Online Lookups'));
		f.check('devIcons', _('Device Pictures'), lookup('device_icons'), _('Show product pictures of clients'), {
			help: _('Client pictures are loaded by the browser from Ubiquiti\'s server (static.ui.com); the router downloads Ubiquiti\'s device list once a day to match clients. Off: the built-in icons only, nothing is fetched.')
		});
		f.check('ispOn', _('Provider Lookup'), lookup('isp_lookup'), _('Show the name and logo of your Internet provider'), {
			help: _('The router asks Cloudflare (speed.cloudflare.com) once a day, and when the Internet connection changes, for the AS number of its public address, and names it from a built-in list of Indian providers. The browser loads the logo from Ubiquiti\'s server (static.ui.com). Off: nothing is fetched.')
		});

		const back = () => sys.reload(CONFIGS).then(() => this.draw());

		return set.editor({
			flat: true,
			form: f,
			back,
			saved: back,
			save: (v) => {
				const sid = s['.name'];

				set.put('system', sid, 'hostname', v.hostname);
				if (v.lang != null && v.lang != lang)
					set.put('luci', 'main', 'lang', v.lang);
				if (v.zonename != (s.zonename || 'UTC')) {
					set.put('system', sid, 'zonename', v.zonename);
					set.put('system', sid, 'timezone', this.zones[v.zonename]?.tzstring || 'UTC0');
				}

				if (v.log_size != size)
					set.put('system', sid, 'log_size', v.log_size);
				if (v.cron == quietCron)
					set.put('system', sid, 'cronloglevel', v.cron ? CRON_ALL : CRON_QUIET);
				set.put('system', sid, 'log_ip', v.remote ? v.log_ip : null);
				if (v.remote) {
					set.put('system', sid, 'log_port', v.log_port);
					set.put('system', sid, 'log_proto', v.log_proto);
				}

				for (const [ k, x ] of [ [ 'device_icons', v.devIcons ], [ 'isp_lookup', v.ispOn ] ]) {
					if (x == lookup(k)) continue;
					if (!uci.get('cortex', 'ui'))
						uci.add('cortex', 'ui', 'ui');
					set.put('cortex', 'ui', k, x ? '1' : '0');
				}

				if (!uci.get('system', 'ntp'))
					uci.add('system', 'timeserver', 'ntp');
				set.put('system', 'ntp', 'enabled', v.ntp ? (ntp.enabled == '1' ? '1' : null) : '0');
				if (v.ntp)
					set.put('system', 'ntp', 'server', v.servers.split(/\s+/).filter(Boolean));
				set.put('system', 'ntp', 'enable_server', v.ntp && v.ntpd ? '1' : (ntp.enable_server == '0' ? '0' : null));
			}
		});
	},

	/* the router's clock, and setting it by hand (not staged) */
	time() {
		if (this.clock == null)
			return '';

		const show = () => data.fmtDateTime(Date.now() / 1000 + this.clock, { tz: 0, format: { dateStyle: 'medium', timeStyle: 'short' } });
		const now = E('span', {}, [ show() ]);
		const msg = sys.message();

		data.poll(() => { now.textContent = show(); return Promise.resolve(); }, 10);

		return sys.section('clock', null, [ sys.row(_('Router Time'), [ now, ' ', sys.link(_('Use the time of this device'), () => {
			callSetTime(Math.floor(Date.now() / 1000)).then(() => data.info()).then((i) => {
				this.clock = i.localtime - Date.now() / 1000;
				now.textContent = show();
				msg.say(_('The clock is set.'));
			}).catch((e) => { console.warn(e); msg.say(sys.SILENT, true); });
		}), msg.node ]) ]);
	},

	controls() {
		return [
			sys.row(_('Setup'), sys.link(_('Run setup again'), L.url('admin/setup'))),
			sys.row(_('Restart'), sys.button([ data.icon('power'), ' ', _('Restart') ], () => sys.restart(), 'u-danger'))
		];
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
