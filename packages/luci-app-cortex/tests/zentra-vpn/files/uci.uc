// a read-only uci for files/test.uc: $MOCK/network.json, { section: { option: value } }
import { readfile } from 'fs';

export function cursor() {
	const all = () => json(readfile(`${getenv('MOCK')}/network.json`));

	return {
		load: () => true,
		get_all: (c, s) => all()[s],
		get: (c, s, k) => all()[s]?.[k ?? '.type'],
		foreach: (c, t, fn) => { for (let n, s in all()) if (s['.type'] == t) fn({ ...s, '.name': n }); }
	};
};
