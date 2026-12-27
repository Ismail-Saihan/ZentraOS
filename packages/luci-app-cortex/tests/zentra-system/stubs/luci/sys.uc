// Host test stub of luci.sys.
export function init_enabled(n) { return n != 'cron'; };
export function process_list() { return [ { PID: '7', USER: 'root', '%CPU': '3%', '%MEM': '1%', COMMAND: 'x y' } ]; };
export function conntrack_list() { return [ { layer4: 'tcp', src: '192.0.2.5', sport: 1, dst: '198.51.100.1', dport: 443, bytes: 10, timeout: 5 } ]; };
