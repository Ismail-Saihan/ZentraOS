// uci stand-in: the packages of the JSON file named by $MOCK_UCI
'use strict';
let fs = require('fs');

return {
	cursor: function() {
		let db = json(fs.readfile(getenv('MOCK_UCI')));

		return {
			load: () => true,
			foreach: function(conf, type, fn) {
				for (let s in db[replace(conf, /^.*\//, '')] ?? [])
					if (s['.type'] == type) fn({ ...s });
			},
			get: (conf, sid, opt) => filter(db[conf] ?? [], (s) => s['.name'] == sid)[0]?.[opt],
			get_all: (conf, sid) => filter(db[conf] ?? [], (s) => s['.name'] == sid)[0]
		};
	}
};
