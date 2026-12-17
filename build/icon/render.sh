#!/bin/sh
# Renders build/icon/icon.svg into PNGs of all needed sizes via headless Chrome.
# Large sizes (48+) use the detailed icon.svg; small sizes use the simplified
# icon-small.svg so the cyan accent stays visible at 16-32 px.
# Results land in build/icon/out/appicon-<size>.png (transparent background).
# Override the browser with: CHROME=/path/to/chrome sh build/icon/render.sh
set -e
cd "$(dirname "$0")"

CHROME="${CHROME:-/c/Program Files/Google/Chrome/Application/chrome.exe}"
if [ ! -f "$CHROME" ]; then
  CHROME="/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
fi

WIN_DIR=$(cygpath -m "$(pwd)")
PROFILE="$WIN_DIR/tmp/chrome-profile"
mkdir -p out tmp

for size in 1024 256 128 64 48 32 24 16; do
  src=icon.svg
  if [ "$size" -lt 48 ]; then
    src=icon-small.svg
  fi
  sed "s|<svg width=\"1024\" height=\"1024\"|<svg width=\"$size\" height=\"$size\"|" \
    "$src" > "tmp/icon-$size.svg"
  "$CHROME" --headless=new --disable-gpu --force-device-scale-factor=1 \
    --user-data-dir="$PROFILE" \
    --default-background-color=00000000 --hide-scrollbars \
    --window-size="$size,$size" \
    --screenshot="$WIN_DIR/out/appicon-$size.png" \
    "file:///$WIN_DIR/tmp/icon-$size.svg" >/dev/null 2>&1
  echo "rendered appicon-$size.png"
done
