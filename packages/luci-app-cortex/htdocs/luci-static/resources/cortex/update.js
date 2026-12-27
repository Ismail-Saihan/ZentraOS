'use strict';
'require baseclass';
'require dom';
'require poll';
'require rpc';
'require ui';
'require cortex.data as data';

/*
 * Online updates in the browser: the "update available" notice, the question
 * before installing, and the screen that stays until the router is back.
 * Nothing is downloaded before the person says yes (zentra.update).
 * Licensed to the public under the Apache License 2.0.
 */

const callStatus = rpc.declare({ object: 'zentra.update', method: 'status', expect: { '': {} }, reject: true });
const callCheck = rpc.declare({ object: 'zentra.update', method: 'check', expect: { '': {} }, reject: true });
const callSkip = rpc.declare({ object: 'zentra.update', method: 'skip', params: [ 'version' ], expect: { '': {} }, reject: true });
const callInstall = rpc.declare({ object: 'zentra.update', method: 'install', params: [ 'version' ], expect: { '': {} }, reject: true });
const callChanges = rpc.declare({ object: 'uci', method: 'changes', expect: { changes: {} } });

const LATER = 'cortex.update.later', SHOWN = 'cortex.update.shown';
/* how long "Later" keeps the notice away, and how old a check may be when a page opens */
const SNOOZE = 24 * 3600 * 1000, STALE = 3600;

/* option auto of /etc/config/zentra-update (zentra/update.uc), as choices */
const MODES = [
	[ '1', _('Tell me'), _('Checks every 6 hours and shows an Update button. You decide when to install.'), 'activity' ],
	[ '2', _('Install automatically'), _('Installs a version between 3 and 4 a.m., three days after it comes out. Internet and WiFi stop for about 5 minutes then.'), 'clock' ],
	[ '0', _('Do not check'), _('Look for updates yourself under Settings › System.'), 'ban' ]
];

const NOTE = { New: _('New'), Fixed: _('Fixed'), Security: _('Security') };
const FAILED = {
	network: _('The router could not reach the update server. Check the Internet connection and try again.'),
	signature: _('The update was not signed by the ZentraOS key, so the router refused it.'),
	manifest: _('The description of the update is damaged. Try again later.'),
	board: _('This update is for another router model.'),
	changed: _('The available version has changed. Check for updates again.'),
	memory: _('There is not enough free memory to download the update. Restart the router and try again.'),
	download: _('The download did not finish. Check the Internet connection and try again.'),
	image: _('The downloaded file failed the check and was thrown away.'),
	install: _('The router could not start the installation.'),
	busy: _('Another installation is running. Try again in a few minutes.'),
	pending: _('A network change is waiting for your confirmation. Confirm or undo it, then update.'),
	stalled: _('The update stopped without finishing. Restart the router, then check for updates again.'),
	none: _('This update is no longer offered. Check for updates again.')
};

/* a download or check that reports nothing new for this long has died */
const STALL = 180000;

const sleep = (ms) => new Promise((r) => window.setTimeout(r, ms));
const within = (p, ms) => Promise.race([ p, sleep(ms).then(() => { throw new Error('timeout'); }) ]);
const stored = (area, key) => { try { return window[area].getItem(key); } catch (e) { return null; } };
const store = (area, key, value) => { try { window[area].setItem(key, value); } catch (e) {} };

/* what the router's own page says it runs, without a sign-in */
function running() {
	return within(window.fetch(L.url(), { cache: 'no-store', credentials: 'same-origin' }), 5000)
		.then((r) => r.text())
		.then((t) => /data-os="ZentraOS ([0-9.]+)"/.exec(t)?.[1] || '')
		.catch(() => null);
}

const button = (label, fn, cls) => E('button', { 'type': 'button', 'class': `btn ${cls || ''}`, 'click': fn }, [ label ]);

