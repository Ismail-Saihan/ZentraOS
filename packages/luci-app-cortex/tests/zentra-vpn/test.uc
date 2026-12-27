'use strict';

import * as o from 'cortex.ovpn';
import * as igd from 'cortex.igd';

let pass = 0, fail = 0;

function eq(name, a, b) {
	if (sprintf('%J', a) == sprintf('%J', b)) return pass++;
	fail++;
	print(`FAIL ${name}: ${sprintf('%J', a)} != ${sprintf('%J', b)}\n`);
}

const P = (k, x) => `-----BEGIN ${k}-----\n${x ?? 'QUJD'}\n-----END ${k}-----`;
const block = (k, t) => `<${k}>\n${t}\n</${k}>\n`;
const CA = block('ca', P('CERTIFICATE')), CERT = block('cert', 'Certificate:\n    Data: <x>\n' + P('CERTIFICATE', 'REVG')), KEY = block('key', P('PRIVATE KEY'));
const HEAD = 'client\r\ndev tun\r\nproto udp\r\nremote vpn.example.net 1195\r\n';
const FULL = HEAD + CA + CERT + KEY;

/* a normal file */
let r = o.parse(FULL + 'auth-user-pass\ncipher AES-256-GCM # note\npersist-tun\nsetenv opt x\nfoo-bar 1\n');
eq('file', [ r.error, r.remotes, r.user, r.keypass, r.missing, r.refused, r.unused ], [ null, [ { host: 'vpn.example.net', port: 1195, proto: 'udp' } ], true, false, [], [], [ 'foo-bar' ] ]);
eq('file: only what is understood', r.text, `proto udp\nremote vpn.example.net 1195\ncipher AES-256-GCM\n${CA}${block('cert', P('CERTIFICATE', 'REVG'))}${KEY}`);
eq('file: BOM', o.parse('\xef\xbb\xbf' + FULL).error, null);
eq('ports and protocols', o.parse('client\nport 443\nproto tcp-client\nremote a.example.net\nremote 192.0.2.1 1194 udp4\n' + CA + CERT + KEY).remotes,
	[ { host: 'a.example.net', port: 443, proto: 'tcp' }, { host: '192.0.2.1', port: 1194, proto: 'udp' } ]);

/* does the file check the server's certificate, and encrypt? */
eq('server check', map([ FULL, FULL + 'remote-cert-tls server\n', FULL + 'verify-x509-name vpn name\n', FULL + 'cipher none\n' ], (t) => { const p = o.parse(t); return [ p.unchecked, p.open ]; }),
	[ [ true, false ], [ false, false ], [ false, false ], [ true, true ] ]);

