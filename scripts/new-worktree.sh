#!/usr/bin/env bash
# Create a session worktree: a new branch from origin/main in .claude/worktrees/<name>,
# with its own node_modules, its own test port and links to the main checkout's private notes.
# Usage: scripts/new-worktree.sh <branch>   (for example gui/connect-card)
set -euo pipefail

branch="${1:-}"
if [[ -z "$branch" ]]; then
  echo "Usage: scripts/new-worktree.sh <branch>" >&2
  exit 2
fi

# The main checkout is the first entry of `git worktree list`, wherever this is run from.
main="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
name="${branch//\//-}"
dir="$main/.claude/worktrees/$name"

if [[ -e "$dir" ]]; then
  echo "Already exists: $dir" >&2
  exit 1
fi

git -C "$main" fetch --quiet origin main
git -C "$main" worktree add --no-track -b "$branch" "$dir" origin/main

# Private, untracked files the session needs: the *.local.md notes and the Python venv.
for file in "$main"/*.local.md "$main/.venv"; do
  [[ -e "$file" ]] && ln -s "$file" "$dir/$(basename "$file")"
done

# Port 5000 is the owner's service and 5001 the main checkout's; worktrees take the lowest free port from 5002.
port=5002
while grep -qsx "MYHARNESS_PORT=$port" "$main"/.claude/worktrees/*/.worktree.env; do
  port=$((port + 1))
done
echo "MYHARNESS_PORT=$port" > "$dir/.worktree.env"

(cd "$dir" && npm ci --silent --no-audit --no-fund)

echo
echo "Worktree: $dir"
echo "Branch:   $branch (from origin/main)"
echo "Port:     $port  (run servers with: set -a; . ./.worktree.env; set +a)"
