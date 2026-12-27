// Asks the router in front of this one to forward a port (UPnP IGD): for a
// VPN server behind a second router. Only the gateway itself is asked, and
// only addresses on it are followed.
// Licensed to the public under the Apache License 2.0.
'use strict';

import * as socket from 'socket';
import { popen, writefile, unlink } from 'fs';

const SERVICES = /urn:schemas-upnp-org:service:(WANIPConnection|WANPPPConnection):[12]/;
const NAME = 'Zentra VPN';

/* the control address and service in a device description, or null */
export function control(xml, base) {
	for (let part in split(xml ?? '', '<service>')) {
		const s = match(part, SERVICES), c = match(part, /<controlURL>[ \t\r\n]*([^< \t\r\n]+)/);

		if (!s || !c) continue;

		const path = match(c[1], /^http:\/\/[^\/]+(\/.*)$/)?.[1] ?? (substr(c[1], 0, 1) == '/' ? c[1] : `/${c[1]}`);

		if (match(path, /^[A-Za-z0-9\/_.?=&%:;-]+$/)) return { url: base + path, service: s[0] };
	}

	return null;
}

export const field = (xml, k) => match(xml ?? '', regexp(`<${k}>([^<]*)</${k}>`))?.[1];

export function body(service, action, args) {
	let a = '';

	for (let k, v in args) a += `<${k}>${v}</${k}>`;

	return '<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
		's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>' +
		`<u:${action} xmlns:u="${service}">${a}</u:${action}></s:Body></s:Envelope>`;
}

function curl(args) {
	const p = popen(join(' ', map([ 'curl', '-s', '-g', '--proto', '=http', '-m', '5', '--max-filesize', '262144', ...args ], (x) => `'${replace(x, /'/g, '')}'`)), 'r');
	const out = p?.read('all') ?? '';

	p?.close();
	return out;
}

function find(gw) {
	for (let st in [ 'urn:schemas-upnp-org:device:InternetGatewayDevice:1', 'upnp:rootdevice' ]) {
		const s = socket.create(socket.AF_INET, socket.SOCK_DGRAM);

		if (!s) return null;
		s.send(`M-SEARCH * HTTP/1.1\r\nHOST: ${gw}:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ${st}\r\n\r\n`, 0, { address: gw, port: 1900 });

		const got = socket.poll(2500, s)?.[0]?.[1] ? s.recv(2048) : null;

		s.close();

		const m = match(got ?? '', /[Ll][Oo][Cc][Aa][Tt][Ii][Oo][Nn]:[ \t]*(http:\/\/([0-9.]+)(:[0-9]+)?)(\/[^ \t\r\n]*)/);

		if (m && m[2] == gw) return control(curl([ m[1] + m[4] ]), m[1]);
	}

	return null;
}

function call(c, action, args) {
	const f = `/var/run/zentra-igd.${time()}`;

	writefile(f, body(c.service, action, args));
	const out = curl([ '-H', 'Content-Type: text/xml; charset="utf-8"', '-H', `SOAPAction: "${c.service}#${action}"`, '-d', `@${f}`, c.url ]);

	unlink(f);
	return out;
}

/* the other router's own address from its answer, or null: it can write anything there */
export function outside(xml) {
	const a = field(xml, 'NewExternalIPAddress');

	return a != null && iptoarr(a) ? a : null;
}

/* -> { ok, outside: the address the other router has, error } */
export function forward(gw, me, proto, port, on) {
	const c = find(gw);

	if (!c) return { ok: false, error: 'none' };

	const id = { NewRemoteHost: '', NewExternalPort: port, NewProtocol: uc(proto) };
	const out = on ? call(c, 'AddPortMapping', { ...id, NewInternalPort: port, NewInternalClient: me, NewEnabled: 1, NewPortMappingDescription: NAME, NewLeaseDuration: 0 })
		: call(c, 'DeletePortMapping', id);

	if (index(out, `${on ? 'AddPortMapping' : 'DeletePortMapping'}Response`) < 0)
		return { ok: false, error: 'refused', code: match(field(out, 'errorCode') ?? '', /^[0-9]{1,5}$/)?.[0] };

	return { ok: true, outside: on ? outside(call(c, 'GetExternalIPAddress', {})) : null };
}
