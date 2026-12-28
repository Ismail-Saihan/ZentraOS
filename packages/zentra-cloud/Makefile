include $(TOPDIR)/rules.mk

PKG_NAME:=zentra-cloud
PKG_VERSION:=0.2
PKG_RELEASE:=6
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

include $(INCLUDE_DIR)/package.mk

define Package/zentra-cloud
  SECTION:=net
  CATEGORY:=Network
  TITLE:=ZentraOS Cloud connector (view only)
  DEPENDS:=+libwebsockets-mbedtls +ca-bundle +ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-uci +luci-app-cortex
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Package/zentra-cloud/conffiles
/etc/config/zentra-cloud
/etc/zentra-cloud.key
endef

define Package/zentra-cloud/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/usr/libexec $(1)/usr/share/ucode/zentra $(1)/etc/init.d $(1)/etc/config
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/zentra-cloud-link $(1)/usr/sbin/
	$(INSTALL_BIN) ./files/handler $(1)/usr/libexec/zentra-cloud-rpc
	$(INSTALL_DATA) ./files/cloud.uc ./files/redact.uc $(1)/usr/share/ucode/zentra/
	$(INSTALL_BIN) ./files/init $(1)/etc/init.d/zentra-cloud
	$(INSTALL_CONF) ./files/config $(1)/etc/config/zentra-cloud
endef

$(eval $(call BuildPackage,zentra-cloud))
