// rpcd ucode plugin: object "zentra.cloud", the card under Settings > System.
//   status  -> { modes, host, state: off | setup | connecting | connected | refused | busy,
//                shared, adopted, claim, expires, accounts, backup }
//   own_key    -> { ok } | { error: server | failed }  give up the shared key
//                for one of its own; only on a server with accounts
//   shared_key -> { ok } | { error: failed }  go back to the shared key
'use strict';

import { cursor } from 'uci';
import * as identity from 'zentra.identity';

/* the link starts again with the key now in place */
const restart = () => system([ '/etc/init.d/zentra-cloud', 'restart' ]) == 0 ? { ok: true } : { error: 'failed' };

const methods = {
	status: {
		call: () => {
			const c = cursor();

			return identity.status(identity.system(),
				{ mode: c.get('zentra-cloud', 'main', 'mode'), host: c.get('zentra-cloud', 'main', 'host') });
		}
	},

	own_key: {
		call: () => {
			const error = identity.ownKey(identity.system());

			return error ? { error } : restart();
		}
	},

	shared_key: {
		call: () => identity.sharedKey(identity.system()) ? restart() : { error: 'failed' }
	}
};

return { 'zentra.cloud': methods };
