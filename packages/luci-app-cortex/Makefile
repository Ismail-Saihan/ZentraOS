#
# The ZentraOS web interface: every page, and the router's side of it.
# Styled by luci-theme-cortex; basic fallback tokens under other themes.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-cortex
LUCI_NAME:=luci-app-cortex
PKG_VERSION:=2.3.1
PKG_RELEASE:=5

LUCI_TITLE:=ZentraOS web interface
LUCI_DESCRIPTION:=Dashboard, devices, clients, ports, topology, insights, \
	logs and all settings of the router.
# OpenVPN: openvpn-mbedtls (the small build, with kernel acceleration) and
# zentra-cert for the server's certificates.
# Settings > VPN uses luci-proto-wireguard (rpc luci.wireguard, which needs
# wireguard-tools and kmod-wireguard) and draws client QR codes with
# luci-lib-uqr (cortex/wg.js); the firmware's diffconfig selects the same
LUCI_DEPENDS:=+cortex-common +luci-base +luci-theme-cortex +luci-proto-wireguard +luci-lib-uqr \
	+rpcd-mod-ucode +ucode-mod-rtnl +ucode-mod-uloop +ucode-mod-uci +ucode-mod-ubus +px5g-mbedtls +cgi-io \
	+openvpn-mbedtls +zentra-cert +ucode-mod-socket
LUCI_PKGARCH:=all
# csstidy is off (see luci-theme-cortex); comments and insignificant
# whitespace are stripped instead.
LUCI_MINIFY_CSS:=0
# jsmin is off too: it treats a template literal as a plain string, so a
# backtick nested in ${...} flips its state and it strips spaces that
# belong to the string (`u-frow${c ? ` ${c}` : ''}` lost the space
# before the extra class). Comment blocks on lines of their own are taken out
# instead (0.14 MB), licence texts stay; tests/zentra-shell checks that the
# code is the same afterwards.
LUCI_MINIFY_JS:=0

define Build/Prepare/luci-app-cortex
	$(FIND) $(PKG_BUILD_DIR)/htdocs -type f -name '*.css' | $(XARGS) perl -0777 -i -pe 's|/\*[^!].*?\*/||gs; s|^[ \t]+||gm; s|[ \t]+\n|\n|g; s|\n+|\n|g; s|([;{},])\n|\1|g; s|\n(?=[}])||g; s|\s*([{;,])\s*|\1|g; s|:\s+|:|g; s|\s*}\s*|}|g; s|;}|}|g'
	$(FIND) $(PKG_BUILD_DIR)/htdocs -type f -name '*.js' | $(XARGS) perl -0777 -i -pe 's{^[ \t]*/\*(?:(?!\*/|licen|copyright).)*\*/[ \t]*\n}{}gmsi'
endef

PKG_LICENSE:=Apache-2.0

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
