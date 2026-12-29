// rpcd ucode plugin: object "zentra.lifeline" (the watcher is /usr/sbin/zentra-lifeline).
//   status            -> the watcher's state: { phase, id, ssid, error, internet, manual, held, networks }
//   connect { id }    -> { ok }   use a saved network now, past its data limit too
//   disconnect        -> { ok }   leave it, until the main internet has been back
// The saved networks are uci zentra-lifeline, changed like every other setting.
'use strict';

import * as fs from 'fs';
import * as ll from 'zentra.lifeline';

const command = (c) => {
	fs.mkdir(ll.RUN_DIR, 0700);

	return { ok: fs.writefile(`${ll.RUN_DIR}/cmd`, sprintf('%J', c)) != null };
};

const methods = {
	status: {
		call: () => {
			try {
				return json(fs.readfile(`${ll.RUN_DIR}/status.json`) ?? 'null') ?? { phase: 'off', networks: [] };
			}
			catch (e) {
				return { phase: 'off', networks: [] };
			}
		}
	},

	connect: { args: { id: '' }, call: (req) => command({ op: 'connect', id: req.args.id }) },
	disconnect: { call: () => command({ op: 'disconnect' }) }
};

return { 'zentra.lifeline': methods };
