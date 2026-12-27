{%
// ZentraOS: takes the place of luci-base's file of this name (make-image.sh).
//
// luci.dispatcher connects to ubus when it is loaded. The stock file loads it
// in uhttpd's main process, so the processes that answer the pages all share
// that one connection: two pages at the same moment take each other's answers
// and wait until script_timeout. Loaded per page each has a connection of its
// own; about 30 ms more a page on this router.

const PAGE = `
import dispatch from 'luci.dispatcher';
import request from 'luci.http';
import { guard } from 'luci.logingate';
import { getspnam } from 'luci.core';
import { cursor } from 'uci';

return function(env) {
	const req = request(env, uhttpd.recv, uhttpd.send);

	const done = guard(req, {
		open: () => getspnam('root')?.pwdp === '',
		domain: () => cursor().get('dhcp', '@dnsmasq[0]', 'domain')
	});

	dispatch(req);
	done();
	req.close();
};
`;

global.handle_request = function(env) {
	loadstring(PAGE, { raw_mode: true })()(env);
};
