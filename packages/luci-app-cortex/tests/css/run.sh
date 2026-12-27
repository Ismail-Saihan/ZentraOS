#!/bin/sh
# Classes styled by both the pages' and the forms' stylesheet.
cd "$(dirname "$0")" || exit 1
C=../../htdocs/luci-static/resources/cortex
for f in app dash; do node clash.js $C/$f.css $C/set.css || exit 1; done
