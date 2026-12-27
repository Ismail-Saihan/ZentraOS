'use strict';
'require baseclass';
'require rpc';

/*
 * What forwards traffic (flow offloading), from the read-only rpcd object
 * cortex.hw (root/usr/share/rpcd/ucode/cortex-hw.uc). Licensed to the public
 * under the Apache License 2.0.
 */

const callOffload = rpc.declare({ object: 'cortex.hw', method: 'offload', expect: { '': {} } });

return baseclass.extend({
	/* null without an answer */
	offload: () => Promise.resolve(callOffload()).then((r) => r && Object.keys(r).length ? r : null).catch(() => null)
});
