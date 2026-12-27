# ZentraOS

**A clean, self-updating router system for the Imou HX21 (MediaTek MT7981B).**

ZentraOS is [OpenWrt](https://openwrt.org) 25.12 with its own web interface:
one consistent design for every setting of the router, on desktop and phone,
without the stock OpenWrt pages.

## Features

- **Dashboard**: live throughput, latency, devices, ports, topology and traffic history.
- **Safe changes**: saving only holds a change until you confirm it, and a change that cuts you off is undone by itself.
- **Online updates**: the router tells you about a new version, shows what changed and installs it when you say so.
- **Networks**: VLANs, guest WiFi, multi-WAN failover, DHCP and DNS, Dynamic DNS, port forwarding.
- **VPN**: WireGuard and OpenVPN, as client and as server.
- **Security**: content filter, threat blocking, encrypted DNS, sign-in protection.
- **Extras**: speed test, automatic WiFi channel, per-device speed limits, scheduled tasks, diagnostics.

## Hardware

Imou HX21 only: MT7981B, 256 MB RAM, NAND, one WAN and three LAN ports, WiFi 6.
An image for this router must not be installed on any other.

## Install

Download `ZentraOS-<version>-HX21-sysupgrade.itb` from the
[latest release](https://github.com/Ismail-Saihan/ZentraOS/releases/latest).
It is a `sysupgrade` image: the router must already run OpenWrt for the HX21.
Flash it from that system's firmware page, or:

```sh
sysupgrade -n ZentraOS-<version>-HX21-sysupgrade.itb
```

> **Read before first start.** After a factory reset the WiFi (`HX21-2.4G`,
> `HX21-5G`) is **open** and there is **no password** until the setup guide is
> finished. The first-start defaults use the WiFi country `BD` and the time zone
> `Asia/Dhaka`: set your own, the law on radio channels depends on it.

## Updates

The router checks every 6 hours (this can be turned off) and on request, under
**Settings > System > Firmware**. The check downloads a small version file and
nothing else; it sends no data about your router.

- Every release is signed. The router accepts a version file only with the
  ZentraOS `usign` signature, and an image only with the checksum signed in it.
- The image is downloaded into memory, only after you press **Update Now**.
- Settings are kept. It takes about five minutes without Internet and WiFi.
  **Do not cut the power.** The router has no second copy of the system to fall
  back to.

## Source

| Folder | What it is |
|---|---|
| `packages/luci-app-cortex` | the pages and the router's side of them |
| `packages/luci-theme-cortex` | header, navigation, sign-in page, styles |
| `packages/cortex-*`, `packages/zentra-cert` | services: speed test, latency, client names, channel choice, multi-WAN, certificates |
| `image/` | package list, added files and image scripts |
| `tools/` | release and data scripts |

The packages are built with the OpenWrt 25.12.7 SDK for `mediatek/filogic`, the
image with its image builder (`image/rebuild.sh`). The tests run on a PC:
`packages/*/tests/**/run.sh`, see [AGENTS.md](AGENTS.md). Publishing a version
is described in [RELEASING.md](RELEASING.md). Changes: [CHANGELOG.md](CHANGELOG.md).

## Licenses

- The repository is under the **GNU General Public License v2.0** ([LICENSE](LICENSE)),
  except where a package or file says otherwise: `luci-app-cortex` and
  `luci-theme-cortex` are under the **Apache License 2.0**.
- Third-party parts and their licenses are listed in [NOTICE.md](NOTICE.md).
- A release image also contains OpenWrt, the Linux kernel and many other
  open-source programs under their own licenses. Each release lists its packages
  and versions; their source is at
  [git.openwrt.org](https://git.openwrt.org/) (tag `v25.12.7`) and
  [downloads.openwrt.org](https://downloads.openwrt.org/releases/25.12.7/).

## Credits and trademarks

ZentraOS grew from [luci-cortex](https://github.com/dtechterminal/luci-cortex) by
dtechterminal. It is not affiliated with or endorsed by Imou, OpenWrt, Google or
Ubiquiti; product names belong to their owners and only say what it runs on.

**No warranty.** Flashing firmware can leave a router unusable. You do it at your
own risk.
