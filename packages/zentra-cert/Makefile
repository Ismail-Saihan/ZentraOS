#
# zentra-cert: the certificates of the OpenVPN server (Settings > VPN).
#
# px5g only makes self-signed certificates; OpenVPN's phone apps want a CA
# and certificates signed by it. This signs them with the mbed TLS library
# the router has anyway, instead of 2 MB of OpenSSL and its tool.
#
include $(TOPDIR)/rules.mk

PKG_NAME:=zentra-cert
PKG_VERSION:=1.0
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0

include $(INCLUDE_DIR)/package.mk

define Package/zentra-cert
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=Small certificate authority for the OpenVPN server
  DEPENDS:=+libmbedtls
endef

define Package/zentra-cert/description
 Makes a certificate authority and certificates signed by it (EC P-256,
 SHA-256) for the OpenVPN server of the ZentraOS web interface.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Build/Configure
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CPPFLAGS) $(TARGET_CFLAGS) -Wall -Werror -Wl,--gc-sections \
		-o $(PKG_BUILD_DIR)/zentra-cert $(PKG_BUILD_DIR)/zentra-cert.c \
		$(TARGET_LDFLAGS) -lmbedx509 -lmbedcrypto
endef

define Package/zentra-cert/install
	$(INSTALL_DIR) $(1)/usr/libexec
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/zentra-cert $(1)/usr/libexec/zentra-cert
endef

$(eval $(call BuildPackage,zentra-cert))
