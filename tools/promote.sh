#!/bin/bash
# Release, last step: offer a tried version to the routers.
#   tools/promote.sh VERSION      (Git Bash on the build PC, gh signed in)
# Only after the image of that release has run on a real router (RELEASING.md).
set -euo pipefail
V=${1:?usage: promote.sh VERSION}
gh release edit "v$V" -R Ismail-Saihan/ZentraOS --prerelease=false --latest
echo "v$V is now offered to routers"
