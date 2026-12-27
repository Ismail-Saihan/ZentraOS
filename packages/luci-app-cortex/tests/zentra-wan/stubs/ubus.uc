// Host test stub of ucode's ubus module: calls are logged in global.CALLS,
// answers come from global.UBUS['object method'].
const map_names = (conf) => { const out = {}; for (let n, s in conf) out[n] = { '.index': 0, ...s, '.name': n }; return out; };

/* rpcd's uci object on what the session has saved: global.SESSION, a copy of
 * global.UCI from the first write on. Calls without a session see global.UCI. */
function uci(method, a) {
	if (method == 'get') return { values: map_names((a.ubus_rpc_session ? global.SESSION : null)?.[a.config] ?? global.UCI[a.config] ?? {}) };
	if (!a.ubus_rpc_session) return null;
	global.SESSION ??= json(sprintf('%J', global.UCI));
	global.SAVES++;
	push(global.UCI_SET ??= [], [ method, a.section ?? a.name, a.values ?? a.option ?? a.type ]);

	const db = global.SESSION[a.config] ??= {};

	if (method == 'add') db[a.name] = { '.type': a.type, '.index': 100 + length(db) };
	else if (method == 'set') for (let k, v in a.values) db[a.section][k] = v;
	else if (method == 'delete' && a.option) delete db[a.section][a.option];
	else if (method == 'delete') delete db[a.section];

	return {};
}

export function connect() {
	return {
		call: (o, m, a) => { push(global.CALLS, [ o, m, a ]); return global.UBUS[`${o} ${m}`]; },
		defer: (o, m, a, cb) => { const r = uci(m, a); return cb(r ? 0 : 6, r); },
		error: () => null
	};
}
