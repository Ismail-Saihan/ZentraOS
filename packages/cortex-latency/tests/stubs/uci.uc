// Host-test stub of the ucode uci module: the config in use, global.LIVE
// ({ section: { '.type', '.index', options } }). There is nothing to write with.
'use strict';

export function cursor() {
	return {
		get_all: (conf, sec) => sec == null ? global.LIVE : global.LIVE[sec],
		get: (conf, sec, opt) => opt == null ? global.LIVE[sec]?.['.type'] : global.LIVE[sec]?.[opt],
		foreach: function(conf, kind, cb) {
			for (let name in sort(keys(global.LIVE), (a, b) => global.LIVE[a]['.index'] - global.LIVE[b]['.index']))
				if (global.LIVE[name]['.type'] == kind)
					cb({ ...global.LIVE[name], '.name': name });
		}
	};
}
