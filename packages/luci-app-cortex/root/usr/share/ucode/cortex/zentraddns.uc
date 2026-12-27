// cortex.zentraddns: running the Dynamic DNS entries of
// Settings > Internet > Dynamic DNS. The page only saves an entry in the
// signed-in session (rpcd's zentra-wan.uc); once that is confirmed under
// Unsaved Changes, /usr/libexec/zentra-ddns calls apply() here (ucitrack
// zentra-ddns.json). The service's own reload starts new entries and stops
// removed ones, but leaves a changed one running with its old settings.
//
// Licensed to the public under the Apache License 2.0.
'use strict';

import { readfile, access, unlink, mkdir, open } from 'fs';
import { cursor } from 'uci';
import * as z from 'cortex.zentrawan';

export const INIT = '/etc/init.d/ddns';
export const RUN = '/var/run/ddns';
/* this page's own state, for root only: <id> holds when "Clear Error" was
 * used (Unix time), IN_USE the entries as they run now. An entry's id has
 * no dot, so the two never meet. */
export const DIR = '/var/run/zentra-ddns';
const IN_USE = `${DIR}/in-use.json`;

const run = (...cmd) => system(cmd) == 0;

/* an entry's options as one text, to tell whether it changed */
export function text_of(s) {
	return sprintf('%J', map(filter(sort(keys(s ?? {})), (k) => substr(k, 0, 1) != '.'), (k) => [ k, s[k] ]));
}

/* { id: text_of(entry) } of cursor c */
export function entries(c) {
	const out = {};

	c.load('ddns');
	c.foreach('ddns', 'service', (s) => {
		if (z.valid_id(s['.name'])) out[s['.name']] = text_of(s);
	});

	return out;
}

/* stop entry id and drop what the updater knows about it */
function stop(id) {
	run(INIT, 'stop', id);
	for (let x in [ 'update', 'nextcheck', 'ip', 'dat', 'err' ])
		unlink(`${RUN}/${id}.${x}`);
}

/* (re)start entry id, which then sends an update at once; one that is off
 * only stops */
export function restart(id, on) {
	stop(id);
	if (on) {
		run(INIT, 'enable');
		return run(INIT, 'start', id);
	}

	return true;
}

function keep(now) {
	mkdir(DIR, 0700);

	/* it holds sign-ins */
	const f = open(IN_USE, 'w', 0600);

	f?.write(sprintf('%J', now));
	f?.close();
}

/* before the first change since the start: the entries as they run now */
export function remember() {
	if (!access(IN_USE)) keep(entries(cursor()));
}

/* after the settings changed: stop what is gone, restart what is different */
export function apply() {
	if (!access(INIT)) return;

	const c = cursor();
	const now = entries(c);
	let was = null;

	try { was = json(readfile(IN_USE)); } catch (e) {}

	for (let id in was)
		if (now[id] == null) {
			stop(id);
			unlink(`${DIR}/${id}`);
		}

	for (let id, text in now)
		if (was?.[id] != text)
			restart(id, c.get('ddns', id, 'enabled') == '1');

	keep(now);
}
