# handoff-skills

[![CI](https://github.com/FuningnaKing/handoff-skills/actions/workflows/ci.yml/badge.svg)](https://github.com/FuningnaKing/handoff-skills/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/handoff-skills?color=cb3837)](https://www.npmjs.com/package/handoff-skills)
![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-3c873a)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-006b54)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

Start a new chat or switch coding agents without explaining your task all over again. Once installed, send two messages in **your coding app’s chat**.

1. **Current chat** → “Save a handoff for this task.” The agent writes your goal, progress, instructions, pitfalls and next steps to a file and gives you a link or path.
2. **New chat, same project** → “Please continue from the handoff.” The next agent checks for project changes and reviews which instructions and fixes still apply. If you have several tasks, name the one you want.

**[Download Release](https://github.com/FuningnaKing/handoff-skills/releases/latest)** · **[npm](https://www.npmjs.com/package/handoff-skills)** · [Why handoff-skills?](#why-handoff-skills) · [Try it](#try-your-first-handoff) · [Out of quota?](#troubleshooting) · [Uninstall](#uninstall) · [中文新手指南](./README.zh-CN.md)

## Why handoff-skills?

Each skill includes a zero-dependency Node.js script (about `90 KiB`) that checks handoffs and recovers local chats.

- **Keep your instructions in scope** — The note records relevant preferences, constraints and acceptance criteria, including when they apply. Your latest request takes precedence. A one-time approval to publish expires with that action.
- **Remember what went wrong** — The note records triggers, symptoms, fixes and how to verify them, even for resolved issues that could recur. It flags temporary workarounds and lists failed approaches separately with reasons.
- **Zero-quota local chat recovery (`recover`)** — Hit a chat limit before saving? Locally browse, preview and confirm recent **Claude Code** or **Codex** sessions for the current project without calling a model (or run `snap rescue` for a file-only snapshot).
- **SHA-256 drift verification** — `/pickup` verifies branch, `HEAD`, dirty status and file fingerprints (`CLEAN` / `DRIFTED` / `PARTIAL`) across both Git and non-Git workspaces before the next agent edits code.
- **Secret redaction & opt-in clipboard** — Masks API keys, `Bearer`/`Basic`/`Token`/`ApiKey`/`Digest` credentials, `npm_`/`hf_` tokens, URI passwords (including `@`), `.env` secrets and PEM blocks. It blocks unsafe `check --copy` requests and leaves your clipboard untouched by default.
- **Multi-slot isolation & local history** — Keep parallel tasks in separate `.handoff/<slot>.md` files with automatic backups in `.handoff/history/` and local `.git/info/exclude` entries.
- **6-client setup with safe rollback** — Windows graphical install/uninstall wizard (`install.cmd` / `uninstall.cmd`) with automatic backups and file-lock rollback, plus CLI setup for Claude Code, Codex, Antigravity, Cursor, GitHub Copilot and OpenCode (`.agents`).

<p align="center">
  <img src="./docs/installer-en.png" alt="handoff-skills Windows setup wizard" width="460">
</p>

## First install

Open a coding app that supports local skills, such as Codex or Claude Code, at least once so the installer can find it. **Receiving a note in a web chat?** Skip to [sharing a file](#share-a-file-with-a-web-chat). The recipient needs no installation.

**Fastest install (one command — macOS, Linux, or Windows terminal)**

Requires [Node.js 18+](https://nodejs.org/en/download). Run this in any terminal to install or update the shared folder and all detected apps (append `--targets codex` for Codex alone, or `--dry-run` to preview):

```bash
npx handoff-skills install --global
```

**Or install from the ZIP (recommended for Windows GUI setup, no `npm` required)**

1. **Install [Node.js LTS](https://nodejs.org/en/download)** using the default options. Skip this if you already have Node.js 18 or later.
2. **[Download the Release ZIP](https://github.com/FuningnaKing/handoff-skills/releases/latest)** and extract the whole archive. Open the folder containing `install.cmd`, `bin` and `START-HERE.html` (an offline guide in Chinese).
3. **Install the skills** for your system below. No Git or `npm install` required.

**Windows**

1. Double-click **`install.cmd`** (it may appear as `install`) to open setup.
2. **Choose the apps to install or update.** The header shows the package version. Each row shows the installed version when known and the available action. For Codex alone, click **Clear**, then check **OpenAI Codex**.
3. **You can update in place without uninstalling.** Select edited copies, partial installations and the shared folder manually. **Repair** fills in missing files without replacing existing files or creating a backup. **Overwrite** replaces bundled files and leaves files you added in place.
4. Leave **Back up original files before updating or overwriting** checked to save the originals. If setup created a backup, copy the path on the completion screen before clicking **Done**. Fresh installs and identical reinstalls need no backup.

Select the shared folder for OpenCode. Unchecking a location leaves its skills in place. Versions v0.1.0 and v0.1.1 shipped identical skill files, as did v0.1.2 and v0.1.3. Setup shows a version range for each pair.

**macOS / Linux (or manual Windows install)**

Open a terminal in the extracted folder. On macOS, right-click the folder in Finder → Services → New Terminal at Folder. On Windows, type `cmd` in the folder address bar and press Enter. Paste this line and press Enter.

```bash
node bin/handoff-skills.mjs install --global
```

This command installs or updates the shared folder and all detected apps, including locally edited copies. For Codex alone, append `--targets codex`. Add `--dry-run` to preview changes.

**Restore original files.** By default, setup saves the existing bundled files under `.handoff-skills-backups/` in your home directory (the project root for local installs). Open the backup path shown by setup or the terminal, then open the app’s subfolder such as `codex/`. Merge the backed-up `handoff` and `pickup` folders into the app’s `skills` directory, replacing matching files.

**Quit and reopen your coding app**, then open the project you actually want to work on. You can close the installer folder.

## Try your first handoff

Try this with an imaginary button. The task is called `demo`. Send the first two messages in the same chat.

**1. Give the agent something to remember.** Wait for “Got it.”

```text
This is a handoff demo. The button says “Submit”. Next we’ll discuss changing it to “Save”. For this task, discuss wording only and leave the code unchanged. A longer label wrapped at 320px. I confirmed “Submit” fits on one line at that width. Just reply “Got it”.
```

**2. Save the task in that chat.**

```text
Save a handoff for this task under the name demo. Give me the file path.
```

Wait for a link or path to **`.handoff/demo.md`** in your project. Check that it includes the current label, the pending decision, the wording-only constraint and the wrapping issue. If you don’t get a path, keep this chat open and see [troubleshooting](#troubleshooting).

**3. Open a new chat in the same project.**

```text
Pick up the demo handoff. Tell me where we left off, what I asked you to keep in mind, what went wrong and whether any project files changed.
```

Expect a reply like “The button says ‘Submit’. We’re considering ‘Save’ and only discussing wording, with no code changes. A longer label wrapped at 320px. You confirmed ‘Submit’ fits on one line at that width. The note has no test result for ‘Save’.” The agent should also report the file check. If you see `DRIFTED`, ask what changed before continuing.

If your agent didn’t use the skills, try `/handoff demo` and `/pickup demo`. In Codex you can select them with `$handoff demo` and `$pickup demo`.

### Share a file with a web chat

Open the file at the path the agent gave you and check for private details or secrets. Attach only the note (**`demo.md`** in this example) in Gemini, ChatGPT or another chat. Send this message with it.

```text
Please resume from the attached handoff. Summarize the progress and next step first, then tell me which project files you need.
```

A file alone cannot trigger pickup or verify changes on your computer. Keep `.meta/` and `history/` local. The tool leaves your clipboard untouched and uploads nothing by default.

## Troubleshooting

<details>
<summary><strong>What if I hit a chat limit before saving a handoff?</strong></summary>

Already have a note? Ask the new agent to read it. If you missed the handoff, you can look for recent **Claude Code or Codex** chats saved on this computer.

**If another agent is available**, open the same project in a new chat and send this message.

```text
Use /pickup to find my last local chat for this project. List sessions first. Let me choose one to preview and wait for my confirmation before saving.
```

Ordinary `/pickup` never searches chats automatically. Selecting a session brings an excerpt into the new AI chat, which may use its quota. To review privately, use the terminal instead.

**Out of AI quota?** The terminal commands below run locally without calling a model, uploading chat logs or changing your clipboard.

These steps require Node.js and the installed skills. Save your edits and open **your own project folder**, the one you normally open in your coding app. You can close the installer folder.

**Windows**

Type `cmd` in the folder’s address bar and press Enter. The example below assumes you selected **OpenAI Codex**. For another app, replace `.codex` with the matching folder in [Skill locations](#skill-locations), such as `.claude` or `.gemini\config`. Paste the command in Command Prompt and press Enter.

```bat
node "%USERPROFILE%\.codex\skills\pickup\scripts\handoff.mjs" recover
```

**macOS / Linux**

Open a terminal in your project folder. Paste this line and press Enter.

```bash
node "$HOME/.agents/skills/pickup/scripts/handoff.mjs" recover
```

1. **Choose a chat** by app and update time. Enter its number or press Enter alone to cancel.
2. **Review the preview** of up to eight recent visible messages. Long messages are shortened. Type `y` and press Enter to save, or press Enter alone to cancel.
3. **Resume** by sending the full `/pickup recovered-…` command printed after `Handoff saved` in a new chat in the same project. For web chat, review and attach the saved Markdown file.

The tool checks local logs for both clients and lists up to 20 sessions matching the project directory. Moved folders, missing logs or unsupported formats may leave no matches. The new note contains a short excerpt and a workspace snapshot taken at recovery time. It cannot reconstruct the whole conversation or verify past file states. Automatic redaction can miss private details. Review before sharing.

**Only need a record of project files, or no chats matched?** Replace the final `recover` in the command above with `snap rescue`. This lists some changed or recently saved files without reading chats. It cannot back up code or capture unsaved edits. Look for `.handoff/rescue.md` in the output. Repeating the command archives the previous note of that name in `.handoff/history/`.

When an agent is available, open the same project in a new chat. Replace the login issue in this example with your own goal.

```text
Read .handoff/rescue.md. I’m investigating a failed login. Check the relevant files and suggest what to do next. Leave the code alone for now.
```

For web chat, review and attach `rescue.md` and explain the task. If you see `Cannot find module` when running the command, check that the path matches your installation.

</details>

| What you see | What to do |
| --- | --- |
| `Install Node.js LTS` or `node` not found | Install Node.js LTS and reopen the terminal or launcher. `node -v` should print v18 or later. |
| Cannot find `bin/handoff-skills.mjs` | Extract the whole archive and open the folder containing `bin`, `src`, `skills` and `install.cmd`. |
| `Existing skill differs` | `--no-overwrite` stopped the update. Check the paths and run the command again without that flag to update with a backup. |
| Skill missing | Run `node bin/handoff-skills.mjs doctor` in the extracted folder. `global:YES` confirms both skill files and scripts are present. Check loading in a new chat. If Codex was missed, append `--targets codex` to the install command. |
| No file path in the reply | In the original chat, ask “Please confirm the handoff was saved and give me its full path.” If it hasn’t been saved, try `/handoff demo`. |
| New chat can’t find the note | Check the task name and project folder or give the agent the full file path. On a different computer, attach the reviewed note. |

## Uninstall

**Windows**

1. Open the extracted folder and double-click **`uninstall.cmd`** (it may appear as `uninstall`). You can also open `install.cmd` and click **Uninstall skills** in the top right.
2. Check the apps you want to remove the skills from and click **Next**. Nothing starts checked. For Codex alone, select only **OpenAI Codex**.
3. Review the list and click the red **Uninstall** button. When you see **Uninstall complete**, click **Done** and restart the affected apps.

You can remove older, edited or incomplete copies. **Uninstall deletes the entire `handoff` and `pickup` folders in the selected locations, including custom files.** Back up anything you want to keep first. Your apps, other skills, project notes and history in `.handoff/` stay in place.

If removal fails partway through, setup tries to restore the files it moved. If you see `Rollback incomplete`, keep the staging folder shown in the error and compare its files with the originals before retrying. Windows setup refreshes the list after a failure. Reopen the window if the refresh fails.

- **Skills still available?** Your app may also read the shared folder. Removing the shared copy affects every app that uses it.
- **Protected location?** Check the path and permissions. Setup skips locations it cannot inspect safely, including links, mount points and special files.

**macOS / Linux or command line** — Open a terminal in the extracted folder. First check that it contains `uninstall.cmd`. Older versions such as v0.1.1 ignore `--dry-run` during uninstall and delete files immediately. To preview removal for Codex, run

```bash
node bin/handoff-skills.mjs uninstall --global --targets codex --dry-run
```

Check the paths, then run the command again without `--dry-run` and restart the app. Use `--targets` to select apps or `--targets all` to remove all copies, including edited ones. Omitting `--targets` checks every supported location and stops before removal if any copy differs from the package. For a project installation, replace `--global` with `--dir "/path/to/project"`.

## More options

- Windows setup uses only checked locations. Command-line installation backs up changed files by default. Add `--no-backup` to opt out. Use `--no-overwrite` to skip identical skills and stop before writing if there is a conflict.
- Choose clients with `--targets claude,codex`. For one project, omit `--global` and add `--dir "/path/to/project"`.
- Use a different name for each task. `/pickup` without a name selects a single task or offers a choice by name or number.
- Search results keep the current full-list numbers. Use `read 3` for entry `[3]`. Updates can change the order, so check `list` before archiving. For a task named `3`, use `read name:3` or `done name:3`.
- To enable the short commands below, run `npm link` (`npm.cmd link` on Windows) once in the extracted folder. Or replace `handoff-skills` with `node "/full/path/to/bin/handoff-skills.mjs"`. Run the commands that record, check or read a note **in your own project folder**.

## Optional command reference

With `/handoff`, the agent summarizes instructions and pitfalls from the current chat and any note already picked up for this task. The `snap` command does not read chat history. You can supply both sections directly.

```bash
handoff-skills snap button-copy --user-instructions "Discuss wording only. Leave code unchanged." --pitfalls "Long labels wrapped at 320px. The user confirmed Submit fits on one line."
```

Fill in the remaining sections in the generated Markdown. Older notes still work. The `recover` command keeps chat excerpts as quoted history and marks both sections unknown.

```bash
handoff-skills doctor                        # Check which locations contain both skills
handoff-skills snap auth-fix                 # Record project details, leaving task context blank
handoff-skills recover                       # Choose, preview and confirm a local chat excerpt
handoff-skills recover --json                # List matching sessions without message text
handoff-skills list                          # List active handoffs
handoff-skills verify auth-fix               # Check for changes since the handoff
handoff-skills check auth-fix                # Audit secrets, sections and token budget
handoff-skills check auth-fix --fix          # Mask detected secrets in place
handoff-skills read auth-fix                 # Print redacted Markdown
handoff-skills read auth-fix --plain         # Preview the plain-text copy block
handoff-skills copy auth-fix --plain         # Write chat text to the clipboard
handoff-skills done auth-fix                 # Archive the note and remove the active slot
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

- Notes live in `.handoff/<slot>.md`. Updates back up the previous Markdown in `.handoff/history/`. Metadata in `.handoff/.meta/` includes local paths and fingerprints. The CLI tries to add `.handoff/`, `.handoff-skills-backups/` and `.handoff-skills-tmp-*/` to Git's local excludes without changing `.gitignore`. Review any files Git already tracks.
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
