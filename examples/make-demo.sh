#!/usr/bin/env bash
# Build the demo projects used by the README and the tests. Invented data only.
#
#   examples/make-demo.sh <target-dir> [dirty|clean]
#
# dirty (default): <target-dir>/repo is a small project whose memory files contain the problems
#                  memfresh looks for, with real (fixed-date) git history so a rename is detectable;
#                  <target-dir>/memory is a fake Claude Code auto-memory directory with an
#                  over-long MEMORY.md.
# clean:           <target-dir>/repo has consistent memory files and should produce zero findings.
#
# Writes only inside <target-dir>, which must not already contain a "repo" directory.
set -euo pipefail

case "${1:-}" in
  -h|--help)
    sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
esac

target="${1:-}"
kind="${2:-dirty}"
if [ -z "$target" ] || { [ "$kind" != dirty ] && [ "$kind" != clean ]; }; then
  echo "usage: $0 <target-dir> [dirty|clean]" >&2
  exit 2
fi
mkdir -p "$target"
if [ -e "$target/repo" ]; then
  echo "$target/repo already exists; refusing to overwrite" >&2
  exit 2
fi
target="$(cd "$target" && pwd)"
repo="$target/repo"
mkdir -p "$repo"
cd "$repo"

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME="Demo Author" GIT_AUTHOR_EMAIL="demo@example.invalid"
export GIT_COMMITTER_NAME="Demo Author" GIT_COMMITTER_EMAIL="demo@example.invalid"
git init -q -b main
git config commit.gpgsign false

commit() { # commit <iso-date> <message>
  git add -A
  GIT_AUTHOR_DATE="$1" GIT_COMMITTER_DATE="$1" git commit -q -m "$2"
}

if [ "$kind" = clean ]; then
  mkdir -p src .cursor/rules
  cat > package.json <<'JSON'
{
  "name": "tidy-widgets",
  "version": "1.0.0",
  "private": true,
  "engines": { "node": ">=22" },
  "scripts": { "build": "node build.js", "test": "node --test", "lint": "eslint ." }
}
JSON
  echo '{"lockfileVersion": 3}' > package-lock.json
  echo 22 > .nvmrc
  echo 'console.log("tidy");' > src/index.js
  printf 'node_modules/\n' > .gitignore
  commit 2026-09-01T10:00:00Z "initial project"
  cat > AGENTS.md <<'MD'
# Agent guide

- Install dependencies with `npm install`.
- Run the tests with `npm test` and the linter with `npm run lint`.
- The entry point is `src/index.js`.
- Use 2 spaces for indentation.
- Target Node 22.
MD
  cat > CLAUDE.md <<'MD'
@AGENTS.md

## Claude-specific
- Prefer small, reviewable diffs over sweeping rewrites.
MD
  cat > .cursor/rules/style.mdc <<'MD'
---
description: Import ordering
alwaysApply: true
---
- Keep imports sorted alphabetically within each group.
MD
  commit 2026-09-05T10:00:00Z "add agent instructions"
  echo "Built clean demo at $repo"
  exit 0
fi

mkdir -p src/legacy src/api docs .cursor/rules services/billing "$target/memory"
cat > package.json <<'JSON'
{
  "name": "acme-widgets",
  "version": "2.3.0",
  "private": true,
  "engines": { "node": ">=20" },
  "scripts": { "build": "node build.js", "dev": "node src/api/server.ts", "test": "node --test", "lint": "eslint ." }
}
JSON
printf 'lockfileVersion: 9.0\n' > pnpm-lock.yaml
echo 20 > .nvmrc
printf 'node_modules/\ndist/\n' > .gitignore
cat > src/legacy/auth.ts <<'TS'
// Session handling for the widget API.
export function signIn(user: string): string {
  return `session-for-${user}`;
}
export function signOut(session: string): void {
  void session;
}
TS
echo 'export const port = 3000;' > src/api/server.ts
printf '# Contributing\n\nOpen a pull request against main.\n' > docs/CONTRIBUTING.md
commit 2025-01-10T09:00:00Z "initial project"

cat > CLAUDE.md <<'MD'
# Acme Widgets

Instructions for Claude Code.

## Setup
- Install dependencies with `npm install`.
- Run the linter and fix issues with `npm run lint:fix` before committing.
- Run the tests with `npm test`.

## Layout
- Authentication lives in `src/legacy/auth.ts`.
- The HTTP server is in `src/api/server.ts`.
- Contributor docs are in `docs/CONTRIBUTING.md`.

## Style
- Use 2 spaces for indentation.
- Always use semicolons.
- Keep functions small and name them after what they do.

## Runtime
- The service targets Node 18.
MD
commit 2025-02-03T09:00:00Z "add CLAUDE.md"

cat > AGENTS.md <<'MD'
# Agent guide

## Setup
- Install dependencies with `pnpm install`.
- Use 4 spaces for indentation.
- Keep functions small and name them after what they do.
MD
cat > .cursor/rules/style.mdc <<'MD'
---
description: Code style
alwaysApply: true
---
- Use 2 spaces for indentation.
- Never use semicolons.
MD
{
  echo '# Billing service notes'
  echo
  for i in $(seq 1 340); do
    echo "- Reference note $i: the ledger exporter for batch $i groups records in sets of $i and retries twice."
  done
} > services/billing/AGENTS.md
commit 2025-03-05T09:00:00Z "add AGENTS.md, Cursor rule and billing notes"

mkdir -p src/auth
git mv src/legacy/auth.ts src/auth/login.ts
printf '// Session handling for the widget API.\nexport function signIn(user: string): string {\n  return `session-for-${user}`;\n}\nexport function signOut(session: string): void {\n  void session;\n}\nexport const sessionTtl = 3600;\n' > src/auth/login.ts
commit 2025-04-02T09:00:00Z "move auth into src/auth"

for n in $(seq 1 12); do
  m=$(printf '%02d' $(( (n + 3) % 12 + 1 )))
  y=$(( 2025 + (n + 3) / 12 ))
  echo "export const port = $((3000 + n));" > src/api/server.ts
  commit "$y-$m-15T09:00:00Z" "tune server settings ($n)"
done

{
  for i in $(seq 1 230); do
    echo "- Habit $i: remember to check the widget cache before rebuilding output $i."
  done
} > "$target/memory/MEMORY.md"
cat > "$target/memory/build-notes.md" <<'MD'
# Build notes

- The server entry point is `src/api/server.ts`.
- Docs live in `docs/`.
MD
echo "Built dirty demo at $repo (auto-memory dir: $target/memory)"
