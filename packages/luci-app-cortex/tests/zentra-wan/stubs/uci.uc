// Host test stub of ucode's uci module: global.UCI = { config: { section:
// { '.type', options } } }; commit counts in global.COMMITS.
export function cursor() {
	const db = global.UCI;

	return {
		load: (c) => db[c] != null,
		get: (c, s, o) => o == null ? db[c]?.[s]?.['.type'] : db[c]?.[s]?.[o],
		foreach: (c, t, fn) => { for (let n, s in db[c]) if (s['.type'] == t) fn({ ...s, '.name': n }); },
		set: (c, s, o, v) => { if (v == null) db[c][s] = { '.type': o }; else db[c][s][o] = v; return true; },
		delete: (c, s, o) => { if (o == null) delete db[c][s]; else delete db[c][s][o]; return true; },
		save: (c) => { global.SAVES++; return true; },
		commit: (c) => { global.COMMITS++; return true; }
	};
}
