#!/usr/bin/env bash
# Install an APK on the running emulator, start it, and fail if it crashes or never
# shows the expected text. Usage: android-smoke.sh <apk> <app id> <text> <output dir>
set -uo pipefail
APK=$1 APP=$2 TEXT=$3 OUT=$4
mkdir -p "$OUT"
adb install -r "$APK" || exit 1
adb logcat -c
adb shell monkey -p "$APP" -c android.intent.category.LAUNCHER 1 >/dev/null
found=1
for _ in $(seq 1 30); do
  sleep 4
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 && adb pull /sdcard/ui.xml "$OUT/ui.xml" >/dev/null 2>&1
  if grep -q "$TEXT" "$OUT/ui.xml" 2>/dev/null; then found=0; break; fi
  # A slow emulator may offer to close its own system app; dismiss that and carry on.
  grep -q "isn't responding" "$OUT/ui.xml" 2>/dev/null && adb shell input keyevent KEYCODE_ENTER
done
sleep 3
adb exec-out screencap -p > "$OUT/screen.png"
adb logcat -d > "$OUT/logcat.txt"
if grep -E "FATAL EXCEPTION|ReactNativeJS: .*(Error|Exception)" "$OUT/logcat.txt"; then echo "The app reported an error."; grep -A25 "FATAL EXCEPTION" "$OUT/logcat.txt" | head -60; exit 1; fi
if [ $found != 0 ]; then echo "Never showed: $TEXT"; grep -oE 'text="[^"]+"' "$OUT/ui.xml" | head -40; exit 1; fi
echo "OK: $APP started and shows \"$TEXT\"."
