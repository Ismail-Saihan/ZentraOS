include $(TOPDIR)/rules.mk

PKG_NAME:=zentra-cloud
PKG_VERSION:=0.4
PKG_RELEASE:=1
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

include $(INCLUDE_DIR)/package.mk

define Package/zentra-cloud
  SECTION:=net
  CATEGORY:=Network
  TITLE:=ZentraOS Cloud connector
  DEPENDS:=+libwebsockets-mbedtls +ca-bundle +ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-uci +rpcd +rpcd-mod-ucode +luci-app-cortex
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Package/zentra-cloud/conffiles
/etc/config/zentra-cloud
/etc/zentra-cloud.key
/etc/zentra-cloud.key.shared
/etc/zentra-cloud.id
/etc/zentra-cloud.adopted
endef

define Package/zentra-cloud/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/usr/libexec $(1)/usr/share/ucode/zentra $(1)/etc/init.d $(1)/etc/config \
		$(1)/usr/share/rpcd/ucode $(1)/usr/share/rpcd/acl.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/zentra-cloud-link $(1)/usr/sbin/
	$(INSTALL_BIN) ./files/handler $(1)/usr/libexec/zentra-cloud-rpc
	$(INSTALL_DATA) ./files/cloud.uc ./files/manage.uc ./files/redact.uc ./files/identity.uc $(1)/usr/share/ucode/zentra/
	$(INSTALL_DATA) ./files/rpcd.uc $(1)/usr/share/rpcd/ucode/zentra-cloud.uc
	$(INSTALL_DATA) ./files/acl.json $(1)/usr/share/rpcd/acl.d/zentra-cloud.json
	$(INSTALL_BIN) ./files/init $(1)/etc/init.d/zentra-cloud
	$(INSTALL_CONF) ./files/config $(1)/etc/config/zentra-cloud
endef

# the card's rpcd object, and a link already running as the version before
define Package/zentra-cloud/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || { /etc/init.d/rpcd reload; /etc/init.d/zentra-cloud restart; }
exit 0
endef

$(eval $(call BuildPackage,zentra-cloud))
