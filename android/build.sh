#!/bin/bash
# Packages the web app as Blankit.apk with the Android SDK alone, no Gradle.
# Needs: Android SDK (build-tools, one platform), JDK 11 or newer, VITE_API_BASE in .env.local.
set -euo pipefail
cd "$(dirname "$0")"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
TOOLS="$SDK/build-tools/$(ls "$SDK/build-tools" | sort -V | tail -1)"
PLATFORM="$SDK/platforms/$(ls "$SDK/platforms" | sort -V | tail -1)/android.jar"
KEY="${KEYSTORE:-$HOME/.android/debug.keystore}"
OUT=build
rm -rf "$OUT" && mkdir -p "$OUT/classes" "$OUT/assets"

(cd .. && npx tsc -b && npx vite build --outDir android/$OUT/assets/www --emptyOutDir)
"$TOOLS/aapt2" compile --dir res -o "$OUT/res.zip"
"$TOOLS/aapt2" link -o "$OUT/app.apk" -I "$PLATFORM" --manifest AndroidManifest.xml -A "$OUT/assets" --java "$OUT/gen" "$OUT/res.zip"
javac -nowarn --release 11 -cp "$PLATFORM" -d "$OUT/classes" $(find src "$OUT/gen" -name '*.java')
"$TOOLS/d8" --release --min-api 26 --lib "$PLATFORM" --output "$OUT" $(find "$OUT/classes" -name '*.class')
(cd "$OUT" && zip -q app.apk classes.dex)
"$TOOLS/zipalign" -f 4 "$OUT/app.apk" "$OUT/aligned.apk"
# The debug key is fine for installing by hand. Use a private one for the Play Store.
"$TOOLS/apksigner" sign --ks "$KEY" --ks-pass "pass:${KEYSTORE_PASS:-android}" --out ../Blankit.apk "$OUT/aligned.apk"
rm -rf "$OUT" ../Blankit.apk.idsig
ls -lh ../Blankit.apk
