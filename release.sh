#!/bin/bash
# Sign the current version with Mozilla (unlisted), publish it as a GitHub release and
# add it to updates.json, which installed copies check for updates.
# Bump "version" in extension/manifest.json first. Needs gh, jq and npx.
# Keys: https://addons.mozilla.org/developers/addon/api/key/
set -euo pipefail
cd "$(dirname "$0")"
manifest=extension/manifest.json
id=$(jq -r .browser_specific_settings.gecko.id $manifest)
min=$(jq -r .browser_specific_settings.gecko.strict_min_version $manifest)
version=$(jq -r .version $manifest)
repo=$(jq -r .homepage_url $manifest | sed 's|https://github.com/||')
xpi="web-ext-artifacts/access-token-$version.xpi"

node --test test/sites.test.js
if [ ! -f "$xpi" ]; then
  [ -n "${WEB_EXT_API_KEY:-}" ] || read -rp "JWT issuer: " WEB_EXT_API_KEY
  [ -n "${WEB_EXT_API_SECRET:-}" ] || { read -rsp "JWT secret: " WEB_EXT_API_SECRET; echo; }
  export WEB_EXT_API_KEY WEB_EXT_API_SECRET
  out=$(mktemp -d)
  npx --yes web-ext@latest sign --source-dir extension --channel unlisted --artifacts-dir "$out"
  mkdir -p web-ext-artifacts
  mv "$out"/*.xpi "$xpi"
fi

gh release create "v$version" "$xpi" --repo "$repo" --title "v$version" --generate-notes
jq --arg id "$id" --arg v "$version" --arg min "$min" \
   --arg link "https://github.com/$repo/releases/download/v$version/$(basename "$xpi")" \
   --arg hash "sha256:$(shasum -a 256 "$xpi" | cut -d' ' -f1)" \
   '.addons[$id].updates |= (map(select(.version != $v)) + [{version: $v, update_link: $link,
     update_hash: $hash, applications: {gecko: {strict_min_version: $min}}}])' \
   updates.json > updates.json.new
mv updates.json.new updates.json
echo "Released v$version. Commit and push updates.json to offer it to installed copies."
