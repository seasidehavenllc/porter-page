#!/usr/bin/env bash
# A game's public builds repository, <repo>-builds: what its builds need, taken from the private
# repository as it stands (your edits there included), with the workflows Porter wrote for it.
# Left out: the game's source (game/), the report, the room server and the private README; Porter
# is not named in it. GitHub runs builds of public repositories free, Mac builds included.
# usage: public-builds.sh <private repo> <workflows folder>   (env: GH_TOKEN, OWNER, NAME, ASC_*)
set -euo pipefail
REPO="$1"; WF="$2"; PUB="$REPO-builds"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
url() { printf 'https://x-access-token:%s@github.com/%s/%s.git' "$GH_TOKEN" "$OWNER" "$1"; }

git clone -q --depth 1 "$(url "$REPO")" "$T/src"

gh repo view "$OWNER/$PUB" >/dev/null 2>&1 || gh repo create "$OWNER/$PUB" --public --description "$NAME for iPhone, Android and desktop"
# the App Store Connect key before the push, so its first iOS build is signed
if [ -n "${ASC_API_KEY_P8:-}" ] && [ -n "${ASC_KEY_ID:-}" ] && [ -n "${ASC_ISSUER_ID:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ]; then
  for n in ASC_API_KEY_P8 ASC_KEY_ID ASC_ISSUER_ID APPLE_TEAM_ID; do printf '%s' "${!n}" | gh secret set "$n" -R "$OWNER/$PUB"; done
fi

mkdir "$T/pub"; cd "$T/pub"
git clone -q --depth 1 "$(url "$PUB")" . 2>/dev/null || git init -q -b main
find . -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
tar -C "$T/src" --exclude=./.git --exclude=./.github --exclude=./game --exclude=./server --exclude=./PORT-REPORT.md --exclude=./README.md -cf - . | tar -xf -
mkdir -p .github/workflows
for f in "$WF"/*.yml; do sed '1{/^# Made by Porter/d}' "$f" > ".github/workflows/$(basename "$f")"; done
printf '# %s\n\nThe builds of %s for iPhone (TestFlight), Android and desktop, made on every push: see Actions.\n' "$NAME" "$NAME" > README.md
# no word of Porter: its names in the built game and its words in the workflows
grep -rlIi porter --exclude-dir=.git . | while IFS= read -r f; do
  sed -i -E 's/\b__porterCam\b/__gameCam/g; s/\b__porter\b/__game/g; s/\bporterVolume\b/gameVolume/g; s/\bPORTER_/GAME_/g; s/\bPorter\b/the updater/g; s/\bporter\b/game/g' "$f"
done
left="$(grep -rIilE '(^|[^a-z])porter|porter([^a-z]|$)' --exclude-dir=.git . || true)" # "importer" is no mention
[ -z "$left" ] || echo "Still naming Porter: $left"

git add -A
if git diff --cached --quiet; then echo "The builds repository already had this."; exit 0; fi
git -c user.name="$OWNER" -c user.email="$OWNER@users.noreply.github.com" commit -q -m "Update $NAME"
git push -q "$(url "$PUB")" HEAD:main
echo "https://github.com/$OWNER/$PUB"
