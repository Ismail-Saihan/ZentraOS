'use strict';
'require view';
'require dom';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.system as sys';
'require cortex.update as update';
'require uci';

/*
 * Settings > System > Firmware: the running version, online updates
 * (cortex.update), and installing an image from a file. zentra.system checks
 * the image and refuses one that is not for this router; only the checked
 * file can be installed.
 * Licensed to the public under the Apache License 2.0.
 */

return view.extend({
	load: () => Promise.all([ data.board(), sys.status().catch(() => ({})), sys.useStyles(), update.status().catch(() => null), uci.load('zentra-update').catch(() => null) ]),

	render([ board, status, , online ]) {
		const rel = board?.release || {};

		this.status = status || {};

		return sys.page([
			set.box(_('Installed Firmware'), 'cpu', [
				sys.row(_('Version'), rel.description || [ rel.distribution, rel.version ].filter(Boolean).join(' ') || '-'),
				sys.row(_('Build'), rel.revision || '-'),
				sys.row(_('Kernel'), board?.kernel || '-'),
				sys.row(_('Router'), board?.model || '-')
			]),
			this.updates(online),
			sys.section('install', _('Install From a File'), [
				sys.row(_('Firmware File'), [ sys.file(_('Choose a Firmware File'), '.bin,.itb,.img', (f) => this.install(f)),
					sys.help(_('The router checks that the file is complete and made for this model before it asks you to install it.')) ])
			])
		]);
	},

	updates(st) {
		const box = E('div');
		const draw = (s, note) => dom.content(box, [
			sys.row(_('Status'), !s ? _('Updates are not available.') : set.status(!s.available && !s.error, s.available ? _('ZentraOS %s is available').format(s.version)
				: s.error ? _('Could not check') : s.checked ? _('Up to date') : _('Not checked yet'))),
			s ? sys.row(_('Last Checked'), s.checked ? new Date(s.checked * 1000).toLocaleString() : _('Never')) : '',
			s?.error ? sys.warn(update.message(s.error)) : '',
			note ? E('p', { 'class': 'spinning' }, [ note ]) : '',
			s?.available ? sys.row(_('What Is New'), update.notes(s)) : '',
			s ? sys.row('', [ E('div', { 'class': 'u-upd-btns' }, [
				sys.button(_('Check Now'), () => check(s)),
				s.available ? sys.button(_('Update Now'), () => update.confirm(s), 'cbi-button-positive important') : ''
			]) ]) : ''
		]);
		const check = async (s) => {
			draw(s, _('Checking for updates…'));
			try {
				await update.check();
				let now = s;
				for (let i = 0; i < 25 && now.checked == s.checked; i++) {
					await sys.wait(2000);
					now = await update.status();
				}
				draw(now);
			}
			catch (e) { draw(s); sys.notify(e); }
		};
		const auto = E('input', { 'type': 'checkbox', 'change': async () => {
			uci.set('zentra-update', 'main', 'auto', auto.checked ? '1' : '0');
			await uci.save();
			set.staged();
		} });

		auto.checked = uci.get('zentra-update', 'main', 'auto') != '0';
		draw(st);

		return sys.section('update', _('Software Update'), [ box,
			sys.row(_('Automatic Check'), [ E('label', {}, [ auto, ' ', _('Look for new versions every 6 hours') ]),
				sys.help(_('Nothing is downloaded or installed until you press Update Now.')) ]) ]);
	},

	async install(file) {
		try {
			if (this.status.image_max && file.size > this.status.image_max)
				throw new Error(_('This file is larger than the memory of this router.'));
			/* it is held in RAM, with room left for the services */
			if (this.status.free && file.size + 16 * 1024 * 1024 > this.status.free)
				throw new Error(_('There is not enough free memory to upload this file. Restart the router and try again.'));

			const r = await sys.sendFile(_('Install Firmware'), file, 'image', () => sys.imageCheck());
			const f = new set.Form();
			const facts = [ [ _('File'), file.name ], [ _('Made for this router'), r.device ? _('Yes') : _('No') ], [ _('Version'), r.version || '-' ],
				[ _('Size'), data.fmtBytes(r.size) ], [ 'SHA-256', E('pre', {}, [ r.sha256 || '-' ]) ] ];
			const table = set.table([ [ '', (x) => x[0] ], [ '', (x) => x[1] ] ], facts);

			if (!r.ok) {
				console.warn('firmware refused', r.message);
				await sys.ask({ title: _('This firmware cannot be installed'), ok: _('Close'), body: [
					!r.device ? _('The file is not a firmware for this router. Installing it could make the router unusable.') :
						!r.fits ? _('The file is too large for this router.') : _('The file is damaged or incomplete. Download it again.'),
					table ] });
				return;
			}

			f.check('keep', _('Settings'), r.keep, _('Keep the settings of this router'), { help: r.keep ? _('Off: the router starts with factory settings.') : _('This image cannot take over the settings: the router starts with factory settings.') });
			if (!r.keep)
				f.node.querySelector('input').disabled = true;
			f.refresh();

			if (!await sys.ask({ title: _('Install this firmware?'), ok: _('Install and Restart'), danger: true, body: [
				sys.warn(_('Do not cut the power until the router is back. This takes about five minutes, without Internet and WiFi.')), table, f.node ] })) {
				await sys.discard('image');
				return;
			}

			const keep = f.values().keep;
			const { id } = await sys.answer(sys.imageFlash(r.sha256, keep));
			let out = '', refused = null;

			/* a refusal comes at once; when it works, the router stops answering */
			await Promise.race([ sys.wait(6000), sys.follow(id, (t) => { out += t; }).then(() => { refused = /"error"/.test(out); }, () => {}) ]);
			if (refused) {
				console.warn('firmware', out);
				throw new Error(_('The router did not start the installation. Nothing was changed.'));
			}
			await sys.comeBack(_('Installing…'), _('The firmware is being written. Do not cut the power.'), keep ? [] : [ sys.FACTORY_IP ]);
		}
		catch (e) { sys.notify(e); }
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
