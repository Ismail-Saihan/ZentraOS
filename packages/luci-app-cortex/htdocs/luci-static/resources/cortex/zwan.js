'use strict';
'require baseclass';
'require dom';
'require rpc';
'require ui';
'require cortex.data as data';

/*
 * The browser side of rpcd's zentra.wan (Dynamic DNS, UPnP, actions on a
 * connection), and small parts the Internet, WiFi and VPN pages share,
 * among them what still waits under Unsaved Changes.
 * Licensed to the public under the Apache License 2.0.
 */

const call = (method, params) => rpc.declare({ object: 'zentra.wan', method, params });
const raw = {
	ddnsStatus: call('ddns_status'),
	ddnsSave: call('ddns_save', [ 'id', 'provider', 'host', 'zone', 'user', 'pass', 'url', 'iface', 'family', 'source', 'enabled' ]),
	ddnsRemove: call('ddns_remove', [ 'id' ]),
	ddnsUpdate: call('ddns_update', [ 'id' ]),
	ddnsClear: call('ddns_clear', [ 'id' ]),
	upnpStatus: call('upnp_status'),
	upnpRemove: call('upnp_remove', [ 'proto', 'port' ]),
	connection: call('connection', [ 'iface', 'action' ])
};

/* a status call: null when the router did not answer */
const ask = (fn) => (...a) => fn(...a).catch((e) => { console.warn(e); return null; });
/* an action: rejects with a plain sentence, e.field names a form field */
const act = (fn) => (...a) => fn(...a).catch((e) => { console.warn(e); return null; }).then((r) => {
	if (r?.ok) return r;

	throw Object.assign(new Error(r?.error ? _(r.error) : _('The router did not answer. Reload this page to try again.')), { field: r?.field });
});

return baseclass.extend({
	ddnsStatus: ask(raw.ddnsStatus),
	upnpStatus: ask(raw.upnpStatus),
	ddnsSave: act((v) => raw.ddnsSave(v.id || '', v.provider, v.host, v.zone || '', v.user || '', v.pass || '', v.url || '', v.iface, v.family, v.source, !!v.enabled)),
	ddnsRemove: act(raw.ddnsRemove),
	ddnsUpdate: act(raw.ddnsUpdate),
	ddnsClear: act(raw.ddnsClear),
	upnpRemove: act(raw.upnpRemove),
	connection: act(raw.connection),

	/* For load(): what waits under Unsaved Changes, before the page is drawn.
	   set.staged() renews it after a save. */
	loadWaiting: () => Promise.resolve().then(() => ui.changes.init()).catch((e) => console.warn(e)),

	/* does anything of section sid wait there (options: only these) */
	waits(conf, sid, options) {
		return (ui.changes?.changes?.[conf] || []).some((c) => c[1] == sid && (!options || options.indexOf(c[2]) >= 0));
	},

	/* is section sid new there, so the router does not know it at all?
	   A new section is [ 'add' or 'set', section, type ]. */
	isNew(conf, sid) {
		return (ui.changes?.changes?.[conf] || []).some((c) => c.length == 3 && (c[0] == 'add' || c[0] == 'set') && c[1] == sid);
	},

	/* the word for a setting that waits there */
	WAITS: _('Not applied yet'),

	fail: (e) => ui.addNotification(null, E('p', {}, [ e?.message || String(e) ]), 'danger'),
	done: (text) => ui.addNotification(null, E('p', {}, [ text ]), 'info'),

	warn: (text) => E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [ text ]) ]),

	/* ask before an action: title, text, the button's word, run() -> promise */
	confirm(title, text, word, run) {
		const go = E('button', { 'type': 'button', 'class': 'btn cbi-button-negative important', 'click': () => {
			ui.hideModal();
			return run();
		} }, [ word ]);

		ui.showModal([ title ], [
			E('p', {}, [ text ]),
			E('div', { 'class': 'right' }, [ E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ', go ])
		]);
	},

	/* a button that is off while its promise runs; a failure is shown */
	button(label, run, cls) {
		const b = E('button', { 'type': 'button', 'class': cls || 'btn', 'click': (ev) => {
			ev.stopPropagation();
			b.disabled = true;

			return Promise.resolve(run()).catch((e) => this.fail(e)).finally(() => { b.disabled = false; });
		} }, [ label ]);

		return b;
	},

	/*
	 * A settings box with a Save button of its own (Internet Latency, Speed
	 * Test): btn shows only while a field differs from what is saved.
	 */
	saveOnDiff(node, btn) {
		if (!btn) return node;

		const now = () => JSON.stringify(Array.from(node.querySelectorAll('input,select,textarea'), (i) => i.type == 'checkbox' || i.type == 'radio' ? i.checked : i.value));
		let was = now(), saving = false;
		const sync = () => { btn.style.display = !saving && now() == was ? 'none' : ''; };

		node.addEventListener('input', sync);
		node.addEventListener('change', sync);
		/* the box's own handler ran first: off = it is saving */
		btn.addEventListener('click', () => { saving = btn.disabled; });
		/* rows added or removed, and the end of a save (the button is on again) */
		new MutationObserver(() => {
			if (saving && !btn.disabled) {
				saving = false;
				/* the message of the save, not a failed test in the history */
				if (!node.querySelector('.u-ebar-msg.u-bad, .u-lat-emsg.u-bad')) was = now();
			}
			sync();
		}).observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: [ 'disabled' ] });
		sync();

		return node;
	}
});
