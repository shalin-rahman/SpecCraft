#!/usr/bin/env bash
# Prepare a throwaway copy of the membership fixture for the README demo.
# Usage: source scripts/demo/setup.sh   (run from the repository root)
set -e
SPECCRAFT_REPO="$(pwd)"
DEMO_DIR="$(mktemp -d)/membership-app"
mkdir -p "$DEMO_DIR"
cp -r "$SPECCRAFT_REPO/test/fixtures/membership-app/." "$DEMO_DIR/"
rm -f "$DEMO_DIR/expected.json"
cd "$DEMO_DIR"
git init -q
git add -A
git -c user.name=demo -c user.email=demo@example.invalid commit -qm "demo fixture"
speccraft() { node "$SPECCRAFT_REPO/bin/speccraft.js" "$@"; }
export -f speccraft 2>/dev/null || true
