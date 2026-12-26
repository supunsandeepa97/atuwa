#!/bin/bash
# On a screen of its own: starts the installed app, writes a note with real key presses, closes the
# window, and looks for the note. Run inside xvfb-run and dbus-run-session, not as root.
set -euo pipefail
shots=${1:-dist/shots}; name=${2:-linux}; mkdir -p "$shots"
notes="$HOME/.config/Atuwa/notes.db"
openbox & sleep 1
echo test | gnome-keyring-daemon --unlock --components=secrets >/dev/null
export XDG_CURRENT_DESKTOP=GNOME
atuwa > "$shots/$name.log" 2>&1 & app=$!
sleep 12
kill -0 $app || { cat "$shots/$name.log"; echo 'The app closed by itself'; exit 1; }
if tr '\0' '\n' < /proc/$app/cmdline | grep -q no-sandbox; then echo 'The sandbox is off'; exit 1; fi
test -f "$notes"
win=$(xdotool search --onlyvisible --name Atuwa | tail -1)
xdotool windowactivate --sync "$win"
press() { xdotool "$@"; sleep 1.5; }
press key ctrl+shift+n
press type --delay 40 'Written on Linux'
press key Return
press type --delay 40 'copied words'
press key ctrl+a; press key ctrl+c; press key Right; press key Return; press key ctrl+v
import -window root "$shots/$name-note.png"
press key ctrl+comma
import -window root "$shots/$name-settings.png"
press key Escape
wmctrl -ic "$win"
for _ in $(seq 1 20); do kill -0 $app 2>/dev/null || break; sleep 1; done
if kill -0 $app 2>/dev/null; then echo 'Atuwa did not quit'; exit 1; fi
wait $app
sqlite3 "$notes" 'select title from pages' | tee /tmp/pages.txt; grep -q 'Written on Linux' /tmp/pages.txt
sqlite3 "$notes" "select plain_text from blocks where plain_text like '%copied words%'" | tee /tmp/blocks.txt; test "$(grep -c 'copied words' /tmp/blocks.txt)" -ge 2
stat -c '%a %n' "$HOME/.config/Atuwa"
