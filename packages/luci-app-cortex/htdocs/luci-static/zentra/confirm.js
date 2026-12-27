/* Safe apply: confirm the change named by the token in the address (see confirm.html). */
'use strict';

(async () => {
	const arg = new URLSearchParams(location.hash.slice(1));
	const token = arg.get('t') || '';
	const base = /^\/[A-Za-z0-9_-][A-Za-z0-9_/-]*$/.test(arg.get('b') || '') ? arg.get('b') : '/';
	const by = (id) => document.getElementById(id);
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	const end = (title, text) => {
		by('title').textContent = title;
		by('text').textContent = text;
		by('go').href = base;
		by('go').hidden = false;
	};

	/* the token is good once: keep it out of the history */
	history.replaceState(null, '', location.pathname);

	if (!/^[0-9a-f]{32}$/.test(token))
		return end('Nothing to confirm', 'Sign in to manage your network.');

	let old = 0;

	for (let i = 0; i < 60; i++) {
		const r = await fetch('/cgi-bin/zentra-confirm', { method: 'POST', cache: 'no-store', credentials: 'omit', body: token }).then((x) => x.json()).catch(() => null);

		if (r?.ok) {
			end('The new settings are kept', `The router now answers at ${location.host}.`);
			await sleep(2500);
			location.replace(base);
			return;
		}
		/* only a new connection counts: make the server close this one, or wait until it does (cortex/apply.js drop()) */
		if (r?.again) {
			await (old++ < 2 ? fetch(location.pathname, { method: 'POST', cache: 'no-store', credentials: 'omit', body: 'close' }).catch(() => null).then(() => sleep(500)) : sleep(22000));
			continue;
		}
		if (r && !(r.wait > 0))
			return end('This change is no longer waiting', 'It was confirmed already, or the router went back to the settings from before. Sign in to see its current settings.');

		await sleep(r ? r.wait * 1000 : 1500);
	}

	end('The router did not answer', 'It goes back to the settings from before by itself. Reconnect the cable or WiFi of this device, then open its old address.');
})();
