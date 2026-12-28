// Nothing secret leaves the router. Two layers: a field whose name says it
// holds a secret is masked, and every secret value the router has stored is
// masked wherever its text turns up (logs, command lines, pages).
'use strict';

export const MASK = '********';

/* field and option names; yes/no fields (has_pass, needs_keypass) stay */
const NAMES = /^(key[0-9]?|password[0-9]?|passwd|pass|passphrase|psk|wpa_psk|sae_password|private_?key|preshared_?key|secret|priv_key_pwd|private_key_passwd|wps_pin|pin|pincode|pin_code|r0kh|r1kh|token|api_?key|auth_?key|username|user|identity|anonymous_identity|askpass|update_url|param_opt|param_enc|update_script)$|_(secret|token|password|passwd|psk|pass|apikey|api_key|private_key)$/i;
/* the ones whose value is itself the secret, to be looked for in other text */
const VALUES = /^(key[1-4]?|password[0-9]?|passwd|pass|passphrase|psk|wpa_psk|sae_password|private_?key|preshared_?key|secret|priv_key_pwd|private_key_passwd|wps_pin|pincode|r0kh|r1kh|token|api_?key|auth_?key|update_url|param_opt|param_enc)$|_(secret|token|password|passwd|psk|apikey|api_key|private_key)$/i;

/* ucode builds a regex where it is written, each time it gets there: keep them
   here, these run for every value of every answer */
const USERS = /^(username|user|identity|anonymous_identity)$/i;
const PART = /^[A-Za-z0-9_]/;
const SIGNIN = /:\/\/[^\/ :@"']+:[^\/ @"']+@/g;

export function secretName(k) { return match(k, NAMES) != null; };

/* a stored option's value that must be hunted for: not short words or paths */
export function secretValue(k, v) {
	return match(k, VALUES) != null && type(v) == 'string' && length(v) >= 6 &&
		substr(v, 0, 1) != '/' && substr(v, 0, 3) != '$p$';
};

/* stored user names: { name } entries of the secrets */
export function userName(k) { return match(k, USERS) != null; };

/* the name as a word of its own, so "ann" leaves "channel" alone */
function words(s, name) {
	let out = '', i;

	while ((i = index(s, name)) >= 0) {
		const end = i + length(name);
		const inside = (i > 0 && match(substr(s, i - 1, 1), PART)) || match(substr(s, end, 1), PART);

		out += substr(s, 0, i) + (inside ? name : MASK);
		s = substr(s, end);
	}

	return out + s;
}

export function text(s, secrets) {
	for (let v in secrets)
		if (type(v) == 'object')
			s = words(s, v.name);
		else if (index(s, v) >= 0)
			s = replace(s, v, MASK);

	/* a sign-in written into an address */
	return replace(s, SIGNIN, `://${MASK}@`);
};

function mask(v) {
	if (v === null || type(v) == 'bool' || v === '')
		return v;
	if (type(v) == 'array')
		return map(v, mask);

	return MASK;
}

/* a copy of v that is safe to send; extra: more names to mask here */
export function clean(v, secrets, extra) {
	switch (type(v)) {
	case 'string':
		return text(v, secrets);

	case 'array':
		return map(v, (e) => clean(e, secrets, extra));

	case 'object':
		const o = {};

		for (let k, e in v)
			o[k] = (secretName(k) || k in extra) ? mask(e) : clean(e, secrets, extra);

		return o;

	default:
		return v;
	}
};
