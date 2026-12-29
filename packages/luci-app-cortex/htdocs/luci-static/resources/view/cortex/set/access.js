'use strict';
'require view';
'require dom';
'require uci';
'require rpc';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.system as sys';

/*
 * Settings > System > Access: the administrator password, SSH with its
 * keys, and how this web page is reached. Password and keys apply at once,
 * the rest is staged. When the port or scheme of this page changes, safe
 * apply follows to the new address and goes back if it does not open.
 * ZentraOS Cloud (the zentra-cloud package): Off, View only or Manage is staged; the state
 * and the code that adds the router to an account come from the router.
 * Licensed to the public under the Apache License 2.0.
 */

const CONFIGS = [ 'dropbear', 'uhttpd', 'luci', 'network', 'firewall' ];
const HOURS = [ 900, 1800, 3600, 14400, 43200, 86400 ];

/* the choices and the state: zentra-cloud (identity.uc) */
const callCloud = rpc.declare({ object: 'zentra.cloud', method: 'status', expect: { '': {} }, reject: true });
const callOwnKey = rpc.declare({ object: 'zentra.cloud', method: 'own_key', expect: { '': {} }, reject: true });
const callSharedKey = rpc.declare({ object: 'zentra.cloud', method: 'shared_key', expect: { '': {} }, reject: true });
const CLOUD_MODE = { off: _('Off'), view: _('View only'), manage: _('Manage') };
const CLOUD_STATE = { off: _('Off'), setup: _('No server address yet'), connecting: _('Not connected. The router keeps trying.'),
	refused: _('The server does not accept this router. It tries again in a few minutes.'),
	busy: _('The server asks to wait. The router tries again in a few minutes.') };
const cloud = () => callCloud().then((s) => ({ s }), (e) => ({ e }));

/* the first port of a listen list; the same address part gets the new one */
const portOf = (l, dflt) => /:(\d+)$/.exec(L.toArray(l)[0] || '')?.[1] || dflt;
const withPort = (l, port) => L.toArray(l).map((a) => a.replace(/(^|:)\d+$/, `$1${port}`));
const onePort = (v) => /^\d+$/.test(v) ? set.vPort(v, true) : _('Enter one port (1-65535).');

