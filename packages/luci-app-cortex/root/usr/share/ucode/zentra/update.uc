// Online updates of ZentraOS: the one home of where they come from and what a
// version file must hold. The router trusts it only after usign accepted its
// signature (usr/libexec/zentra-update).
// Licensed to the public under the Apache License 2.0.
'use strict';

import * as fs from 'fs';

export const REPO = 'https://github.com/Ismail-Saihan/ZentraOS';
export const BOARD = 'imou,hx21';
export const RELEASE = '/usr/share/cortex/release';
export const DIR = '/var/run/zentra-update';
export const SECTIONS = [ 'New', 'Fixed', 'Security' ];
/* an update that died holds the router no longer than this, in seconds */
export const BUSY_MAX = 1200;

/* "ZentraOS 2.4" -> "2.4" */
export function version_of(text) {
	return match(`${text ?? ''}`, /(^| )([0-9]{1,3}(\.[0-9]{1,3}){1,2})($|[ \n])/)?.[2];
};

export function newer(a, b) {
	const x = map(split(a ?? '', '.'), (n) => +n), y = map(split(b ?? '', '.'), (n) => +n);

	for (let i = 0; i < 3; i++)
		if ((x[i] ?? 0) != (y[i] ?? 0))
			return (x[i] ?? 0) > (y[i] ?? 0);

	return false;
};

export function image_name(version) {
	return `ZentraOS-${version}-HX21-sysupgrade.itb`;
};

/* the version file -> { version, date, size, sha256, file, url, notes } | { error } */
export function manifest(text) {
	let m;

	try { m = json(text); }
	catch (e) { return { error: 'manifest' }; }

	if (type(m) != 'object' || type(m.version) != 'string' || version_of(m.version) != m.version ||
	    type(m.sha256) != 'string' || !match(m.sha256, /^[0-9a-f]{64}$/) ||
	    type(m.size) != 'int' || m.size < 1000000 || m.size > 100000000 ||
	    m.file != image_name(m.version))
		return { error: 'manifest' };
	if (m.board != BOARD)
		return { error: 'board' };

	const notes = {};

	for (let k in SECTIONS) {
		const l = filter(type(m.notes?.[k]) == 'array' ? m.notes[k] : [], (s) => type(s) == 'string');

		if (length(l))
			notes[k] = map(slice(l, 0, 40), (s) => substr(s, 0, 300));
	}

	return { version: m.version, date: substr(`${m.date ?? ''}`, 0, 10), size: m.size, sha256: m.sha256, file: m.file,
		url: `${REPO}/releases/download/v${m.version}/${m.file}`, notes };
};

/* is an update being installed? settings must not change then */
export function busy(dir) {
	const t = +(fs.readfile(`${dir ?? DIR}/busy`) ?? 0);

	return t > 0 && time() - t < BUSY_MAX;
};
