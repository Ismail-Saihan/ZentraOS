// zentra.lights: when each front light is on. Pure rules, used by
// /usr/sbin/cortex-led and tested by tests/zentra-system.
// Licensed to the public under the Apache License 2.0.
'use strict';

/* seconds between two Internet checks: while it works, and after a failure */
export const CHECK_OK = 30, CHECK_FAILED = 10;
/* failed checks in a row before the WAN light turns red */
export const DOWN_AFTER = 2;

/* "HH:MM" -> minutes since midnight, or null */
export function minutes(t) {
	const m = match(t ?? '', /^([01]?[0-9]|2[0-3]):([0-5][0-9])$/);

	return m ? +m[1] * 60 + +m[2] : null;
};

/* does the schedule off_at..on_at (it may pass midnight) cover minute now? */
export function is_night(off_at, on_at, now) {
	const off = minutes(off_at), on = minutes(on_at);

	if (off == null || on == null || off == on)
		return false;

	return off < on ? (now >= off && now < on) : (now >= off || now < on);
};

/*
 * Are the lights on at all? on: the setting; night: the schedule wants them
 * off now; button: { lit, night } from the Mesh button, which holds until
 * the schedule changes again.
 */
export function is_lit(on, night, button) {
	if (button && button.night == night)
		return button.lit;

	return on && !night;
};

/* s: { lit, lan, wlan, wan, down, backup } -> { LED name: true | false | 'pulse' }.
 * LAN, WiFi: steady, on = link up. Internet: green = the main connection works;
 * red pulsing = Zentra Lifeline carries the internet; red steady = the main
 * internet is down (no cable, or no answer) and nothing stands in for it */
export function state(s) {
	const green = !!(s.lit && s.wan && !s.down && !s.backup);

	return {
		'green:power': !!s.lit,
		'green:lan': !!(s.lit && s.lan),
		'green:wlan': !!(s.lit && s.wlan),
		'green:wan': green,
		'red:wan': !s.lit ? false : s.backup ? 'pulse' : !green
	};
};
