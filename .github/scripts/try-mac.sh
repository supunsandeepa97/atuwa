#!/bin/bash
# Installs the disk image as a person would, writes a note with real key presses, quits, and looks for it.
set -euo pipefail
dmg=$(ls dist/Atuwa-*.dmg); shots=dist/shots; mkdir -p "$shots"
hdiutil attach "$dmg" -nobrowse -mountpoint /tmp/atuwa-dmg >/dev/null
ls -la /tmp/atuwa-dmg
cp -R /tmp/atuwa-dmg/Atuwa.app /Applications/
hdiutil detach /tmp/atuwa-dmg >/dev/null
app=/Applications/Atuwa.app; notes="$HOME/Library/Application Support/Atuwa/notes.db"
codesign --verify --deep --strict --verbose=2 "$app"
codesign -dv "$app" 2>&1 | grep -E 'Identifier|Signature|Format'
lipo -archs "$app/Contents/MacOS/Atuwa"
/usr/libexec/PlistBuddy -c 'Print LSMinimumSystemVersion' -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist"
for f in LICENSE THIRD-PARTY-NOTICES.txt LICENSES.chromium.html LICENSE.electron.txt; do test -f "$app/Contents/Resources/$f" || { echo "$f is missing"; exit 1; }; done
echo "Gatekeeper, for a downloaded copy (not notarized, so a refusal is expected):"; spctl --assess --type execute -vv "$app" 2>&1 || true
running() { pgrep -f "$app/Contents/MacOS/Atuwa" >/dev/null; }
ended() { for _ in $(seq 1 20); do running || return 0; sleep 1; done; echo 'Atuwa did not quit'; return 1; }
open "$app"; sleep 12
running || { echo 'The app closed by itself'; exit 1; }
test -f "$notes"
press() { osascript -e 'tell application "Atuwa" to activate' -e 'delay 0.5' -e "tell application \"System Events\" to $1" -e 'delay 1.5'; }
press 'keystroke "n" using {command down, shift down}'
press 'keystroke "Written on a Mac"'
press 'key code 36'
press 'keystroke "copied words"'
# copy, paste and select all go through the menu bar on a Mac
press 'keystroke "a" using command down'
press 'keystroke "c" using command down'
press 'key code 124'
press 'key code 36'
press 'keystroke "v" using command down'
screencapture -x "$shots/mac-note.png"
press 'keystroke "," using command down'
screencapture -x "$shots/mac-settings.png"
press 'key code 53'
press 'keystroke "q" using command down'
ended
check() { sqlite3 "$notes" "$1"; }
check "select title from pages" | tee dist/pages.txt; grep -q 'Written on a Mac' dist/pages.txt
check "select plain_text from blocks where plain_text like '%copied words%'" | tee dist/blocks.txt; test "$(grep -c 'copied words' dist/blocks.txt)" -ge 2
open "$app"; sleep 8; screencapture -x "$shots/mac-again.png"; osascript -e 'quit app "Atuwa"'; ended
