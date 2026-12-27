'use strict';
'require view';
'require rpc';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.system as sys';

/*
 * Settings > System > Backup & Reset. The download is the router's
 * settings archive (cgi-backup); a restore is uploaded, checked and listed
 * by zentra.system before anything is replaced.
 * Licensed to the public under the Apache License 2.0.
 */

function download(ev) {
	const form = E('form', { 'method': 'post', 'action': `${L.env.cgi_base}/cgi-backup`, 'enctype': 'application/x-www-form-urlencoded' },
		E('input', { 'type': 'hidden', 'name': 'sessionid', 'value': rpc.getSessionID() }));

	ev.currentTarget.parentNode.appendChild(form);
	form.submit();
	form.remove();
}

/* larger files are no settings backup, and would fill the memory */
const MAX = 16 * 1024 * 1024;

async function restore(file) {
	try {
		if (file.size > MAX)
			throw new Error(_('This file is too large for a settings backup.'));

		const b = await sys.sendFile(_('Restore from a File'), file, 'backup', () => sys.backupCheck());

		if (!await sys.ask({ title: _('Restore this backup?'), ok: _('Restore and Restart'), danger: true, body: [
			_('All settings of the router are replaced by the ones in this file, including the passwords. Then the router restarts.'),
			set.table([ [ '', (r) => r[0] ], [ '', (r) => r[1] ] ], [
				[ _('File'), file.name ], [ _('Router name'), b.hostname || '-' ], [ _('Router address afterwards'), b.lan || '-' ], [ _('Files'), String(b.files.length) ] ]),
			E('details', { 'class': 'u-slot-det' }, [ E('summary', {}, [ _('Show the files') ]), E('pre', { 'class': 'u-slot-out' }, [ b.files.join('\n') ]) ])
		] })) {
			await sys.discard('backup');
			return;
		}

		await sys.job(sys.backupRestore(b.sha256));
		await sys.comeBack(_('Restoring…'), _('The settings are restored and the router is restarting.'), [ b.lan ]);
	}
	catch (e) { sys.notify(e); }
}

async function reset() {
	if (!await sys.ask({ title: _('Reset to factory settings?'), word: 'RESET', ok: _('Erase and Restart'), danger: true, body: [
		_('Every setting is erased: Internet login, WiFi names and passwords, networks, rules and the administrator password. This cannot be undone. Download a backup first.'),
		_('Afterwards the router is at %s and starts with the setup.').format(sys.FACTORY_IP)
	] }))
		return;

	try {
		/* the router goes down while it answers: no answer is fine */
		await sys.answer(sys.factoryReset('RESET'));
		await sys.comeBack(_('Resetting…'), _('The router erases its settings and restarts. Your WiFi name and password change back, too.'), [ sys.FACTORY_IP ]);
	}
	catch (e) { sys.notify(e); }
}

return view.extend({
	load: () => sys.useStyles(),

	render: () => sys.page([
		sys.section('backup', _('Backup'), [
			sys.row(_('Save'), [ sys.button([ data.icon('download'), ' ', _('Download Backup') ], download),
				sys.help(_('One file with all settings of this router. It holds passwords and keys: keep it in a safe place.')) ]),
			sys.row(_('Restore'), [ sys.file(_('Choose a Backup File'), '.gz,.tgz,application/gzip', restore),
				sys.help(_('The file is checked and shown to you before anything changes.')) ])
		]),
		sys.section('reset', _('Factory Reset'), [
			sys.row(_('Reset'), [ sys.button(_('Reset to Factory Settings'), reset, 'u-danger'),
				sys.help(_('Erases every setting. The firmware stays as it is.')) ])
		])
	]),

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
