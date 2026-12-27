// rpcd ucode plugin: the state of the content filter (adblock-fast), for
// Settings > CyberSecure. The filter's own web app, which had this call and
// many more, is not in the image; the object keeps its name.
//   getInitStatus { name } -> { "adblock-fast": { enabled, running, status, entries, ... } }
//   setInitAction { name, action } -> { result }   action: dl (fetch the lists
//     again) or pause (off for a while); both run on their own, as rpcd must not wait
'use strict';

import { access } from 'fs';
import adb from '/lib/adblock-fast/adblock-fast.uc';

const INIT = '/etc/init.d/adblock-fast';
const ACTIONS = { dl: true, pause: true };

return {
	'luci.adblock-fast': {
		getInitStatus: {
			args: { name: 'adblock-fast' },
			call: () => adb.get_init_status('adblock-fast')
		},
		setInitAction: {
			args: { name: 'adblock-fast', action: 'dl' },
			call: (req) => ({
				/* the action is one of ACTIONS, never free text */
				result: req.args.name == 'adblock-fast' && !!ACTIONS[req.args.action] && access(INIT, 'x') == true &&
					system(`${INIT} ${req.args.action} >/dev/null 2>&1 </dev/null &`) == 0
			})
		}
	}
};