return baseclass.extend({
	status: () => callStatus(),
	check: () => callCheck(),
	message: (code) => FAILED[code] || FAILED.install,
	MODES,

	/* looks now and waits for the answer: the status after it */
	async checkNow(was) {
		let st = was || await this.status();
		const before = st.checked;

		await this.check();
		for (let i = 0; i < 25 && st.checked == before; i++) {
			await sleep(2000);
			st = await this.status();
		}

		return st;
	},

	/* the changes of a version, under their headings */
	notes(st) {
		return E('div', { 'class': 'u-upd-notes' }, Object.keys(NOTE).filter((k) => st.notes?.[k]?.length).map((k) => E('div', {}, [
			E('h5', { 'class': `u-upd-k ${k.toLowerCase()}` }, [ NOTE[k] ]),
			E('ul', {}, st.notes[k].map((t) => E('li', {}, [ t ])))
		])));
	},

	/* every signed-in page: the screen of a running update, else the notice */
	async start() {
		let st = await this.status();

		if (st.busy)
			return this.watch(st.progress?.version || st.version);

		/* another tab or person may start one */
		window.setInterval(() => this.screen || this.status().then((s) => s.busy && this.watch(s.progress?.version || s.version)).catch(() => {}), 15000);

		if (st.auto && Date.now() / 1000 - (st.checked || 0) > STALE) {
			st = await this.checkNow(st);
		}
		this.offer(st);
	},

	offer(st) {
		if (!st.available || st.skipped)
			return;

		ui.showIndicator('zentra-update', _('Update'), () => this.prompt(st), 'active');

		const [ v, until ] = String(stored('localStorage', LATER) || '').split(' ');

		if (stored('sessionStorage', SHOWN) != st.version && !(v == st.version && Date.now() < +until) && !document.body.classList.contains('u-wizard'))
			this.prompt(st);
	},

	prompt(st) {
		if (document.body.classList.contains('modal-overlay-active'))
			return;
		store('sessionStorage', SHOWN, st.version);
		ui.showModal([ _('Update Available') ], [
			E('div', { 'class': 'u-upd-head' }, [
				E('span', { 'class': 'u-upd-ico' }, [ data.icon('download') ]),
				E('div', {}, [ E('strong', {}, [ `ZentraOS ${st.version}` ]),
					E('span', { 'class': 'u-muted' }, [ [ _('Installed: %s').format(st.current), st.date, data.fmtBytes(st.size) ].filter(Boolean).join(' · ') ]) ])
			]),
			this.notes(st),
			E('div', { 'class': 'right u-upd-btns' }, [
				button(_('Skip This Version'), () => callSkip(st.version).then(() => { ui.hideIndicator('zentra-update'); ui.hideModal(); }), 'u-upd-skip'),
				button(_('Later'), () => { store('localStorage', LATER, `${st.version} ${Date.now() + SNOOZE}`); ui.hideModal(); }),
				button(_('Update Now'), () => this.confirm(st), 'cbi-button-positive important')
			])
		]);
	},

	async confirm(st) {
		const waiting = Object.keys(await callChanges().catch(() => ({}))).length;

		if (waiting)
			return ui.showModal([ _('Unsaved Changes') ], [
				E('p', {}, [ _('Apply or discard your unsaved changes first, then start the update.') ]),
				E('div', { 'class': 'right' }, [ button(_('Close'), ui.hideModal) ])
			]);

		ui.showModal([ _('Update to ZentraOS %s?').format(st.version) ], [
			E('div', { 'class': 'u-upd-warn' }, [ data.icon('triangle-alert'), E('ul', {}, [
				E('li', {}, [ _('Internet and WiFi stop for about 5 minutes, on every device.') ]),
				E('li', {}, [ E('strong', {}, [ _('Do not turn off the router or pull its power. That can break it.') ]) ]),
				E('li', {}, [ _('The update cannot be cancelled once it starts. Your settings are kept.') ])
			]) ]),
			E('div', { 'class': 'right u-upd-btns' }, [
				button(_('Cancel'), ui.hideModal),
				button(_('Update Now'), (ev) => {
					ev.target.disabled = true;
					callInstall(st.version).then((r) => {
						if (!r.ok)
							throw new Error(this.message(r.error));
						ui.hideModal();
						return this.watch(st.version);
					}).catch((e) => ui.showModal([ _('The update did not start') ], [ E('p', {}, [ e.message ]), E('div', { 'class': 'right' }, [ button(_('Close'), ui.hideModal) ]) ]));
				}, 'cbi-button-negative important')
			])
		]);
	},

	/* the screen over everything: no way to close it while the router works */
	cover(version) {
		const bar = E('div'), pct = E('span', { 'class': 'u-upd-pct' }), title = E('h3'), text = E('p'), acts = E('div', { 'class': 'u-upd-acts' });
		const track = E('div', { 'class': 'u-upd-bar', 'role': 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, [ bar ]);
		const warn = E('div', { 'class': 'u-upd-power' }, [ data.icon('triangle-alert'), E('span', {}, [ _('Do not turn off the router. Keep it connected to power.') ]) ]);
		const node = E('div', { 'class': 'u-upd', 'role': 'alertdialog', 'aria-modal': 'true' }, [
			E('div', { 'class': 'u-upd-card', 'tabindex': '-1' }, [ E('span', { 'class': 'u-upd-ico' }, [ data.icon('download') ]), title, text, track, pct, warn, acts ])
		]);

		ui.hideModal();
		poll.stop();
		document.body.appendChild(node);
		for (const el of document.body.children)
			if (el != node) el.inert = true;
		document.body.classList.add('u-upd-on');
		node.firstChild.focus();

		let shown = 0;

		return {
			node,
			show(head, line, percent) {
				dom.content(title, [ head ]);
				dom.content(text, [ line ]);
				shown = Math.max(shown, Math.min(100, Math.round(percent)));
				bar.style.width = `${shown}%`;
				track.setAttribute('aria-valuenow', shown);
				dom.content(pct, [ `${shown}%` ]);
			},
			end(kind, head, line, label, fn) {
				node.classList.add(kind);
				dom.content(title, [ head ]);
				dom.content(text, [ line ]);
				for (const el of [ track, pct, warn ]) el.hidden = true;
				dom.content(acts, [ button(label, fn, 'cbi-button-positive important') ]);
			},
			close() {
				for (const el of document.body.children) el.inert = false;
				document.body.classList.remove('u-upd-on');
				node.remove();
			}
		};
	},

	async watch(version) {
		if (this.screen)
			return;

		const s = this.screen = this.cover(version);
		const head = _('Updating to ZentraOS %s').format(version);
		const t0 = Date.now();
		let installing = 0, gone = false, mark = null, moved = Date.now();

		s.show(head, _('Starting the update…'), 1);
		for (;;) {
			await sleep(1500);

			const st = gone ? null : await within(this.status(), 6000).catch(() => null);
			const p = st?.progress;

			if (p?.phase == 'error' && p.version == version) {
				this.screen = null;
				return s.end('bad', _('The update failed'), this.message(p.error), _('Close'), () => window.location.reload());
			}
			/* the router answers, but the job that reports is gone */
			if (st && !installing) {
				const now = `${p?.phase} ${p?.time}`;

				if (now != mark) {
					mark = now;
					moved = Date.now();
				}
				if (p?.phase != 'install' && Date.now() - moved > STALL) {
					this.screen = null;
					return s.end('bad', _('The update stopped'), this.message('stalled'), _('Close'), () => window.location.reload());
				}
			}
			if (p?.phase == 'install' && !installing)
				installing = Date.now();
			/* an update that was started elsewhere may be past all reports */
			if (!st && !installing && Date.now() - t0 > 30000)
				installing = Date.now();

			if (installing) {
				const now = await running();

				if (now === version)
					return s.end('good', _('Update complete'), _('The router now runs ZentraOS %s.').format(version), _('Sign In'), () => { window.location.href = L.url(); });
				if (now === null)
					gone = true;
				else if (gone && now)
					return s.end('bad', _('The update did not take'), _('The router is back, but still runs ZentraOS %s.').format(now), _('Reload'), () => window.location.reload());

				const sec = (Date.now() - installing) / 1000;

				s.show(head, sec > 420 ? _('This takes longer than usual. Leave the router powered and keep this page open.')
					: gone ? _('The router is restarting. This page continues by itself.') : _('Installing the update…'), 70 + 28 * (1 - Math.exp(-sec / 90)));
			}
			else if (p?.phase == 'download')
				s.show(head, _('Downloading the update… %d%%').format(p.percent), 3 + p.percent * 0.62);
			else if (p?.phase == 'verify')
				s.show(head, _('Checking the download…'), 67);
		}
	}
});
