#!/bin/sh
# Host tests of Zentra Lifeline (zentra.lifeline).
set -e
here=$(cd "$(dirname "$0")" && pwd)
pkg=$(dirname "$(dirname "$here")")
UCODE=${UCODE:-$(command -v ucode)}
"$UCODE" -S -L "$pkg/root/usr/share/ucode/*.uc" "$here/test.uc"
