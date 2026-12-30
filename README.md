# handoff-skills

[![CI](https://github.com/FuningnaKing/handoff-skills/actions/workflows/ci.yml/badge.svg)](https://github.com/FuningnaKing/handoff-skills/actions/workflows/ci.yml)

Save a coding session as a Markdown file with **`/handoff`**. Attach it in another chat, or run **`/pickup`** in the same workspace to see what changed and where to resume. The skills use a local Node.js CLI with no package dependencies.

[中文文档](./README.zh-CN.md)

```text
Claude Code     /handoff auth-fix
                Saved .handoff/auth-fix.md
                Check passed · ~650 tokens

Codex           /pickup auth-fix
                DRIFTED — src/auth.js changed since the handoff
                Review the edit before continuing
```

## Install from source

With Node.js 18+ in this checkout, preview the destinations and install the skills.

```bash
node bin/handoff-skills.mjs install --global --dry-run
node bin/handoff-skills.mjs install --global
```

The installer includes `.agents` and detected agent directories by default. Use `--targets claude,codex` to choose specific targets, or omit `--global` and pass `--dir <project>` for a project install. Each skill includes its own `scripts/handoff.mjs`.

To use the short `handoff-skills` command below, run `npm link` from this checkout. Alternatively, replace `handoff-skills` with `node /path/to/handoff-skills/bin/handoff-skills.mjs`. Run workspace commands in the project you want to hand off.

## Switch agents

Ask for `/handoff auth-fix`. The agent writes and checks `.handoff/auth-fix.md`, then returns a file link or full path. By default, the note stays off the chat and clipboard and nothing is uploaded. Use a different slot for each parallel task.

- **Another client, such as Gemini.** Attach just the reviewed `auth-fix.md` file and ask the agent to resume from it. Keep `.meta/` and `history/` local. The attachment alone cannot verify workspace changes.
- **Same workspace.** Ask for `/pickup auth-fix`. Without a name, a single slot is selected automatically. With multiple slots, choose a name or number.
- **Plain text.** Ask to see the note in chat or run `handoff-skills read auth-fix --plain`. To write to the system clipboard, run `handoff-skills copy auth-fix --plain`.

The skills run on request. If the previous session is unavailable, run `handoff-skills snap rescue`. It captures workspace facts without a model call. Fill in the missing task context before sharing.

## CLI

```bash
handoff-skills doctor                        # Show detected agents and skill paths
handoff-skills snap auth-fix                 # Save a local snapshot and note template
handoff-skills list                          # List active slots
handoff-skills verify auth-fix               # Compare against the saved workspace
handoff-skills check auth-fix                # Audit secrets, sections and token budget
handoff-skills check auth-fix --fix          # Mask detected secrets in place
handoff-skills read auth-fix                 # Print redacted Markdown
handoff-skills read auth-fix --plain         # Preview the plain-text copy block
handoff-skills copy auth-fix --plain         # Write chat text to the clipboard
handoff-skills done auth-fix                 # Archive the note and remove the active slot
handoff-skills uninstall --global --targets codex
```

### Verification

| Status | Meaning |
| --- | --- |
| `CLEAN` | No change detected in the checked scope. |
| `DRIFTED` | At least one change confirmed. Additional gaps may still be listed. |
| `PARTIAL` | No confirmed change, but coverage is incomplete. Inspect the reported paths or limits. |
| `NO_META` | No readable baseline. Check the workspace directly. |

In Git, the CLI compares branch, HEAD and status, and fingerprints up to 200 dirty files. Outside Git it scans up to 500 files through six directory levels, skipping directories such as `node_modules` and `dist`. It uses truncated SHA-256 fingerprints for files up to 2 MiB. Legacy snapshots and unreadable files may limit verification.

`check --fix` preserves the baseline. Only after reviewing changes, run `handoff-skills check auth-fix --refresh-meta` to accept the current workspace as the new baseline.

### Local data and sharing

- Notes live in `.handoff/<slot>.md`. Updates back up the previous Markdown in `.handoff/history/`. Metadata in `.handoff/.meta/` includes local paths and fingerprints. In Git the CLI tries to exclude `.handoff/` via `.git/info/exclude` without changing `.gitignore`.
- The redactor recognizes common keys, tokens, passwords, connection strings and private key blocks. Review the result before sharing. Keep sensitive data out of names, paths and logs. Older backups can still contain the original text.
- Only `copy` or an explicit `--copy` on `snap` or `check` requests clipboard access. A failed secret check blocks copying. Clipboard errors return exit code 1 and leave the saved note in place.
- `read` and `copy` mask detected credentials without editing the note. Add `--plain` to either to simplify Markdown for chat. For files containing a complete handoff escaped by a chat editor, this mode also attempts to undo one layer of escaping.

## Skill locations

| Target | Global | Project |
| --- | --- | --- |
| `agents` (universal) | `~/.agents/skills/` | `.agents/skills/` |
| `claude` | `~/.claude/skills/` | `.claude/skills/` |
| `codex` | `~/.codex/skills/` | `.codex/skills/` |
| `antigravity` | `~/.gemini/config/skills/` | `.agent/skills/` |
| `cursor` | `~/.cursor/skills/` | `.cursor/skills/` |
| `copilot` | `~/.copilot/skills/` | `.github/skills/` |

## License

[MIT](./LICENSE)
