#!/usr/bin/env bash
# Saves what the page reads to the porter-data branch of this repository.
#   porter-data.sh games <games.json>              the Spawn games list
#   porter-data.sh repo <@owner/game> <result.json>   where a port went on GitHub
set -euo pipefail
kind=$1
dir=$(mktemp -d)
git config --global user.name "Porter"
git config --global user.email "porter@users.noreply.github.com"
for try in 1 2 3 4; do
  rm -rf "$dir"
  if git fetch -q origin porter-data 2>/dev/null; then
    git worktree add -q -f "$dir" FETCH_HEAD
    (cd "$dir" && git checkout -q -B porter-data)
  else
    git worktree add -q -f --detach "$dir"
    (cd "$dir" && git checkout -q --orphan porter-data && git rm -rfq . && echo "Data for the Porter page." > README.md)
  fi
  if [ "$kind" = games ]; then
    jq '{at: (now | todate), games: .}' "$2" > "$dir/games.json"
  else
    [ -f "$dir/repos.json" ] || echo '{}' > "$dir/repos.json"
    jq --arg k "$2" --slurpfile r "$3" '.[$k] = ($r[0] + {at: (now | todate)})' "$dir/repos.json" > "$dir/repos.new" && mv "$dir/repos.new" "$dir/repos.json"
  fi
  (cd "$dir" && git add -A && (git diff --cached --quiet || git commit -qm "porter: $kind ${2##*/}") && git push -q origin HEAD:porter-data) && break
  echo "push raced another run; trying again ($try)"; sleep $((try * 3))
  git worktree remove -f "$dir" || true
done
git worktree remove -f "$dir" || true
