// set.css is loaded on top of app.css as soon as a form opens on any page, so a
// class both of them style changes that page behind the form (Insights, 2.2).
'use strict';
const { readFileSync } = require('fs');

function classes(css) {
	const found = new Set();
	let depth = 0, text = '';
	for (const c of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
		if (c == '{') {
			if (!depth && !text.trim().startsWith('@'))
				for (const s of text.split(','))
					if (/^\.[\w-]+$/.test(s.trim())) found.add(s.trim());
			depth++; text = '';
		}
		else if (c == '}') { depth--; text = ''; }
		else text += c;
	}
	return found;
}

const [ page, form ] = process.argv.slice(2).map((f) => classes(readFileSync(f, 'utf8')));
const both = [ ...form ].filter((c) => page.has(c));
if (page.size < 5 || form.size < 50) { console.log('fail: stylesheets not read'); process.exit(1); }
if (both.length) { console.log(`fail: styled in both: ${both.join(' ')}`); process.exit(1); }
console.log('ok: no class is styled in both');
