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
   image, signs `version.json`, pushes and creates the GitHub release. It stops
   at the first failure and publishes nothing.
4. The router notices within 6 hours, or at once with **Check Now** under
   Settings > System > Firmware.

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
