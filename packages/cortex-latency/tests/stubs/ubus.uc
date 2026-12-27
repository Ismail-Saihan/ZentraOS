// Host-test stub of the ucode ubus module: rpcd's uci object on the staged
// config of one session, global.STAGED (null: as in use). Calls are logged
// in global.CALLS.
'use strict';

const methods = {
	get: (s, a) => ({ values: s }),
	add: function(s, a) { s[a.name] = { '.type': a.type, '.index': 100 + length(s), ...(a.values ?? {}) }; },
	set: function(s, a) {
		if (!s[a.section]) return 4;
		for (let k, v in a.values) s[a.section][k] = v;
	},
	delete: function(s, a) { delete s[a.section]; },
	order: function(s, a) { for (let i, n in a.sections) s[n]['.index'] = i; }
};

export function connect() {
	return {
		defer: function(obj, method, args, cb) {
			push(global.CALLS, { obj, method, args });

			if (args.ubus_rpc_session != 'sess')
				return cb(6);

			global.STAGED ??= json(sprintf('%J', global.LIVE));

			const r = methods[method](global.STAGED, args);

			return type(r) == 'int' ? cb(r) : cb(0, r);
		}
	};
}