/* lines that run commands never come through, however they are written */
for (let l in [ 'up /etc/x.sh', '--up "/bin/sh -c reboot"', 'down x', 'route-up x', 'tls-verify x', 'plugin /tmp/x.so', 'management 0.0.0.0 1', 'management-hold', 'config /etc/shadow', 'cd /',
	'log /etc/passwd', 'status /etc/passwd', 'writepid /etc/passwd', 'client-connect x', 'iproute /tmp/x', '\tup\t/x', '"up" x', 'dns-updown /tmp/x', 'askpass /etc/shadow' ]) {
	r = o.parse(FULL + l + '\n');
	eq(`refused: ${l}`, [ length(r.refused), index(r.text, split(trim(replace(l, /["-]/g, '')), /[ \t]/)[0] + ' ') ], [ 1, -1 ]);
}
eq('script-security is ours', index(o.parse(FULL + 'script-security 3\n').text, 'script'), -1);
r = o.parse(HEAD + 'verify-x509-name "a\\" b" name\n<connection>\nremote b.example.net 1 tcp\nup /x\n</connection>\n' + CA + CERT + KEY);
eq('quotes and connection blocks', [ index(r.text, 'verify-x509-name "a\\" b" name\n') > 0, index(r.text, '<connection>\nremote b.example.net 1 tcp\n</connection>') > 0, r.refused ], [ true, true, [ 'up' ] ]);
eq('words', [ o.tokens('a "b c" \'d e\' f\\ g # x'), o.tokens('a "b') ], [ [ 'a', 'b c', 'd e', 'f g' ], null ]);
/* a certificate cannot smuggle in a line */
eq('block with other text', o.parse(HEAD + CA + CERT + block('key', '-----BEGIN PRIVATE KEY-----\nup /x\n-----END PRIVATE KEY-----')).error, 'The part <key> of this file is damaged.');
for (let bad in [ '', 'hello world', '[Interface]\nPrivateKey = x', '{"a":1}', 'client\n', 'client\nremote $(reboot) 1194\n', 'client\nremote a.example.net 99999\n', FULL + '<tls-auth>\nx',
	'client\ndev tap\nremote a.example.net\n', 'dev tun\nserver 10.8.0.0 255.255.255.0\n', 'client\nremote a.example.net\nsecret x\n', HEAD + 'pkcs12 x.p12\n', HEAD + CA, 'a\x00b' ])
	eq(`not usable: ${substr(bad, 0, 40)}`, type(o.parse(bad).error), 'string');

/* files beside the profile */
r = o.parse(HEAD + 'ca ca.crt\ncert me.crt\nkey me.key\ntls-auth ta.key 1\n');
eq('missing files', sort(r.missing), [ 'ca', 'cert', 'key', 'tls-auth' ]);
r = o.parse(HEAD + 'ca ca.crt\ncert me.crt\nkey me.key\ntls-auth ta.key 1\n', { ca: P('CERTIFICATE'), cert: P('CERTIFICATE'), key: P('ENCRYPTED PRIVATE KEY'), 'tls-auth': '# x\n' + P('OpenVPN Static key V1', '00ff') });
eq('files given', [ r.missing, r.keypass, index(r.text, 'key-direction 1') > 0, index(r.text, 'ca.crt') ], [ [], true, true, -1 ]);
eq('wrong file given', o.parse(HEAD + 'ca ca.crt\nauth-user-pass\n', { ca: 'hello' }).part, 'ca');
eq('sign-in in the file', o.parse(HEAD + CA + block('auth-user-pass', 'me\nsecret')).login, { user: 'me', pass: 'secret' });
eq('sign-in only', [ o.parse(HEAD + CA + 'auth-user-pass\n').error, o.parse(HEAD + CA + 'auth-user-pass\n').missing ], [ null, [] ]);
eq('old encrypted key', o.parse(HEAD + CA + CERT + block('key', '-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00FF\n\nQUJD\n-----END RSA PRIVATE KEY-----')).keypass, true);

/* subnets */
eq('masks', [ o.mask_bits('255.255.255.0'), o.mask_bits('255.0.255.0'), o.mask_bits('0.0.0.0'), o.bits_mask(20), o.bits_mask(0), o.bits_mask(32) ], [ 24, null, 0, '255.255.240.0', '0.0.0.0', '255.255.255.255' ]);
const N = o.subnet('10.8.3.7/22');
eq('subnet', [ N.net, N.mask, N.has('10.8.0.1'), N.has('10.8.4.1'), N.has('10.8.3.255'), o.subnet('10.8.0.1'), o.subnet('300.1.1.1/8') ], [ '10.8.0.0', '255.255.252.0', true, false, false, null, null ]);

/* what a connection announces */
const ENV = { ifconfig_local: '10.30.0.2', ifconfig_netmask: '255.255.255.0', route_network_1: '10.20.0.0', route_netmask_1: '255.255.255.0', route_network_2: '10.40.0.9', route_netmask_2: '255.255.255.255',
	foreign_option_1: 'dhcp-option DNS 10.20.0.53', foreign_option_2: 'dhcp-option DOMAIN office.example', foreign_option_3: 'dhcp-option DNS 1.2.3.4;reboot', foreign_option_4: 'dhcp-option DOMAIN a/b' };
const A = o.announced(ENV);
eq('announced', [ A.ip, A.routes, A.dns, A.domains, A.all ], [ '10.30.0.2', [ '10.30.0.0/24', '10.20.0.0/24', '10.40.0.9/32' ], [ '10.20.0.53' ], [ 'office.example' ], false ]);
eq('announced: everything', [ o.announced({ ...ENV, redirect_gateway: '1' }).all, o.announced({ ifconfig_local: '10.0.0.2', route_network_1: '0.0.0.0', route_netmask_1: '128.0.0.0' }).all ], [ true, true ]);
/* OpenVPN 2.7 names it per protocol; IPv6 must not go around a VPN that takes everything */
const A7 = o.announced({ ...ENV, route_redirect_gateway_ipv4: '1' });
const six = (s, x) => map(o.client_up('v', s, { ...A7, ...(x ?? {}) }, []).routes6, (r) => `${r.target}/${r.netmask}${r.type ? ' ' + r.type : ''}`);
eq('announced: everything, OpenVPN 2.7', [ A7.all, o.through({ cortex_scope: 'pushed' }, A7) ], [ true, [ '0.0.0.0/0' ] ]);
eq('announced: all of IPv6', [ o.announced({ ...ENV, route_ipv6_network_1: '2000::/3' }).all6, o.announced({ ...ENV, route_redirect_gateway_ipv6: '1' }).all6, o.announced({ ...ENV, route_ipv6_network_1: '2001:db8::/32' }).all6 ], [ true, true, false ]);
eq('IPv6 does not leak', [ six({ cortex_scope: 'pushed' }), six({ cortex_scope: 'pushed' }, { ip6: '2001:db8::2' }), six({ cortex_scope: 'pushed' }, { all: false }), six({ cortex_scope: 'own' }), six({ cortex_scope: 'all' }, { ip6: '2001:db8::2' }), six({ cortex_scope: 'pushed' }, { all: false, ip6: '2001:db8::2', routes6: [ '2001:db8:1::/48' ] }) ],
	[ [ '::/0 unreachable' ], [ '::/0' ], [], [], [ '::/0' ], [ '2001:db8:1::/48' ] ]);
eq('through', [ o.through({ cortex_scope: 'pushed' }, A)[1], o.through({ cortex_scope: 'own', cortex_subnets: [ '10.20.5.1/16', 'x' ] }, A), o.through({ cortex_scope: 'all' }, A) ], [ '10.20.0.0/24', [ '10.20.0.0/16' ], [ '0.0.0.0/0' ] ]);

const WHO = [ { name: 'lan', macs: [ '02:00:00:00:00:01' ], subnets: [ '192.168.1.0/24' ] }, { name: 'guest', macs: [], subnets: [] } ];
let u = o.client_up('office', { cortex_scope: 'own', cortex_subnets: [ '10.50.0.0/16' ], cortex_dns_mode: 'vpn' }, A, WHO);
eq('up: routes only for the subnets and the name server', map(u.routes, (x) => `${x.target}/${x.netmask}`), [ '10.50.0.0/16', '10.20.0.53/32' ]);
eq('up: names of the devices', [ length(u.data.firewall), u.data.firewall[0].src_mac, u.data.firewall[1].src_ip, u.data.firewall[0].dest_ip ], [ 2, WHO[0].macs, '192.168.1.0/24', '10.20.0.53' ]);
u = o.client_up('office', { cortex_dns_mode: 'domains' }, A, WHO);
eq('up: the router asks for the domains', [ u.routes[length(u.routes) - 1], length(u.data.firewall) ], [ { target: '10.20.0.53', netmask: '32' }, 0 ]);
eq('domains', o.dns_lines('office', { cortex_dns_mode: 'domains' }, A), 'server=/office.example/10.20.0.53@ov-office\nrebind-domain-ok=/office.example/\n');
eq('domains: typed', o.dns_lines('office', { cortex_dns_mode: 'domains', cortex_dns_domains: [ 'X.example', 'a b/' ], cortex_dns_server: '10.0.0.1' }, A), 'server=/x.example/10.0.0.1@ov-office\nrebind-domain-ok=/x.example/\n');
eq('domains: not chosen', o.dns_lines('office', { cortex_dns_mode: 'usual' }, A), '');

eq('line breaks', [ o.is_iface('a\nb'), o.is_person('p_00000000\nx'), o.is_ip4('1.2.3.4\nup x'), o.is_domain('a.b\nc'), o.is_iface('office') ], [ false, false, false, false, true ]);

/* configurations */
const S = { cortex_subnet: '10.8.0.1/24', cortex_port: '1194', cortex_transport: 'udp', cortex_scope: 'home' };
let c = o.server_conf('srv', S, [ '192.168.1.0/24' ]);
eq('server: home only', [ index(c, 'push "route 192.168.1.0 255.255.255.0"') > 0, index(c, 'redirect-gateway'), index(c, 'ccd-exclusive') > 0, index(c, 'push "dhcp-option DNS 10.8.0.1"') > 0 ], [ true, -1, true, true ]);
c = o.server_conf('srv', { ...S, cortex_transport: 'tcp', cortex_scope: 'all' }, []);
eq('server: everything, TCP', [ index(c, 'proto tcp-server') > 0, index(c, 'redirect-gateway') > 0, index(c, 'explicit-exit') ], [ true, true, -1 ]);
for (let bad in [ { cortex_subnet: '10.8.0.1' }, { cortex_port: '1194\nup /x' }, { cortex_port: '0' }, { cortex_subnet: '10.8.0.1/30' } ])
	eq(`server refused ${bad}`, o.server_conf('srv', { ...S, ...bad }, []), null);
eq('person', [ o.person_conf(S, { cortex_ip: '10.8.0.9' }), o.person_conf(S, { cortex_ip: '10.8.0.9', disabled: '1' }), o.person_conf(S, { cortex_ip: '10.9.0.9' }), o.person_conf(S, { cortex_ip: '10.8.0.1' }) ],
	[ 'ifconfig-push 10.8.0.9 255.255.255.0\n', null, null, null ]);
const F = { ca: P('CERTIFICATE'), cert: P('CERTIFICATE'), key: P('PRIVATE KEY'), tc: '#\n' + P('OpenVPN Static key V1', '00ff') };
r = o.parse(o.person_file(S, F, 'home.example.net'));
eq('a person\'s file is a good file', [ r.error, r.remotes, r.missing, r.refused, r.unused ], [ null, [ { host: 'home.example.net', port: 1194, proto: 'udp' } ], [], [], [] ]);
eq('a person\'s file needs an address', [ o.person_file(S, F, ''), o.person_file(S, F, 'a\nup x') ], [ null, null ]);
c = o.client_conf('office', 'remote x\n', { auth: true }, o.files_dir('office', '7'));
eq('client', [ index(c, 'auth-user-pass /etc/openvpn/zentra/office/auth') > 0, index(c, 'askpass'), index(c, 'route-noexec') > 0 ], [ true, -1, true ]);

eq('client: a revision of its files', [ index(o.client_conf('office', 'remote x\n', { auth: true, askpass: true }, o.rev_dir('office', '7')), 'askpass /etc/openvpn/zentra/office/rev-7/askpass') > 0,
	o.rev_of('rev-7'), o.rev_of('rev-7/..'), o.rev_of('people'), o.is_rev('../x') ], [ true, '7', null, null, false ]);

/* why there is no connection */
const why = (...l) => { const x = o.reason(join('\n', l)); return x ? `${x.code}${x.stop ? ' stop' : ''}` : null; };
eq('reasons', [ why('a', '2026 AUTH: Received control message: AUTH_FAILED', '2026 SIGTERM[soft,auth-failure] received, process exiting'), why('RESOLVE: Cannot resolve host address: x:1 (Name does not resolve)'),
	why('TLS Error: TLS key negotiation failed to occur within 60 seconds (check your network connectivity)'), why('VERIFY ERROR: depth=1, error=certificate not trusted'), why('Options error: Unrecognized option x'),
	why('AUTH_FAILED', 'Initialization Sequence Completed'), why('hello'), why() ], [ 'user stop', 'name', 'silent', 'cert', 'file stop', null, null, null ]);

eq('reason: port', why('TCP/UDP: Socket bind failed on local address [AF_INET][undef]:443: Address in use (errno=98)', 'Exiting due to fatal error'), 'busy stop');

eq('a server does not mind what others got wrong', [ o.reason('x TLS Auth Error: --client-config-dir authentication failed\nSENT CONTROL [p_00000001]: \'AUTH_FAILED\' (status=1)\nVERIFY ERROR: x\nTLS handshake failed', true), o.reason('Address already in use', true)?.code ], [ null, 'busy' ]);

/* ports in use */
const TCP = '  sl  local_address rem_address   st\n   0: 0100007F:0035 00000000:0000 0A 0\n   1: 00000000:01BB 00000000:0000 0A 0\n   2: 0101A8C0:0016 F901A8C0:C001 01 0\n';
const UDP6 = '  sl  local\n  108: 00000000000000000000000000000000:0222 00000000000000000000000000000000:0000 07 0\n';
eq('ports in use', [ o.port_busy([ TCP, null ], '443'), o.port_busy([ TCP ], '53'), o.port_busy([ TCP ], '22'), o.port_busy([ null, UDP6 ], '546'), o.port_busy([ UDP6 ], '1194') ], [ true, false, false, true, false ]);

/* who is connected */
const ST = 'HEADER\tCLIENT_LIST\tCommon Name\nCLIENT_LIST\tp_0000000a\tudp4:192.0.2.7:60319\t10.8.0.2\t\t100\t200\tx\t1798360575\tUNDEF\t0\t0\tAES-256-GCM\nCLIENT_LIST\tUNDEF\tudp4:192.0.2.8:1\t\t\t0\t0\tx\t1\tUNDEF\t1\t1\n';
eq('people online', o.people_online(ST), { p_0000000a: { from: '192.0.2.7', ip: '10.8.0.2', rx: 100, tx: 200, since: 1798360575 } });

/* the router in front */
const XML = '<root><service><serviceType>urn:schemas-upnp-org:service:WANCommonInterfaceConfig:1</serviceType><controlURL>/c</controlURL></service><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl/IPConn</controlURL></service></root>';
eq('router in front', igd.control(XML, 'http://192.0.2.1:5000'), { url: 'http://192.0.2.1:5000/ctl/IPConn', service: 'urn:schemas-upnp-org:service:WANIPConnection:1' });
eq('router in front: another address is not followed', igd.control(replace(XML, '/ctl/IPConn', 'http://198.51.100.1/x'), 'http://192.0.2.1:5000').url, 'http://192.0.2.1:5000/x');
eq('router in front: its address', [ igd.outside('<NewExternalIPAddress>192.0.2.9</NewExternalIPAddress>'), igd.outside('<NewExternalIPAddress>x y</NewExternalIPAddress>'), igd.outside('') ], [ '192.0.2.9', null, null ]);
eq('router in front: nothing there', [ igd.control('<a/>', 'x'), igd.control(replace(XML, '/ctl/IPConn', "/a';reboot"), 'x') ], [ null, null ]);

const K = (n, x) => ({ '.name': n, proto: 'openvpn', cortex_role: 'client', cortex_keep: '1', ...(x ?? {}) });
eq('kept in use: only a connected client that asks for it', o.keep_list([ K('a'), K('b', { cortex_keep: null }), K('c', { disabled: '1' }), K('d', { cortex_role: 'server' }), K('e'), K('f') ],
	(n) => n == 'e' ? null : { gw: n == 'f' ? '-c 9' : '192.0.2.1' }), [ [ 'ov-a', '192.0.2.1' ] ]);

print(`${pass} passed, ${fail} failed\n`);
exit(fail ? 1 : 0);
