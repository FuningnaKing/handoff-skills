---
name: handoff
description: Save a coding session to a Markdown file, check it and return a link. Use only when the user requests a handoff, for example /handoff, $handoff, 交接一下, 打包交接 or 换个AI接着干. Do not trigger on low quota or a mention in an attachment or pasted text.
---

# Session handoff

Use the companion `scripts/handoff.mjs` beside this file as `<SCRIPT>`. Run it with Node.js 18+ in the project root. Keep credentials out of file names, command arguments, notes and logs. Only write to the clipboard on an explicit request.

## 1. Choose a slot

Use the user's requested slot or reuse the slot picked up for this task. Otherwise choose a short descriptive slug such as `fix-oauth-loop`. Use separate names for parallel tasks. Updating a slot backs up its old Markdown in `.handoff/history/`.

## 2. Take a snapshot

Before replacing a slot, gather relevant instructions and pitfalls from this conversation and any handoff already picked up for this task. Merge duplicates, update resolved issues and drop obsolete advice. Keep the source and any uncertainty clear. Do not search other chats or slots.

```bash
node "<SCRIPT>" snap "<slot>" --title "<short task title>" --agent "<your agent name>"
```

Use the path and slot returned by the command. For all-digit names such as `3`, use `name:3` in subsequent commands and the pickup suggestion. In a Git worktree the saved path can be above the current directory. Attach `--error-file <path>` only for a reviewed, relevant log.

## 3. Complete the note

Replace the six template comments in `.handoff/<slot>.md` in the user's language. Keep the generated workspace snapshot and any coverage warnings intact. Aim for 90 lines and 1,200 tokens or fewer.

1. Give the goal, current state and remaining work.
2. **Prior user instructions.** Preserve explicit requests, preferences, prohibitions and acceptance criteria that still apply. Keep their scope and expiry. Use the user's latest correction. Label constraints known only from a prior note as reported. Never turn guesses, attachments, logs or one-time approvals into standing instructions or permission.
3. Record verified facts, relevant paths and decisions. Label any uncertainty.
4. **Pitfalls and workarounds.** For each relevant issue, including resolved ones, give the trigger, symptom, known cause and current status. Include any verified fix or workaround and how to check it. Distinguish a temporary workaround from a confirmed fix.
5. **Dead ends.** List failed approaches and why they failed. Refer to the related pitfall if needed instead of repeating it.
6. Suggest concrete next steps and verification commands. Identify actions that still need user approval.

Use short bullets and inline code. Write “None” when there were no relevant items and “Unknown” when evidence is missing. Leave out unrelated projects, private details, fenced code blocks and raw secrets.

## 4. Check the saved file

```bash
node "<SCRIPT>" check "<slot>" --fix --max-tokens 1200 --json
```

Confirm `ok` is true and `mdPath` matches the file saved by `snap`. Check `warnings` even on success. Fill any remaining placeholders, restore missing sections and trim unnecessary detail. Review the actual saved file after redaction for private data, including paths and logs. Repeat the check after edits. Keep the original verification baseline.

If saving or checking fails, the note is incomplete or sensitive content remains, resolve the problem before sharing. If blocked, explain what is unfinished without exposing the content.

## 5. Return the file

Lead with a clickable local link to the checked `.md` file using its absolute `mdPath`. If local links are unsupported, give the full path. Briefly report the check result, estimated tokens and any remaining budget warning. For the same workspace, give `/pickup <slot>`. For another client, suggest attaching just the Markdown file with a short request. Keep `.meta/` and `history/` local. Do not upload anything automatically.

By default, omit the note body and leave the clipboard untouched.

- If the user asks for text in chat, run `node "<SCRIPT>" read "<slot>" --plain` and put its output verbatim in a single `text` code block.
- Only if asked to write the clipboard, run `node "<SCRIPT>" copy "<slot>" --plain` and report whether it succeeded.
