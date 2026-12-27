# Releasing a version

A release is offered to every router that runs ZentraOS. Publish only when the
owner has said yes.

1. Commit the changes. Each changed package gets a higher `PKG_RELEASE`.
2. Add the version's section at the top of `CHANGELOG.md`:
   `## 2.5 - YYYY-MM-DD` with `### New`, `### Fixed`, `### Security`.
   The router shows these lines to its owner: write them in plain words.
   Commit.
3. From Git Bash on the build PC, with `gh` signed in:

   ```sh
   v2/src/tools/release.sh 2.5
   ```

   It writes the version number into the files, runs every test, builds the
   image, checks the image and that the last release's routers would accept
   it, signs `version.json`, pushes and creates a GitHub **pre-release**. It
   stops at the first failure. Routers do not see a pre-release.
4. Try it on a real router: Settings > System > Firmware > Install From a
   File, keeping the settings. Check that it boots, that LAN, WiFi, Internet
   and the pages work, and that **Check Now** answers.
5. Only then offer it to routers:

   ```sh
   v2/src/tools/promote.sh 2.5
   ```

   Routers notice within 6 hours, or at once with **Check Now**. Routers set
   to install automatically wait until three days after the release's date.

## The signing key

`/root/hx21/keys/zentra-update.sec` in the build PC's WSL. Its public half is
`packages/luci-app-cortex/root/usr/share/zentra/update.pub`.

- **Back it up** somewhere offline. Without it, routers refuse new online
  updates until an image with a new key is installed from a file.
- **Never commit or upload it.** Whoever has it can publish firmware that the
  routers accept.

## If a release is bad

Publish a higher version with the fix. Routers never install an older one.
Deleting the GitHub release stops it being offered to routers that have not
updated yet.
