'use strict';
'require baseclass';
'require dom';
'require rpc';
'require ui';
'require uci';
'require cortex.data as data';
'require cortex.set as set';

/*
 * Shared by the pages under Settings > System: the zentra.system calls,
 * its answers in words, dialogs, uploads and waiting for a restart.
 * Licensed to the public under the Apache License 2.0.
 */

const call = (method, params) => rpc.declare({ object: 'zentra.system', method, params, expect: { '': {} } });
const callJob = call('job', [ 'id', 'offset' ]);

/* { error: code } of zentra.system -> a sentence */
const ERROR = {
	failed: _('The router could not do this. The log may say why.'),
	write: _('The router could not save this. Its storage may be full.'),
	busy: _('The router is changing the list itself. Try again in a moment.'),
	gone: _('This has changed in the meantime. Reload the page and try again.'),
	upload: _('The file did not arrive on the router. Try again.'),
	unchecked: _('The file has to be checked again. Choose it once more.'),
	keep: _('This image cannot take over the settings.'),
	updating: _('An update is being installed. Try again when it is done.'),
	pending: _('A network change is waiting for your confirmation. Confirm or undo it first.'),
	archive: _('This file is not a readable backup.'),
	nobackup: _('This archive holds no router settings.'),
	unsafe: _('This archive holds unsafe file names and was refused.'),
	other: _('This router uses a certificate of its own, which is left alone.'),
	essential: _('The router needs this service to work.'),
	host: _('Enter an address or a name, e.g. 192.0.2.1 or example.net.'),
	wan: _('This Internet connection does not exist.'),
	down: _('This Internet connection is down.'),
	count: _('Enter a number from 1 to 100.'),
	server: _('Enter the IP address of a DNS server.'),
	type: _('Choose a record type.'),
	many: _('Too many tests are running. Stop one first.'),
	invalid: _('This is not a valid public SSH key.'),
	private: _('This is a private key. Never share it: paste the public one, usually the file ending in .pub.'),
	short: _('This RSA key is too short. Use at least 2048 bits, or an Ed25519 key.'),
	exists: _('This key is already in the list.'),
	when: _('This schedule is not valid.'),
	command: _('Enter one command on one line, up to 500 characters.'),
	name: _('Use a name of up to 60 characters.'),
	managed: _('This command belongs to a service of the router.')
};
const SILENT = _('The router did not answer. Reload this page to try again.');

/* a zentra.system answer, or an Error with a plain sentence */
function answer(p) {
	return Promise.resolve(p).catch((e) => {
		console.warn('zentra.system', e);
		throw new Error(SILENT);
	}).then((r) => {
		if (r?.error) {
			if (!ERROR[r.error])
				console.warn('zentra.system', r);
			throw Object.assign(new Error(ERROR[r.error] || ERROR.failed), { code: r.error });
		}

		return r;
	});
}

const wait = (ms) => new Promise((ok) => window.setTimeout(ok, ms));

/* follow a job: ontext(new output); resolves { code } at its end */
async function follow(id, ontext, stopped) {
	let at = 0, missed = 0;

	for (;;) {
		let r = null;

		try { r = await callJob(id, at); }
		catch (e) { if (++missed > 5) throw new Error(SILENT); }

		if (r?.error)
			throw new Error(ERROR[r.error] || ERROR.failed);
		if (r) {
			missed = 0;
			at = r.next;
			if (r.out)
				ontext?.(r.out);
			if (r.done || stopped?.())
				return { code: r.code };
		}
		await wait(700);
	}
}

/* start a helper job and give its JSON answer */
async function job(p) {
	let out = '', r = null;
	const { id } = await answer(p);

	await follow(id, (t) => { out += t; });

	/* a tool may have written a line before it */
	try { r = JSON.parse(out.trim().split('\n').pop()); }
	catch (e) { console.warn('zentra.system job', out); }

	return answer(r || { error: 'failed' });
}

/* o: { title, body, ok, danger, word }: word has to be typed first.
 * -> Promise of true or false */
