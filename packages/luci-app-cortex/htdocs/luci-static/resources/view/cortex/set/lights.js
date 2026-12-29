'use strict';
'require view';
'require dom';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.system as sys';

/*
 * Settings > System > Lights: /etc/config/cortex-led, run by
 * /etc/init.d/cortex-led. The lights are steady: on = link up.
 * Licensed to the public under the Apache License 2.0.
 */

return view.extend({
	load: () => Promise.all([ sys.useStyles(), set.loadOpt([ 'cortex-led' ]) ]),

	render() {
		this.root = sys.page([]);
		this.draw();

		return this.root;
	},

	draw() {
		const led = uci.get('cortex-led', 'main');
		const bit = (x) => x ? '1' : '0';
		const lit = (v) => v.on;
		const f = new set.Form();
		const back = () => sys.reload([ 'cortex-led' ]).then(() => this.draw());

		if (!led) {
			dom.content(this.root, set.info(_('The settings of the lights could not be read. Reload this page to try again.')));
			return;
		}

		f.check('on', _('Lights'), led.on != '0', _('Front lights on'));
		f.check('internet', _('Internet Warning'), led.internet != '0', _('The WAN light turns red when the Internet is down. It pulses red while Lifeline is in use, either way'), { show: lit });
		f.check('night', _('Night Mode'), led.night == '1', _('Switch the lights off on a daily schedule'), { show: lit });
		f.input('off_at', _('Lights Off At'), led.off_at, { type: 'time', show: (v) => v.on && v.night, validate: (v) => data.vHHMM(v) });
		f.input('on_at', _('Lights On At'), led.on_at, { type: 'time', show: (v) => v.on && v.night,
			validate: (v, a) => data.vHHMM(v) || (v == a.off_at ? _('Choose two different times.') : null) });
		f.check('button', _('Mesh Button'), led.button != '0', _('The Mesh button switches the lights on and off'));

		dom.content(this.root, [
			set.editor({
				flat: true,
				form: f,
				back,
				saved: back,
				save: (v) => {
					set.put('cortex-led', 'main', 'on', bit(v.on));
					set.put('cortex-led', 'main', 'internet', bit(v.internet));
					set.put('cortex-led', 'main', 'night', bit(v.night));
					if (v.on && v.night) {
						set.put('cortex-led', 'main', 'off_at', v.off_at);
						set.put('cortex-led', 'main', 'on_at', v.on_at);
					}
					set.put('cortex-led', 'main', 'button', bit(v.button));
				}
			}),
			set.box(_('What the Lights Mean'), 'info', set.table([ [ _('Light'), (r) => r[0] ], [ _('On'), (r) => r[1] ] ], [
				[ _('Power'), _('The router is running.') ],
				[ _('LAN'), _('A device is connected to a LAN port.') ],
				[ _('WiFi'), _('WiFi is on.') ],
				[ _('WAN green'), _('The Internet cable is connected.') ],
				[ _('WAN red'), _('The Internet is down: no cable, or no answer.') ],
			[ _('WAN red, pulsing'), _('Zentra Lifeline is carrying the Internet.') ]
			]))
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
