// rpcd ucode plugin: object "cortex.hw", read-only: what forwards traffic.
//
//   offload -> { software, hardware, hardware_driver, active,
//                flows: { total, software, hardware } }
//     software: the kernel has the nftables flowtable (kmod-nft-offload);
//     hardware, hardware_driver: the chip's packet engine is there, so a
//               flowtable with "flags offload" can bind flows in hardware;
//     active:   what the firewall does now: off, software or hardware;
//     flows:    conntrack entries now, and how many are [OFFLOAD] (software
//               flowtable) or [HW_OFFLOAD] (packet engine).
'use strict';

import { readfile, open, access, popen } from 'fs';

const PPE = '/sys/kernel/debug/ppe0';
const CT_MAX_LINES = 65536;

const methods = {
	offload: {
		call: function() {
			const ppe = !!access(PPE);
			const out = {
				software: !!(access('/sys/module/nf_flow_table') || access('/sys/module/nft_flow_offload')),
				hardware: ppe,
				hardware_driver: ppe,
				flows: { total: +trim(readfile('/proc/sys/net/netfilter/nf_conntrack_count') ?? '0') || 0, software: 0, hardware: 0 }
			};
			const ft = popen('nft list flowtables inet 2>/dev/null', 'r');
			const tables = ft?.read('all') ?? '';

			ft?.close();
			/* what the firewall does now: off, software or hardware */
			out.active = index(tables, 'flowtable ') < 0 ? 'off' : index(tables, 'flags offload') < 0 ? 'software' : 'hardware';

			const ct = open('/proc/net/nf_conntrack', 'r');

			if (ct) {
				let n = 0, l;

				while (n++ < CT_MAX_LINES && length(l = ct.read('line'))) {
					if (index(l, '[HW_OFFLOAD]') >= 0)
						out.flows.hardware++;
					else if (index(l, '[OFFLOAD]') >= 0)
						out.flows.software++;
				}

				ct.close();
			}

			return out;
		}
	}
};

return { 'cortex.hw': methods };