function ask(o) {
	return new Promise((done) => {
		const opener = document.activeElement;
		const end = (v) => { ui.hideModal(); opener?.focus?.(); done(v); };
		const go = E('button', { 'type': 'button', 'class': `btn ${o.danger ? 'cbi-button-negative' : 'cbi-button-positive'} important`,
			'disabled': o.word ? '' : null, 'click': () => end(true) }, [ o.ok || _('Continue') ]);
		const cancel = E('button', { 'type': 'button', 'class': 'btn', 'click': () => end(false) }, [ _('Cancel') ]);
		const typed = o.word ? E('input', { 'type': 'text', 'class': 'cbi-input-text', 'autocomplete': 'off', 'aria-label': _('Type %s to confirm').format(o.word),
			'input': (ev) => { go.disabled = ev.target.value.trim() != o.word; } }) : null;

		ui.showModal([ o.title ], [
			...[].concat(o.body).map((b) => typeof b == 'string' ? E('p', {}, [ b ]) : b),
			typed ? E('p', {}, [ _('Type %s to confirm').format(o.word), ' ', typed ]) : '',
			E('div', { 'class': 'button-row' }, [ cancel, go ])
		]);
		requestAnimationFrame(() => (typed || cancel).focus());
	});
}

const notify = (e) => ui.addNotification(null, E('p', {}, [ e?.message || String(e) ]), 'warning');

/* is a router's web page there? Certificates and logins do not matter. */
const reachable = (url) => new Promise((ok) => {
	const img = new Image();
	const t = window.setTimeout(() => ok(false), 4000);

	img.onload = () => { window.clearTimeout(t); ok(true); };
	img.onerror = () => { window.clearTimeout(t); ok(false); };
	img.src = `${url}${L.resource('icons/loading.svg')}?${Math.random()}`;
});

/*
 * The router restarts: wait until it has gone, then until it is back at one
 * of the hosts (default: this address), and open it. A dialog tells.
 */
async function comeBack(title, text, hosts) {
	const urls = [ ...new Set([ location.host ].concat((hosts || []).filter(Boolean))) ].map((h) => `${location.protocol}//${h}`);
	const note = E('p', { 'class': 'spinning', 'role': 'status' }, [ _('Waiting for the router to come back…') ]);
	const t0 = Date.now();
	let gone = false;

	ui.showModal([ title ], [ E('p', {}, [ text ]), note ]);
	while (!gone && Date.now() - t0 < 90000) {
		await wait(2000);
		gone = !(await reachable(urls[0]));
	}
	for (;;) {
		for (const u of urls)
			if (await reachable(u)) {
				location.href = u + L.url();
				return;
			}
		if (Date.now() - t0 > 200000)
			dom.content(note, [ _('This takes longer than usual. If the address of the router has changed, open the new one: %s').format(urls.join(' ')) ]);
		await wait(3000);
	}
}

/* the address of a router with factory settings */
const FACTORY_IP = '192.168.1.1';

function restart() {
	return ask({ title: _('Restart the router?'), body: _('The router restarts now. Every device loses its connection for about two minutes.'), ok: _('Restart'), danger: true })
		.then((yes) => yes && set.reboot().then((r) => {
			if (r != 0) {
				console.warn('reboot', r);
				throw new Error(ERROR.failed);
			}

			return comeBack(_('Restarting…'), _('The router is restarting.'));
		}).catch(notify));
}

/* one file to a fixed place on the router: onprogress(percent) */
function upload(file, path, onprogress) {
	const form = new FormData();

	form.append('sessionid', rpc.getSessionID());
	form.append('filename', path);
	form.append('filedata', file);

	return L.Request.post(`${L.env.cgi_base}/cgi-upload`, form, { timeout: 0,
		progress: (ev) => ev.lengthComputable && onprogress?.(Math.round(ev.loaded * 100 / ev.total)) }).then((res) => {
		let r = null;

		try { r = res.json(); } catch (e) { }
		if (!r || r.failure) {
			console.warn('upload', r || res.status);
			throw new Error(ERROR.upload);
		}

		return r;
	});
}

