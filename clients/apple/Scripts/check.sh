#!/usr/bin/env bash
# Compile the app and its test bundles without signing or booting a simulator.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-tv}" in
  tv) scheme=Churn; destination="generic/platform=tvOS Simulator" ;;
  ios) scheme=ChurnPhone; destination="generic/platform=iOS Simulator" ;;
  mac) scheme=ChurnMac; destination="platform=macOS" ;;
  *) echo 'Usage: Scripts/check.sh tv|ios|mac' >&2; exit 2 ;;
esac
(cd App && xcodegen generate)
derived="${CHURN_DERIVED_DATA:-$(mktemp -d -t churn-build)}"
echo "Building $scheme with derived data in $derived"
xcodebuild -project App/Churn.xcodeproj -scheme "$scheme" \
  -destination "$destination" -derivedDataPath "$derived" \
  -jobs 2 CODE_SIGNING_ALLOWED=NO build-for-testing
