'use strict';
'require view';
'require dom';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.system as sys';

/*
 * Settings > System > Services: what runs on the router, in plain words.
 * The list and what may be done with each is zentra.system SERVICES.
 * Licensed to the public under the Apache License 2.0.
 */

const NAME = {
	network: [ _('Network'), _('Internet connections, networks and ports') ],
	wpad: [ _('WiFi'), _('WiFi names, passwords and roaming') ],
	dnsmasq: [ _('DNS and DHCP'), _('Gives devices their addresses and looks up names') ],
	firewall: [ _('Firewall'), _('Rules, port forwards and zones') ],
	uhttpd: [ _('Web Page'), _('This management page') ],
	rpcd: [ _('Management'), _('Answers this management page') ],
	odhcpd: [ _('IPv6 Addresses'), _('Gives devices their IPv6 addresses') ],
	dropbear: [ _('SSH'), _('Command line access') ],
	sysntpd: [ _('Time Synchronization'), _('Sets the clock from the Internet') ],
	cron: [ _('Scheduled Tasks'), _('Runs tasks at set times') ],
	log: [ _('System Log'), _('Collects the messages of all services') ],
	'adblock-fast': [ _('Ad Blocking'), _('Blocks advertising and tracking names') ],
	'https-dns-proxy': [ _('Encrypted DNS'), _('Sends name lookups over HTTPS') ],
	banip: [ _('IP Blocking'), _('Blocks addresses from threat lists') ],
	miniupnpd: [ _('UPnP'), _('Lets devices open ports themselves') ],
	ddns: [ _('Dynamic DNS'), _('Keeps a name pointed at this router') ],
	sqm: [ _('Smart Queues'), _('Keeps the connection responsive under load') ],
	'cortex-multiwan': [ _('Multiple Internet Connections'), _('Failover and load balancing') ],
	'cortex-limit': [ _('Speed Limits'), _('Limits the speed of devices') ],
	'cortex-clientid': [ _('Device Recognition'), _('Finds out what each device is') ],
	'cortex-live': [ _('Live Statistics'), _('Current speeds on the dashboard') ],
	'cortex-latency': [ _('Latency Monitor'), _('Measures the response time of the Internet') ],
	'cortex-chanai': [ _('Channel AI'), _('Picks good WiFi channels') ],
	nlbwmon: [ _('Traffic Usage'), _('Counts the traffic of each device') ],
	collectd: [ _('History'), _('Records the charts') ],
	'cortex-led': [ _('Lights'), _('The lights on the front') ]
};

/* these cut the page off for a moment */
const CUTS = [ 'network', 'wpad', 'uhttpd', 'rpcd', 'firewall' ];

return view.extend({
	load: () => Promise.all([ sys.answer(sys.services()).catch(() => null), sys.useStyles() ]),

	render([ r ]) {
		this.root = sys.page([]);
		this.draw(r?.services);
		data.poll(() => this.busy ? Promise.resolve() : this.refresh(), 10);

		return this.root;
	},

	refresh() {
		return sys.answer(sys.services()).then((r) => { if (!this.busy) this.draw(r.services); }, () => {});
	},

	async act(s, action) {
		const [ name ] = NAME[s.name] || [ s.name ];

		if ((action == 'stop' || CUTS.includes(s.name)) && !await sys.ask({
			title: (action == 'stop' ? _('Stop %s?') : _('Restart %s?')).format(name), ok: action == 'stop' ? _('Stop') : _('Restart'), danger: action == 'stop',
			body: action == 'stop' ? _('What it does stops until you start it again or the router restarts.') : _('Devices, or this page, can lose their connection for some seconds.') }))
			return;

		this.busy = s.name;
		this.draw();
		try { await sys.job(sys.service(s.name, action)); }
		catch (e) {
			/* a restart of these ends the very connection we ask on */
			if (!(CUTS.includes(s.name) && e.message == sys.SILENT))
				sys.notify(e);
		}
		this.busy = null;
		await this.refresh();
		this.draw();
	},

	draw(list) {
		if (list)
			this.list = list;
		if (!this.list) {
			dom.content(this.root, set.info(sys.SILENT));
			return;
		}
		/* keep the keyboard focus over a refresh */
		const id = document.activeElement?.getAttribute?.('data-act');
		const act = (s, action, label) => {
			const b = sys.link(label, () => this.act(s, action));

			b.setAttribute('data-act', `${s.name}.${action}`);
			b.setAttribute('aria-label', `${label}: ${(NAME[s.name] || [ s.name ])[0]}`);
			b.disabled = !!this.busy;

			return b;
		};

		dom.content(this.root, [
			set.info(_('Essential services can be restarted, but not stopped. Settings of a service are on its own page.')),
			set.table([
				[ _('Service'), (s) => E('div', {}, [ E('strong', {}, [ (NAME[s.name] || [ s.name ])[0] ]), E('div', { 'class': 'u-muted' }, [ (NAME[s.name] || [])[1] || '' ]) ]) ],
				[ _('Status'), (s) => this.busy == s.name ? _('Working…') : !s.used && !s.running ? set.status(false, _('Off in its settings')) : s.once ? set.status(s.enabled, s.enabled ? _('Active') : _('Off')) : set.status(s.running, s.running ? _('Running') : _('Stopped')) ],
				[ _('Start with the Router'), (s) => s.keep ? _('Always') : E('input', { 'type': 'checkbox', 'class': 'u-toggle', 'role': 'switch', 'checked': s.enabled ? '' : null, 'disabled': this.busy ? '' : null,
					'data-act': `${s.name}.boot`, 'aria-label': _('Start with the Router'), 'change': (ev) => this.act(s, ev.target.checked ? 'enable' : 'disable') }) ],
				[ '', (s) => E('div', { 'class': 'u-sacts' }, [
					!s.used && !s.running ? '' : s.running || s.once ? act(s, 'restart', _('Restart')) : act(s, 'start', _('Start')),
					!s.keep && (s.running || s.once && s.used) ? act(s, 'stop', _('Stop')) : '' ]) ]
			], this.list)
		]);
		if (id)
			this.root.querySelector(`[data-act="${id}"]`)?.focus();
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
