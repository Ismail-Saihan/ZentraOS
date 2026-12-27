'use strict';
'require baseclass';
'require uci';
'require cortex.data as data';

/*
 * The radios and the widths each can use, for the WiFi settings, the
 * dashboard and setup. Licensed to the public under the Apache License 2.0.
 */

/* "VHT80" -> "80" */
const widthOf = (htmode) => (/(\d+)$/.exec(htmode || '') || [])[1];

/* the newest htmode family iwinfo lists for a radio: HE (WiFi 6), VHT (WiFi 5), else HT */
function famOf(modes) {
	return [ 'HE', 'VHT', 'HT' ].filter((p) => modes.some((m) => new RegExp(`^${p}\\d+$`).test(m)))[0] || 'HT';
}

/*
 * The widths a radio can be set to, as htmode suffixes in order: iwinfo's
 * htmodes of the radio's family, 160 only when w160 (the phy check passed),
 * and the configured width (htmode) always, so saving never changes it
 * silently. -> [ '20', '40', '80' ]
 */
function widths(modes, htmode, w160) {
	const fam = famOf(modes);
	const cur = widthOf(htmode);
	const out = modes.filter((m) => new RegExp(`^${fam}\\d+$`).test(m)).map((m) => m.slice(fam.length))
		.filter((w) => +w <= 80 || (w == '160' && w160) || w == cur);

	if (cur && out.indexOf(cur) < 0) out.push(cur);

	return out.sort((a, b) => a - b);
}

return baseclass.extend({
	BAND: data.BAND,
	widthOf: widthOf,
	famOf: famOf,
	widths: widths,

	/* every wifi-device with its band (wireless must be loaded) */
	devices(rinfo) {
		return uci.sections('wireless', 'wifi-device').map((d) => Object.assign({}, d, { band: data.bandOf(d, rinfo) }));
	}
});
