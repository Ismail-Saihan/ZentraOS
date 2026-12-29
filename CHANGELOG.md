# Changes

Each version's section becomes the list the router shows when it offers the
update. Keep the headings New, Fixed and Security.

## 2.9 - 2026-12-30

### New
- ZentraOS Cloud has a Manage choice under Settings > System > Access. From the cloud you can then change the name, password and on/off of the WiFi networks your router broadcasts, set speed limits for devices and restart the router. Everything else stays view only. It is off unless you choose it, and the cloud account needs two-step sign-in.
- A change made from the cloud is kept only when the router connects to the cloud again after it. Otherwise the settings from before come back by themselves.

## 2.8.1 - 2026-12-30

### Fixed
- Lifeline: after the backup WiFi drops for a moment, the internet goes through it again. Before, the router could stay offline while showing it as connected.

## 2.8 - 2026-12-30

### New
- Zentra Lifeline: backup internet from your phone's hotspot or another WiFi. Press Lifeline on the Dashboard, turn it on and add a network. When the internet is down and a saved network is in range, the router joins it, and switches back when the main connection has been steady for a minute.
- The front Internet light pulses red while Lifeline is in use, and is steady red when the internet is down with no backup.
- Lifeline switches over within seconds, and waits longer before switching back to a line that keeps failing.
- Each saved network can have a data limit, per day or per month (optional). At the limit the router leaves it; "Connect anyway" overrides.

### Fixed
- On screens about 1440 pixels wide, the Connections table on the Dashboard is no longer cut off.

### Security
- Speed limits: a badly formed device address in the settings could run commands on the router. Addresses are now checked as a whole.

## 2.7 - 2026-12-29

### New
- Settings > System > Access has a ZentraOS Cloud card: turn viewing from the cloud on or off, set the server address and see whether the router is connected. It is off unless you turn it on.
- A router that is not yet on an account shows a code there. Enter it on the cloud portal to add the router to your account. The code changes every 30 minutes.
- Each router makes its own key. A router already set up with a shared key keeps working as before, and on a server with accounts the card can give it a key of its own. The shared key is kept until the router is added to an account, so you can go back to it.

### Security
- The cloud view cannot see the claim code or the router's key, and cannot change the cloud setting.

## 2.6 - 2026-12-28

### New
- The sign-in page shows a picture of the router beside the sign-in box.
- ZentraOS Cloud connector: lets the owner look at the router from a cloud portal, view only. It is off unless turned on.

## 2.5 - 2026-12-28

### New
- Setup has a Software Updates step, with a Check Now button.
- Choose how new versions arrive: be told, install automatically at night, or do not check.

### Fixed
- No update while a network change waits for confirmation, or while another installation runs.
- An update that stops is now reported instead of staying on screen.
- Automatic installs wait an hour after power returns and three days after a release.

## 2.4 - 2026-12-28
### New
- Online updates: the router tells you when a new version is out, shows what changed and installs it when you say so.
- Saving only holds a change: it is used once you confirm it under Unsaved Changes.
- VPN client: "Stay Connected" keeps an idle connection open.
- The new ZentraOS logo and tab icon.
- The router is shown by its model, HX21.
### Fixed
- After saving, a page stays on the tab you were on.
- The VPN connection status is easier to read.
- On phones, notices no longer cut off the logo.
### Security
- Updates are accepted only with the ZentraOS signature.

## 2.3.1 - 2026-12-28
- Fixes to the VPN pages.

## 2.3 - 2026-12-27
- Security hardening of the sign-in, the web server and uploaded files.
- Responsive pages for phones.

## 2.2 - 2026-12-26
- OpenVPN client and server.

## 2.1 - 2026-12-25
- Duplicate pages and settings merged.

## 2.0 - 2026-12-24
- First ZentraOS release: its own interface for every setting of the router.