return view.extend({
	load: () => Promise.all([ sys.answer(sys.sshKeys()).then((r) => r.keys, () => null), sys.status().catch(() => ({})), sys.useStyles(), set.loadOpt(CONFIGS),
		cloud(), set.loadOpt([ 'zentra-cloud' ]).catch(() => null) ]),

	render([ keys, status, , , cloudNow ]) {
		this.keys = keys;
		this.status = status || {};
		this.cloudNow = cloudNow;
		this.root = sys.page([]);
		this.draw();
		/* the connection and the code change by themselves; the form stays */
		if (cloudNow.s)
			data.poll(() => cloud().then((r) => { if (r.s) { this.cloudNow = r; this.drawCloud(); } }), 10);
		if (location.hash == '#password')
			requestAnimationFrame(() => this.root.querySelector('[data-sec="password"] input')?.focus());

		return this.root;
	},

	draw() {
		this.keyBox = E('div');
		this.cloudState = E('div');
		dom.content(this.root, [ sys.section('password', _('Administrator Password'), this.password()), this.staged(), this.keyBox, this.cloud(), this.certificate() ]);
		this.drawKeys();
	},

	cloud() {
		if (!this.cloudNow)
			return '';

		const { s, e } = this.cloudNow;
		const box = (nodes) => set.box(_('ZentraOS Cloud'), 'globe', nodes);
		const help = sys.help(_('See this router\'s pages from anywhere through a cloud server. With View only nothing can be changed from there.'));

		if (!s) {
			/* without the zentra-cloud package there is nothing to set */
			if (/not found/i.test(e?.message))
				return '';
			console.warn('zentra.cloud', e);

			return box(E('div', { 'class': 'u-sempty' }, [ /code 6|denied/i.test(e?.message) ?
				_('Not shown from the cloud. Open the router\'s own page to see or change it.') : sys.SILENT ]));
		}

		const main = uci.get('zentra-cloud', 'main') || {};
		const f = new set.Form();

		f.radios('mode', _('Cloud Access'), main.mode || s.modes[0], s.modes.map((m) => [ m, CLOUD_MODE[m] || m ]));
		if (s.modes.indexOf('manage') >= 0)
			f.text('', _('Manage lets your cloud account change three things: the name, password and on/off of the WiFi networks you have, speed limits for devices, and restarting the router. Everything else stays view only. The account needs two-step sign-in. Whoever controls the cloud server can make these changes too.'),
				{ show: (v) => v.mode == 'manage' });
		f.input('host', _('Server Address'), main.host || '', { show: (v) => v.mode != 'off', placeholder: 'cloud.example.net',
			help: _('The name of the cloud server, without https://.'),
			validate: (v) => v && v.split('.').every((p) => set.HOST.test(p)) ? null : _('Enter a server name, e.g. cloud.example.net.') });

		const back = () => sys.reload([ 'zentra-cloud' ]).then(() => cloud()).then((r) => { this.cloudNow = r; this.draw(); });

		this.drawCloud();

		return box([ help, this.cloudState, set.editor({
			flat: true,
			form: f,
			back,
			saved: back,
			save: (v) => {
				if (!uci.get('zentra-cloud', 'main'))
					uci.add('zentra-cloud', 'cloud', 'main');
				set.put('zentra-cloud', 'main', 'mode', v.mode);
				if (v.mode != 'off')
					set.put('zentra-cloud', 'main', 'host', v.host);
			}
		}) ]);
	},

	/* what is in force now, not what waits under Unsaved Changes */
	drawCloud() {
		const s = this.cloudNow.s;

		if (!s)
			return;

		const state = s.state != 'connected' ? CLOUD_STATE[s.state] || s.state :
			s.adopted ? _('Connected and added to an account') : s.shared ? _('Connected') : _('Connected, not yet added to an account');

		dom.content(this.cloudState, [
			sys.row(_('Connection'), set.status(s.state == 'connected', state)),
			s.claim ? sys.row(_('Claim Code'), [ E('code', {}, [ s.claim ]),
				sys.help(_('Sign in at %s, add a router and enter this code. A new code follows in %d minutes.').format(`https://${s.host}`, Math.ceil(s.expires / 60))) ]) : '',
			/* only a server with accounts can take a router with its own key */
			s.shared && s.accounts ? sys.row('', [ sys.link(_('Give this router a key of its own'), () => this.ownKey()),
				sys.help(_('It now signs in with a key shared with the server. With its own key it can be added to an account.')) ]) : '',
			s.backup ? sys.row('', [ sys.link(_('Use the shared key again'), () => this.sharedKey()),
				sys.help(_('The router kept the shared key it used before. Go back to it if the server does not accept the new one.')) ]) : ''
		]);
	},

	async ownKey() {
		if (!await sys.ask({ title: _('Give this router a key of its own?'), ok: _('Make a Key'), danger: true,
			body: _('The cloud pages are closed until the router is added to an account with the new code. The shared key is kept until then, so you can go back to it here.') }))
			return;

		this.changeKey(callOwnKey);
	},

	async sharedKey() {
		if (!await sys.ask({ title: _('Use the shared key again?'), ok: _('Use Shared Key'),
			body: _('The router signs in as it did before. The new key and its code are dropped.') }))
			return;

		this.changeKey(callSharedKey);
	},

	changeKey(call) {
		call().then((r) => {
			if (!r.ok)
				throw new Error(r.error);
		}).catch((e) => {
			console.warn('zentra.cloud key', e);
			sys.notify(e.message == 'server' ? _('The key was not changed: the server has not said that it has accounts.') : sys.SILENT);
		}).then(cloud).then((r) => { this.cloudNow = r; this.drawCloud(); });
	},

	password() {
		const f = new set.Form();
		const msg = sys.message();
		const nopw = !!document.getElementById('u-nopw');

		f.input('pw', _('New Password'), '', { password: true, trim: false, validate: (v) => set.vAdminPw(v) });
		f.input('pw2', _('Confirm Password'), '', { password: true, trim: false, validate: (v, a) => v == a.pw ? null : _('The passwords do not match.') });
		f.text('', sys.button(_('Set Password'), () => {
			if (!f.validate()) return;

			set.setPassword('root', f.values().pw).catch(() => false).then((ok) => {
				msg.say(ok ? _('Password set. Log in with it from now on.') : _('The password could not be set.'), !ok);
				if (ok)
					f.rows.forEach((r) => r.set?.(''));
			});
		}, 'cbi-button-positive'), { help: _('For this web page and for SSH, where the user name is root.') });
		f.refresh();

		return [ nopw ? sys.warn(_('No administrator password is set. Anyone on your network can sign in and change this router.')) : '', f.node, msg.node ];
	},

	/* SSH and web access: one staged form */
	staged() {
		const f = new set.Form();
		const ssh = uci.sections('dropbear', 'dropbear')[0];
		const web = uci.get('uhttpd', 'main');
		const nets = set.lans().map((s) => s['.name']);
		const only = L.toArray(ssh?.Interface).flatMap((s) => s.split(/\s+/)).filter(Boolean);
		const on = (v) => v !== '0' && v !== 'off';
		const timeout = uci.get('luci', 'sauth', 'sessiontime') || '3600';
		const secure = L.toArray(web?.listen_https).length > 0;
		const shown = (v) => v.ssh;

		if (ssh) {
			f.head(_('SSH'));
			f.check('ssh', _('SSH'), on(ssh.enable), _('Allow command line access'));
			f.input('port', _('SSH Port'), ssh.Port || '22', { show: shown, validate: onePort });
			f.check('pwlogin', _('Password Login'), on(ssh.PasswordAuth) && on(ssh.RootPasswordAuth), _('Allow the administrator password'), { show: shown,
				help: _('Off: only the SSH keys below can sign in.') });
			f.radios('where', _('Reachable From'), only.length ? 'some' : 'all', [ [ 'all', _('Every network the firewall allows') ], [ 'some', _('Only these networks') ] ], { show: shown });
			f.multi('nets', _('Networks'), only, [ ...new Set(nets.concat(only)) ].map((n) => [ n, data.netLabel(n) ]), { show: (v) => v.ssh && v.where == 'some',
				validate: (v) => v.length ? null : _('Choose at least one network.') });
		}
		if (web) {
			f.head(_('Web Access'));
			if (secure)
				f.check('redirect', _('Always Use HTTPS'), web.redirect_https == '1', _('Send HTTP visitors to HTTPS'));
			f.input('http', _('HTTP Port'), portOf(web.listen_http, '80'), { validate: (v, a) => onePort(v) || (v == a.https || (a.ssh && v == a.port) ? _('This port is already in use.') : null) });
			if (secure)
				f.input('https', _('HTTPS Port'), portOf(web.listen_https, '443'), { validate: (v, a) => onePort(v) || (a.ssh && v == a.port ? _('This port is already in use.') : null) });
		}
		f.select('session', _('Sign Out After'), timeout, [ ...new Set(HOURS.map(String).concat(timeout)) ].sort((a, b) => a - b).map((s) =>
			[ s, s < 3600 ? _('%d minutes').format(s / 60) : s == 3600 ? _('1 hour') : _('%d hours').format(s / 3600) ]), { help: _('Without activity. Counts from the next sign-in.') });

		const back = () => sys.reload(CONFIGS).then(() => this.draw());

		return set.editor({
			flat: true,
			form: f,
			back,
			saved: back,
			save: async (v) => {
				if (ssh && v.ssh && !v.pwlogin && !this.keys?.length)
					throw new Error(_('Add an SSH key first. Without a key and without the password nobody could sign in over SSH.'));
				if (ssh && on(ssh.enable) && !v.ssh && !await sys.ask({ title: _('Turn SSH off?'), ok: _('Turn Off'),
					body: _('This web page is then the only way to manage the router.') }))
					throw new Error(_('Nothing was changed.'));

				if (ssh) {
					const sid = ssh['.name'];

					if (v.ssh != on(ssh.enable))
						set.put('dropbear', sid, 'enable', v.ssh ? '1' : '0');
					if (v.ssh) {
						set.put('dropbear', sid, 'Port', v.port);
						if (v.pwlogin != (on(ssh.PasswordAuth) && on(ssh.RootPasswordAuth))) {
							set.put('dropbear', sid, 'PasswordAuth', v.pwlogin ? 'on' : 'off');
							set.put('dropbear', sid, 'RootPasswordAuth', v.pwlogin ? 'on' : 'off');
						}
						set.put('dropbear', sid, 'Interface', v.where == 'some' ? v.nets.join(' ') : null);
					}
				}
				if (web) {
					if (v.http != portOf(web.listen_http, '80'))
						set.put('uhttpd', 'main', 'listen_http', withPort(web.listen_http, v.http));
					if (secure) {
						set.put('uhttpd', 'main', 'redirect_https', v.redirect ? '1' : '0');
						if (v.https != portOf(web.listen_https, '443'))
							set.put('uhttpd', 'main', 'listen_https', withPort(web.listen_https, v.https));
					}
				}
				if (v.session != timeout) {
					if (!uci.get('luci', 'sauth'))
						uci.add('luci', 'internal', 'sauth');
					set.put('luci', 'sauth', 'sessiontime', v.session);
				}
			}
		});
	},

	/* the keys apply at once: they are a file, not a setting */
	drawKeys() {
		const change = (p) => sys.answer(p).then(() => sys.answer(sys.sshKeys())).then((r) => { this.keys = r.keys; this.drawKeys(); });

		if (!this.keys) {
			dom.content(this.keyBox, set.box(_('SSH Keys'), 'key-round', E('div', { 'class': 'u-sempty' }, [ sys.SILENT ])));
			return;
		}

		const f = new set.Form();
		const msg = sys.message();
		const area = E('textarea', { 'class': 'cbi-input-textarea', 'rows': 3, 'aria-label': _('Public Key'), 'placeholder': 'ssh-ed25519 AAAA… name', 'spellcheck': 'false' });

		f.add({ key: 'key', ctl: area, get: () => area.value.trim(), help: _('Paste one public key, usually the content of a file ending in .pub.'),
			validate: (v) => v ? null : _('Paste a public key.') }, _('Public Key'));
		f.text('', sys.button(_('Add Key'), () => f.validate() && change(sys.sshKeyAdd(f.values().key)).catch((e) => msg.say(e.message, true))));
		f.refresh();

		const remove = async (k) => {
			const ssh = uci.sections('dropbear', 'dropbear')[0];
			const keysOnly = ssh && ssh.enable != '0' && [ ssh.PasswordAuth, ssh.RootPasswordAuth ].some((x) => x == 'off' || x == '0');

			if (keysOnly && this.keys.length == 1) {
				sys.notify(_('This is the last key, and password login is off. Turn password login on first, or nobody could sign in over SSH.'));
				return;
			}
			/* password login may be switched on here but still be off on the router */
			if (this.keys.length == 1 && await set.pending([ 'dropbear' ])) {
				sys.notify(_('This is the last key, and SSH settings are waiting. Apply or discard them under Unsaved Changes first.'));
				return;
			}
			if (await sys.ask({ title: _('Remove this key?'), body: _('%s can no longer sign in over SSH.').format(k.name || k.type), ok: _('Remove'), danger: true }))
				change(sys.sshKeyRemove(k.data)).catch(sys.notify);
		};

		dom.content(this.keyBox, set.box(_('SSH Keys'), 'key-round', [
			set.table([
				[ _('Name'), (k) => k.name || _('No name') ],
				[ _('Type'), (k) => `${k.type.replace(/^ssh-|^ecdsa-sha2-/, '')}${k.bits ? ` ${k.bits}` : ''}` ],
				[ _('Ends With'), (k) => E('code', {}, [ k.data.replace(/=+$/, '').slice(-12) ]) ],
				[ '', (k) => sys.link(_('Remove'), () => remove(k)) ]
			], this.keys, null, _('No keys yet. With a key you can sign in over SSH without the password.')),
			f.node, msg.node
		]));
	},

	certificate() {
		const c = this.status.cert;
		const msg = sys.message();

		if (!c)
			return '';

		return set.box(_('HTTPS Certificate'), 'shield', [
			sys.row(_('Certificate'), c.own ? (c.made ? _('Made by this router on %s').format(data.fmtDateTime(c.made, { format: { dateStyle: 'medium' } })) : _('Not made yet')) : _('Your own')),
			sys.help(_('Browsers warn once about a certificate made by a router. The connection is encrypted all the same.')),
			c.own ? sys.row('', sys.button(_('Make a New Certificate'), async () => {
				if (!await sys.ask({ title: _('Make a new certificate?'), ok: _('Make New'),
					body: _('The web page restarts for a few seconds. Your browser will warn about the new certificate once.') }))
					return;

				msg.say(_('Making a new certificate…'));
				sys.job(sys.newCert()).then(() => msg.say(_('Done. Reload this page and accept the new certificate.')), (e) => msg.say(e.message, true));
			})) : '',
			msg.node
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
