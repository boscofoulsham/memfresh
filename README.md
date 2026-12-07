# memfresh

Check your coding agents' memory and instruction files (CLAUDE.md, AGENTS.md, Claude Code auto-memory, Cursor rules and friends) for stale facts, contradictions, duplicates and silent truncation, in one command.

**Want to try it?** Follow the [Quick start](#quick-start-about-3-minutes).

## Why

I run Claude Code and Codex on the same long-lived repo, and kept finding that one of them was following a convention we dropped months ago, or that the end of a memory file was never being loaded at all. Nobody can see either problem: the agent just behaves oddly. Other people have hit the same wall:

- [anthropics/claude-code#82056](https://github.com/anthropics/claude-code/issues/82056): "A session cannot determine whether its auto-memory index loaded whole, truncated, or not at all".
- [openai/codex#13386](https://github.com/openai/codex/issues/13386): "AGENTS.md is silently truncated and instructions near the end ignored".
- Hacker News, ["Writing a good Claude.md"](https://news.ycombinator.com/item?id=46098838) (748 points when I checked).

memfresh reads the files the same way the tools do, checks them against your repo and its git history, and tells you what is wrong and where. It does not call any model, send anything anywhere, or change your files.

## Real output

This is the output of `memfresh` on the demo project built by `examples/make-demo.sh` (invented data, fixed git history, so it is reproducible; a test checks that this block matches a real run):

```text
$ memfresh --root /tmp/memfresh-demo/repo --claude-memory-dir /tmp/memfresh-demo/memory --no-user
memfresh: checked 6 files (4 project, 2 user scope)

.cursor/rules/style.mdc
     5  warn   contradiction     conflicting indentation: spaces:2 (.cursor/rules/style.mdc:5) vs spaces:4 (AGENTS.md:5)
        fix: Decide which is right, then update every file to say the same thing (ideally keep it in one file and import it).
     6  warn   contradiction     always/never rule conflict: "never use semicolons" (.cursor/rules/style.mdc:6) vs "always use semicolons" (CLAUDE.md:17)
        fix: Keep one of the two rules and delete or reword the other.
AGENTS.md
     1  info   agents-not-loaded Claude Code reads CLAUDE.md instead of AGENTS.md when a CLAUDE.md exists in the working directory or above it, and none of them imports this file, so these instructions are not loaded by Claude Code
        fix: Add `@AGENTS.md` to a CLAUDE.md in the same directory (or one above), or set Claude Code's project-instructions mode to claude-md-and-agents-md.
     4  warn   contradiction     conflicting package manager: pnpm (AGENTS.md:4) vs npm (CLAUDE.md:6) (pnpm-lock.yaml is present, which is pnpm's lockfile)
        fix: Decide which is right, then update every file to say the same thing (ideally keep it in one file and import it).
     6  info   duplicate         "- Keep functions small and name them after what they do." also appears in CLAUDE.md:18
        fix: Keep it in one file and import or link it from the others (for example `@AGENTS.md` from CLAUDE.md).
CLAUDE.md
     1  info   stale-age         last changed 2025-02-03 (git); 12 commits have touched the 2 paths it references since
        fix: Re-read it against the code and update anything that has drifted.
     7  error  missing-script    `npm run lint:fix` refers to a script that is not in package.json
        fix: package.json has: lint. Use one of those or remove the line.
    11  warn   stale-reference   `src/legacy/auth.ts` was renamed to `src/auth/login.ts` in f49c6ea (2025-04-02)
        fix: Replace the reference with `src/auth/login.ts`.
    21  warn   contradiction     conflicting Node version: node 18 (CLAUDE.md:21) (engines.node >=20 in package.json)
        fix: Decide which is right, then update every file to say the same thing (ideally keep it in one file and import it).
claude-memory:MEMORY.md  [user scope]
   201  error  budget            MEMORY.md has 230 lines / 17.3 KiB; Claude Code loads only the first 200 lines or 25.0 KiB, whichever comes first, so lines 201-230 are never loaded (cut by the 200-line limit)
        fix: Move detail into topic files and keep MEMORY.md to one line per entry (https://code.claude.com/docs/en/memory#how-it-works).
services/billing/AGENTS.md
     1  info   agents-not-loaded Claude Code reads CLAUDE.md instead of AGENTS.md when a CLAUDE.md exists in the working directory or above it, and none of them imports this file, so these instructions are not loaded by Claude Code
        fix: Add `@AGENTS.md` to a CLAUDE.md in the same directory (or one above), or set Claude Code's project-instructions mode to claude-md-and-agents-md.
   316  warn   budget            34.6 KiB file exceeds Codex's 32.0 KiB project AGENTS.md limit (documented default) for sessions started in services/billing: Codex truncates it at 31.8 KiB, about line 316, so everything after that is never loaded
        fix: Shorten it, split instructions across nested directories, or raise project_doc_max_bytes in ~/.codex/config.toml.

12 findings: 2 errors, 6 warnings, 4 info
```

A demo with consistent files produces nothing (build it first with `bash examples/make-demo.sh /tmp/memfresh-demo-clean clean`):

```text
$ memfresh --root /tmp/memfresh-demo-clean/repo --no-user --ci
memfresh: checked 3 files (3 project, 0 user scope)

No findings.

0 findings: 0 errors, 0 warnings, 0 info
```

## Quick start (about 3 minutes)

You need: [Node.js](https://nodejs.org/) 22 or later and [git](https://git-scm.com/downloads). No API key, no account and no Claude Code needed. memfresh runs on your machine and makes no network calls.

### 1. Check your Node version

```sh
node --version
```

It should print `v22` or higher. If not, install the current LTS from [nodejs.org](https://nodejs.org/).

### 2. Get the code and install it

```sh
git clone https://github.com/boscofoulsham/memfresh.git
cd memfresh
npm install
npm install -g .
```

`npm install` fetches ESLint, which only the repo's own lint step uses. `npm install -g .` puts the `memfresh` command on your path. Check it:

```sh
memfresh --version
```

It should print `0.1.0`. No global installs allowed on your machine? Skip the last install command and run `node bin/memfresh.js` wherever this guide says `memfresh`.

### 3. Build the demo project

```sh
bash examples/make-demo.sh /tmp/memfresh-demo
```

This writes a small invented project with a few deliberate memory-file problems. It touches nothing outside `/tmp/memfresh-demo`.

### 4. Try it

```sh
memfresh --root /tmp/memfresh-demo/repo --claude-memory-dir /tmp/memfresh-demo/memory --no-user
```

The first lines of a real run:

```text
memfresh: checked 6 files (4 project, 2 user scope)

.cursor/rules/style.mdc
     5  warn   contradiction     conflicting indentation: spaces:2 (.cursor/rules/style.mdc:5) vs spaces:4 (AGENTS.md:5)
        fix: Decide which is right, then update every file to say the same thing (ideally keep it in one file and import it).
```

The last line should read `12 findings: 2 errors, 6 warnings, 4 info`. The full output is in [Real output](#real-output).

### 5. Run it on your own project

```sh
cd path/to/your-project
memfresh
```

It finds your `CLAUDE.md`, `AGENTS.md`, Cursor rules and Claude Code auto-memory, and reports problems with a suggested fix for each. Add `--no-user` to skip files in your home directory. It never changes your files. See [Usage](#usage) for every option and [Configuration](#configuration) to silence a finding.

### If something goes wrong

| What you see | Fix |
| --- | --- |
| `memfresh: command not found` | The global install did not reach your path. Run `node bin/memfresh.js` from the repo folder instead, or fix your npm global bin directory. |
| `EACCES` or a permissions error on `npm install -g .` | Run it with a user-owned npm prefix, or skip it and use `node bin/memfresh.js`. |
| Syntax or module errors on start | Your Node is older than 22. Run `node --version` and upgrade. |
| `/tmp/memfresh-demo/repo already exists; refusing to overwrite` | You built the demo before. Delete `/tmp/memfresh-demo` or pick another folder name. |
| `memfresh: error: unknown command "..."` | Commands are `check`, `list`, `snapshot`, `diff` and `init`. Run `memfresh --help`. |
| `memfresh: error: --root ... is not a directory` | The path after `--root` is wrong. Check it exists. |
| `No memory or instruction files found.` | You are in a folder with no `CLAUDE.md`, `AGENTS.md` or similar. `cd` into a project that has one. |

## Quickstart

The short version for people who know their way around npm. The steps above are the full walkthrough.

```sh
npm install -g memfresh
cd your-project
memfresh
```

memfresh is not on npm yet, so that command will not work until it is published. Until then, install from a checkout of this repo:

```sh
npm pack                          # writes memfresh-0.1.0.tgz
npm install -g ./memfresh-0.1.0.tgz
memfresh --help
```

git is optional but two checks (stale-reference, stale-age) and `diff` history need it. No other dependencies.

## Usage

```text
memfresh [check] [options]     check files and report findings (default)
memfresh list [options]        table of every memory/instruction file found
memfresh snapshot [options]    copy the files into .memfresh/snapshots/<timestamp>/
memfresh diff [options]        what changed in memory (git history or snapshots)
memfresh init --ci             write a GitHub Actions workflow
```

Every command takes `--help` and `--version`.

| Option | Applies to | Meaning |
| --- | --- | --- |
| `--root <dir>` | all | Project to check (default: the git top-level of the current directory, or the directory itself outside git). |
| `--user` / `--no-user` | check, list, snapshot, diff | Include or skip user scope. By default whatever exists is included and labelled `[user scope]`. |
| `--claude-memory-dir <dir>` | check, list, snapshot, diff | Claude Code auto-memory directory, overriding the derived path. An explicit directory is read even with `--no-user` (and reported as user scope). Also the escape hatch if the derivation is wrong on your machine (see Limits). |
| `--json` | check, list, snapshot, diff | Machine-readable output. `check --json` has `schemaVersion: 1` with `files`, `findings` (`id`, `severity`, `file`, `line`, `message`, `fix`, `related`), `summary` and `notes`. |
| `--ci` | check | Exit 1 if there are findings at or above `--fail-on` (default: errors only). |
| `--fail-on warn\|error` | check | Threshold for `--ci` (default `error`; giving it implies `--ci`). `warn` is the strict mode. Info findings never fail a build. |
| `--limit key=N\|off` | check, list | Override a load limit (see Configuration). Repeatable. |
| `--max-import-depth <n>` | all discovery | `@import` depth, default 4. |
| `--config <file>` | all discovery | JSON config; default `<root>/.memfresh.json` if present. |
| `--since <date\|snapshot>` | diff | `2026-11-01`, `"2 weeks ago"`, a snapshot name (or prefix including the time), or `latest`. Default: 30 days ago. |
| `--dry-run` | snapshot, init | Say what would be written and write nothing. |
| `--force` | init | Replace an existing workflow file. Without it memfresh refuses to overwrite. |

**Exit codes:** `0` fine (or findings without `--ci`); `1` findings at or above the threshold with `--ci`; `2` usage or runtime error (one-line message on stderr, no stack trace unless `MEMFRESH_DEBUG=1`).

Colour is used only when stdout is a terminal; `NO_COLOR` turns it off, `FORCE_COLOR` forces it. JSON is never coloured.

### What gets read

| File | Read by | Status |
| --- | --- | --- |
| `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md` (root and nested), `~/.claude/CLAUDE.md`, `.claude/rules/**/*.md`, `~/.claude/rules/` | Claude Code | Verified against the [Claude Code memory docs](https://code.claude.com/docs/en/memory) (fetched 3 Dec 2026). |
| `@path` imports inside the above and inside AGENTS.md | Claude Code | Verified (same page): relative to the importing file, code spans and fences skipped, four hops deep. The task spec said five; the docs say four, so four is the default and `--max-import-depth` changes it. |
| Auto-memory: `~/.claude/projects/<project>/memory/MEMORY.md` plus topic files | Claude Code | Location, index and load limit verified (same page). The `<project>` name is derived as the git root path with every non-alphanumeric character turned into `-` (the [sessions docs](https://code.claude.com/docs/en/sessions) give that rule for transcript directories). **Not checked against a real `~/.claude/projects` here: there is none on the build machine.** Also honoured: `autoMemoryDirectory` in settings, `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_PROJECT_DIR_NAME`. |
| `AGENTS.md` (root and nested) | Codex (and Claude Code when no CLAUDE.md exists) | Verified against the [Codex AGENTS.md guide](https://developers.openai.com/codex/guides/agents-md) (fetched 3 Dec 2026; it redirects to learn.chatgpt.com) and the Claude Code memory docs. |
| `~/.codex/AGENTS.md` | Codex only | Codex's global file. Claude Code reads AGENTS.md only in the working directory and the directories above it, so it does not read this one. `CODEX_HOME` is honoured. |
| `AGENTS.override.md` (root and nested) | Codex only | Codex prefers it over AGENTS.md in the same directory. Claude Code's memory docs list it as not read. An empty override still wins, so it hides AGENTS.md. |
| `.claude/AGENTS.md` | Claude Code (when no CLAUDE.md exists) | Not part of the Codex chain or budget: Codex reads AGENTS files from the project root down to the directory it starts in, and nobody starts it in `.claude/`. |
| `~/.codex/memories/*.md` and `*.txt` | Codex memories | The format is not covered by the page I could read, so these are listed and scanned for secrets only. Database files there are ignored. |
| `.cursor/rules/**/*.mdc` (`description`, `globs`, `alwaysApply`), `.cursorrules` | Cursor | **Unverified against Cursor's own docs** (see Limits). |
| `GEMINI.md`, `.github/copilot-instructions.md`, `.windsurfrules`, `.clinerules` (file or directory) | Gemini CLI, Copilot, Windsurf, Cline | File names taken from the project spec, **not re-checked against each vendor's docs**. Only the checks that need no tool-specific knowledge apply. |

### Checks

| id | severity | what it finds |
| --- | --- | --- |
| `missing-path` | warn | A backticked or obvious relative path (or link target) that does not exist. Also `globs`/`paths` frontmatter that matches no file. |
| `stale-reference` | warn (info for history notes) | A missing path that git history shows was deleted or renamed, with the commit and the new path when it was renamed (files and directories, followed through repeated renames). |
| `missing-script` | error / warn / info | `npm run X` / `pnpm run X` / `bun run X` where X is not in package.json (nearest package.json, root, `cd dir &&`, and workspace packages), `make X` with no such target in a Makefile memfresh can read completely (pattern and catch-all rules and includes are honoured), `just X` with no such recipe: error. Script names are taken whole, so `pnpm test:unit` and `pnpm test-ci` are looked up as `test:unit` and `test-ci`, not as `test`. `make X` with no Makefile at all, or `just X` with no justfile: warn. Bare `pnpm X` / `yarn X` / `yarn run X` that could be a dependency binary (a name with a colon is treated as a script name, not a binary, so `pnpm test:integration` is an error), or a script that exists only in another package.json: info. |
| `contradiction` | warn (info across user and project scope) | Package manager (also against the lockfile and `packageManager`), test runner, indentation (also against Prettier `useTabs`, Biome `indentStyle` and `indent_style` in the `[*]` section of `.editorconfig`, for rules that name no language or file kind), quote style, formatter (also against what is configured), Node and Python versions (also against `.nvmrc`, `engines`, `.tool-versions`, `pyproject.toml`), and `always X` against `never X`. Both locations are reported. |
| `duplicate` | info | The same instruction (normalised, similarity 0.9 or more) in different files. |
| `budget` | error / warn / info | Parts of files the owning tool will not load. See below. |
| `secret-like` | error / warn | Provider-prefixed API keys and tokens and private key blocks are errors. Looser shapes (JWTs, URL passwords, `password = ...` assignments) are warnings, and local development hosts (`localhost`, `db`, `*.local` and similar) and `user:user@` URLs are skipped. Always masked in output. |
| `broken-import` | error / warn / info | `@path` that does not resolve (error when written as an explicit path or at the start of a line, warn when it could be prose such as `@types/node`), deeper than the limit (warn), or loops (info). Imports that resolve outside the project are not read (info). |
| `agents-not-loaded` | info (warn for override) | AGENTS.md beside a CLAUDE.md that does not import it (Claude Code reads CLAUDE.md instead, per its docs), or AGENTS.md shadowed by AGENTS.override.md (Codex reads one file per directory). |
| `internal-error` | info | A check threw on this file (a memfresh bug). The rest of the report is unaffected; `--debug` shows the stack. |
| `stale-age` | info | A memory file untouched for 90+ days while 10+ commits have changed the files it references. Uses the git commit date for tracked files and the file's mtime for untracked ones. |

**Budget limits, each with its source.** Defaults appear only where I could cite them:

| key | default | source |
| --- | --- | --- |
| `claude.memory.lines` | 200 | MEMORY.md: "the first 200 lines or 25KB ... whichever comes first" ([docs](https://code.claude.com/docs/en/memory#how-it-works)) |
| `claude.memory.bytes` | 25 KiB | same sentence; the page says "25KB" without defining it, so I use the larger reading (25,600 bytes) rather than claim truncation that might not happen |
| `claude.file.bytes` | 4 MiB | "Claude Code skips a file over 4 MiB and loads none of it" (same page) |
| `claude.file.recommended-lines` | 200 | "target under 200 lines per CLAUDE.md file". A recommendation, reported as info only |
| `claude.ondemand.chars` | 40,000 | on-demand files (subdirectory CLAUDE.md, path-scoped rules) are cut to the start; 40,000 characters in 200K-context sessions, more on 1M-context models. Info only |
| `codex.agents.bytes` | 32 KiB | `project_doc_max_bytes` default, combined size of the project AGENTS.md files from the root down ([guide](https://developers.openai.com/codex/guides/agents-md)); the global `~/.codex/AGENTS.md` is not part of this budget. `project_doc_max_bytes` in `~/.codex/config.toml` is read and overrides it |
| `cursor.rule.lines`, `file.lines`, `file.bytes` | none | unverified or generic; opt in with `--limit` |

For MEMORY.md the finding gives the first line that is never loaded. For Codex, following its open-source loader rather than the guide, files are read in order until the budget is spent: the file that crosses the limit is truncated at the remaining bytes (a warning, with the line), and any later file gets nothing (an error). Separators between files are not counted.

### Other commands

- `memfresh list` prints every file found, who reads it, scope, bytes, lines, last modified (git commit date when tracked, else mtime) and whether it is over a known limit.
- `memfresh snapshot` copies every discovered file, user scope and auto-memory included, into `.memfresh/snapshots/<timestamp>/files/` with a `manifest.json` (sha256, sizes, mtimes). `.memfresh/` carries its own `.gitignore` containing `*`. A snapshot never touches an earlier one. `--dry-run` lists what it would write.
- `memfresh diff` shows unified diffs grouped by file. Tracked files use git history since `--since` (each commit listed; commits that look agent-authored, by author name, email or a `Co-Authored-By` / "Generated with" trailer, are marked and their added lines counted) plus uncommitted changes. Untracked files, such as auto-memory, are compared with a snapshot, so run `memfresh snapshot` now to have a baseline for later.
- `memfresh init --ci` writes `.github/workflows/memfresh.yml` running `npx --yes memfresh@<version> check --ci --no-user --fail-on error` with full git history, so it fails only on near-certain problems (see Severity policy). The version is pinned to the one you ran; memfresh is not published to npm yet, so until it is, edit the step to install from wherever you host it. It refuses to overwrite an existing file unless you pass `--force`; `--dry-run` prints it.

## Configuration

Everything has a default. Optionally put a `.memfresh.json` in the project root (or pass `--config`):

```json
{
  "staleDays": 90,
  "staleCommits": 10,
  "duplicateThreshold": 0.9,
  "ignore": ["missing-path:legacy-notes/", "duplicate"],
  "limits": { "codex.agents.bytes": 65536, "file.lines": 400 }
}
```

- `ignore` entries are a check id, or `id:path` where `path` is a substring of the file path or a path glob (anything with `*`, `?`, `[` or `{`; a pattern without a slash matches at any depth), for example `"missing-path:docs/**"` or `"contradiction:**/CLAUDE.md"`. `*` as the id matches every check. A path rule applies to either location of a two-location finding. An unknown check id in `ignore` is an error that lists the valid ids; an unknown id in a comment directive is reported as a note (directives inside code fences are examples and are ignored).
- `limits` take the same keys as `--limit` (`off` disables one). Unknown keys are an error rather than silently ignored.
- Silence one line in a file with `<!-- memfresh-ignore -->` on it. A comment that stands alone on its line also covers the line below it, and `<!-- memfresh-ignore-next-line -->` always does. Add check ids to limit it (`<!-- memfresh-ignore missing-path, duplicate -->`).
- Silence a whole file with `<!-- memfresh-ignore-file -->`, or `<!-- memfresh-ignore-file contradiction -->` for chosen checks.
- A comment on either side of a two-location finding (a contradiction, a duplicate) silences it.

### Severity policy

`error` is reserved for near-certain problems: a missing `npm run` script, a missing `make` target in a Makefile memfresh could parse completely, a missing `just` recipe, an `@import` written as an explicit path (or at the start of a line) that does not exist, a MEMORY.md that Claude Code truncates (or a file over its 4 MiB limit), a later Codex AGENTS.md that gets no budget, and provider-prefixed secrets and private keys. Everything that depends on reading English is `warn` or `info`: contradictions, path mentions in prose (including a path that git history shows was deleted or renamed, because the line may be a note about that very rename: `stale-reference` is a warning), duplicates and scoping. `--ci` fails on errors only; use `--fail-on warn` if you want warnings to fail too.

A line that already names the rename target ("renamed from `x`") is skipped entirely: there is nothing to report. A line that otherwise reads as history (moved, renamed, migrated, formerly, previously, used to, was, were, split, merged, old, older, legacy, dropped, retired, gone, deleted, became, superseded, "in favour of", or a year after in, until, before, during, by, as of or up to) is downgraded to `info` for a stale or missing path rather than reported as a live reference. An "exists in N other packages" match (a monorepo conversion) is checked first and also gives `info`.

## Measured false-positive rate and recall

Six corpora of realistic, correct projects, all invented. They were written by me (two sets) and by four independent reviewers; the reviewers' files were used to find and fix false positives, so these numbers are a measure of the fixes, not of unseen repositories. Run with `memfresh --no-user` through the real CLI:

| corpus | projects | errors | warnings | info |
| --- | --- | --- | --- | --- |
| mine, round 1 (pnpm, Sphinx, Rust, Go, Rails, Next.js, Django, Gradle, Bun, Laravel, Docusaurus, multi-tool, Phoenix, .NET, SvelteKit) | 15 | 0 | 0 | 1 |
| mine, round 3 (Nx, Bazel, Unity C#, Flutter/Dart, Swift package, Haskell stack, Julia, R package, Ruby gem, Zig), written before running the tool and not adjusted | 10 | 0 | 0 | 0 |
| reviewer 2 | 18 | 0 | 0 | 3 |
| reviewer 3 | 16 | 0 | 0 | 3 |
| reviewer 4 (Nuxt, Angular, NestJS, Hugo, Bevy, Home Assistant, VS Code extension and others) | 20 | 0 | 0 | 6 |
| reviewer 5 (Hono, tRPC, Zed, Airflow, dbt, Helm, Bazel and others, with auto-memory) | 18 | 0 | 0 | 13 |
| **all** | **97** | **0** | **0** | **26** |

Recall on planted problems: **23 of 23** in the round-3 reviewer's set, **20 of 20** in the round-4 reviewer's set and **20 of 20** in the round-5 reviewer's set, all at warn or error. In round 4 the first run of that set, before the round-4 fixes, found 16 of 20: the misses were number words ("Two-space indentation"), a Karma/Jasmine versus Jest clash, a backticked path wrongly scoping a version line, and an always/never rule with a trailing "for screens"; a fifth, the verb "go" in a heading being read as the Go language, surfaced while fixing them. All five are fixed, so the 20 of 20 is again a measure of the fixes, not of unseen repositories. The round-5 set first scored 14 of 20 (70%). One miss was a real bug (`pnpm test:unit` read as `pnpm test`, so a missing `test:integration` was never reported); the rest were wording: "Prettier: tabs, single quotes", "gofmt (tabs)", "Unit tests use Vitest" against "Tests use Jest", the verb "touch", and "Always use Gson for JSON parsing" against "Never use Gson". All are fixed, so again the 20 of 20 measures the fixes. Expect lower recall on problems phrased in ways nobody has planted yet: the contradiction detectors only see wording they know. Two of the planted-set extras in round 3 are real: warnings for topic files linked from an over-long MEMORY.md that do not exist.

The test suite re-runs all six corpora and the planted sets on every `npm test` (`test/corpus*.test.js`).

## How it works

memfresh finds the files (table above), parses each into lines with fenced code and frontmatter marked, and follows `@imports`. Each check works on those lines. Reference checks only trust what is strongly path-like or command-like and skip lines that talk about examples, creation, output, negation or "never". Contradiction detectors extract claims ("use pnpm", "2 spaces", "Node 18") and only compare claims that share a directory group, rule scope (`globs`/`paths`) and qualifier (language, "frontend", a path in backticks). Git history is read with a few `git log` calls; nothing is written except by `snapshot` and `init`, and no network access is ever made.

## Limits

I would rather you knew these than found them out.

- **Cursor's format is unverified.** `cursor.com/docs/rules` redirected, from this machine, to another product's documentation page, so I could not confirm Cursor's rule format. `.cursor/rules/**/*.mdc` with `description`/`globs`/`alwaysApply` comes from the task spec. I do not apply any Cursor size limit by default.
- **GEMINI.md, Copilot, Windsurf and Cline files** are discovered by name only; I did not verify their loading rules, so they get no budget checks.
- **Auto-memory path derivation is unverified on a real install.** It follows the docs; if your directory is elsewhere use `--claude-memory-dir`. Names over 200 characters carry a hash I cannot compute, so memfresh looks for a directory with the same 200-character prefix.
- **Rule globs** (`paths:` in `.claude/rules`, `globs:` in Cursor rules) are matched with a small glob engine: `*`, `**`, `?`, `[abc]`, `[!abc]`, nested `{a,b}` braces (so `src/**/*.{ts,tsx}` works), a leading `/` to anchor at the rule's base directory, a trailing `/`, and `!` exclusions; commas split a list only outside braces. A pattern without a slash matches at any depth. Claude Code's behaviour is from its memory docs; Cursor's is assumed to be the same and is unverified.
- **Scoped rules are not compared with general ones.** A line that names a file kind (`Makefile`, YAML, SQL), a language, a package (`pnpm -F @acme/worker test`, "the worker uses ...") or a path is scoped, and only conflicts with another line scoped the same way.
- **Internal errors do not stop the run.** If a check throws on a file, that file gets an `internal-error` info finding, the check is re-run without it, and the rest of the report is produced. `--debug` (or `MEMFRESH_DEBUG=1`) prints the stack trace to stderr.
- **Codex config:** `project_doc_max_bytes` is read from the top level of `~/.codex/config.toml` only (not from profile tables); a project-level `.codex/config.toml` is not read.
- **Scoping trades recall for precision.** A rule under a heading that names a language, package or path (when the file has at least two such headings), a Cursor rule without globs that is not always-on, and anything that names a file kind or package is only compared with rules scoped the same way. A real conflict between a scoped and a general rule is therefore not reported.
- **Build output is decided by `.gitignore`** when git is available; without git, `dist/`, `build/`, `out/`, `target/`, `vendor/` and `coverage/` are skipped only at the root or beside a project manifest. Nested git repositories and worktrees are not entered.
- **A Makefile target named by a variable** (`$(LOCALBIN):`) is ignored; `$(eval ...)`, `$(foreach ...)` and `include` still stop memfresh from checking `make` targets, because they can define any name.
- **Heuristics produce false positives and misses.** Claims are matched with regular expressions, not understanding. "Use Node 18 for the legacy service" in a general file may be flagged against `.nvmrc`; a contradiction phrased in a way I did not anticipate is missed. Contradictions between a root file and a nested one are deliberately not reported (nested files usually override). User scope versus project scope is reported as info only. Use the ignore comments for the odd false positive.
- **Paths:** only prose and code spans are scanned for paths, not fenced blocks (they are usually sample output). Paths whose first directory is unknown are skipped, so `acme/widgets` is not mistaken for a missing path, but a typo in such a path is not caught. Lines containing "e.g.", "i.e.", "for instance", "such as", "example", "sample", "placeholder", "create", "generate", "output to/in/into", "writes to", "saves to", "mkdir", "touch" followed by a path, "gitignored", "ignore", "never", "don't", "do not", "avoid", "instead of", "deprecated", "removed", "no longer" and "replaced" are skipped. A mention such as `.test.ts` or `.module.css` (a file suffix) is not a path, `YYYY-MM-DD-slug.md`-style placeholders are skipped, and a bare `tests/` that exists somewhere below the root is accepted.
- **Scripts:** `pnpm X` and `yarn X` treat anything that is not a known built-in command as a script name; a plugin command I do not know could be flagged. Repos with no package.json, Makefile or justfile cannot be verified for those tools (a `make X` with no Makefile at all is reported).
- **missing-command** (binaries such as `uv run`, `poetry run`) is not implemented; I could not make it precise enough.
- **git:** `stale-reference` reads at most the last 20,000 commits and needs history; shallow clones (many CI checkouts) see less, so use `fetch-depth: 0`. Rename detection is git's own 50% similarity rule. `stale-age` is informational: commit dates in a fresh clone are real, but mtimes of untracked files are whatever the filesystem says.
- **Dependency binaries.** `pnpm eslint`, `yarn tsc`, `bunx vitest` and similar run binaries, not scripts. memfresh checks `node_modules/.bin`, `dependencies` and `devDependencies` and reports unknowns as info, never as an error.
- **Monorepo paths.** A path that does not exist at the root is also tried relative to the directory named in the nearest heading or earlier on the line, and a unique match elsewhere in the repo is reported as info, not a warning.
- **Imports outside the project** (for example `~/` files in a project file) are not followed, so their content is not checked.
- **Git worktrees** share one auto-memory directory (per the docs); memfresh looks for it under the main worktree's path too.
- **Claude Code defaults can be changed by the user** (for example reading both CLAUDE.md and AGENTS.md); `agents-not-loaded` assumes the documented default and is info for that reason.
- **Codex `fallback filenames` and per-session working directories** are not modelled; the chain is computed for a session started in each directory that has an AGENTS file.
- **Windows** is untested (paths are normalised to forward slashes, but I could not run it).
- Everything described here was run on Linux with Node 22. CI also runs Node 24.

## Contributing

```sh
git clone https://github.com/boscofoulsham/memfresh && cd memfresh
npm install        # dev dependency: eslint only
npm run lint
npm test           # node --test, no network needed (needs git and bash)
npm run coverage
```

Tests build their fixtures in temporary directories, including scripted git repos. The CLI end-to-end tests run the real binary against `examples/make-demo.sh` output, and one test checks that the Real output block in this README matches a real run, so update both together.

## License

MIT. Copyright (c) 2026 Bosco Foulsham.