return baseclass.extend({
	FACTORY_IP,
	SILENT,
	UPLOAD: { image: '/tmp/firmware.bin', backup: '/tmp/backup.tar.gz' },
	status: call('status'),
	services: call('services'),
	service: call('service', [ 'name', 'action' ]),
	tasks: call('tasks'),
	taskCheck: call('task_check', [ 'on', 'when', 'task', 'command', 'name' ]),
	sshKeys: call('ssh_keys'),
	sshKeyAdd: call('ssh_key_add', [ 'key' ]),
	sshKeyRemove: call('ssh_key_remove', [ 'data' ]),
	newCert: call('new_cert'),
	diagStart: call('diag_start', [ 'tool', 'host', 'family', 'count', 'type', 'server', 'wan' ]),
	diagStop: call('diag_stop', [ 'id' ]),
	processes: call('processes'),
	connections: call('connections'),
	imageCheck: call('image_check'),
	imageFlash: call('image_flash', [ 'sha256', 'keep' ]),
	backupCheck: call('backup_check'),
	backupRestore: call('backup_restore', [ 'sha256' ]),
	factoryReset: call('factory_reset', [ 'confirm' ]),
	discard: call('discard', [ 'kind' ]),
	answer, follow, job, ask, notify, comeBack, restart, upload, wait,

	useStyles: () => Promise.all([ set.useStyles(), data.loadCss('system') ]),

	/* the page around the forms and boxes */
	page: (nodes) => E('div', { 'class': 'u-set u-mgmt' }, nodes),

	section: (id, title, rows) => E('div', { 'class': 'u-form', 'data-sec': id }, [ title ? E('div', { 'class': 'u-fhead' }, [ title ]) : '' ].concat(rows)),

	row: (label, ctl) => E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }, [ label ]), E('div', { 'class': 'u-fctl u-fstatic' }, [].concat(ctl)) ]),

	help: (text) => E('p', { 'class': 'u-fhelp' }, [ text ]),

	warn: (text) => E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [ text ]) ]),

	button: (label, fn, cls) => E('button', { 'type': 'button', 'class': `btn ${cls || ''}`, 'click': fn }, [].concat(label)),

	link: (label, to) => E(typeof to == 'string' ? 'a' : 'button', Object.assign({ 'class': 'u-link u-bk-act' },
		typeof to == 'string' ? { 'href': to } : { 'type': 'button', 'click': to }), [ label ]),

	/* a status line under a form: say(text, bad) */
	message() {
		const node = E('div', { 'class': 'u-acts-msg', 'role': 'status' });

		return { node, say: (text, bad) => { dom.content(node, [ text || '' ]); node.className = `u-acts-msg ${bad ? 'u-bad' : 'u-ok'}`; } };
	},

	/* a file button: onfile(File) */
	file(label, accept, onfile) {
		const input = E('input', { 'type': 'file', 'accept': accept, 'hidden': '', 'change': () => {
			const f = input.files[0];

			input.value = '';
			if (f) onfile(f);
		} });

		return E('span', {}, [ input, E('button', { 'type': 'button', 'class': 'btn', 'click': () => input.click() }, [ label ]) ]);
	},

	/* the dialog of an upload with its progress -> the router's checked answer */
	async sendFile(title, file, kind, check) {
		const bar = E('div'), note = E('p', { 'class': 'spinning', 'role': 'status' }, [ _('Uploading the file…') ]);

		ui.showModal([ title ], [ E('div', { 'class': 'cbi-progressbar', 'title': '0%' }, [ bar ]), note ]);
		try {
			await upload(file, this.UPLOAD[kind], (n) => { bar.style.width = `${n}%`; bar.parentNode.title = `${n}%`; });
			dom.content(note, _('The router is checking the file…'));

			return await job(check());
		}
		catch (e) {
			this.discard(kind).catch(() => {});
			throw e;
		}
		finally {
			ui.hideModal();
		}
	},

	/* the Internet connections as choices: [[name, label]] */
	wanChoices: () => set.wans().map((s) => [ s['.name'], data.netLabel(s['.name']) ]),

	reload: (confs) => { confs.forEach((c) => uci.unload(c)); return set.loadOpt(confs); }
});
