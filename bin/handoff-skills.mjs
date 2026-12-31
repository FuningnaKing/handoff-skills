#!/usr/bin/env node
import path from 'node:path';
import { runRecovery } from '../src/recovery.mjs';
import {
  archiveDoneSlot,
  checkHandoffFile,
  copyToClipboard,
  createOrUpdateHandoff,
  listHandoffSlots,
  readErrorLogFile,
  readHandoffContent,
  resolveSlotForPickup,
  verifyHandoffDrift,
} from '../src/core.mjs';
import {
  inspectInstallations,
  installSkills,
  uninstallSkills,
} from '../src/installer.mjs';

function parseArgs(argv) {
  const positional = [];
  const flags = Object.create(null);
  const flagNames = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      flagNames.push(tok.slice(2, eq === -1 ? undefined : eq));
      if (eq !== -1) {
        flags[tok.slice(2, eq)] = tok.slice(eq + 1);
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        const boolean = ['plain', 'json', 'copy', 'fix', 'refresh-meta', 'global', 'dry-run', 'no-overwrite', 'no-backup'].includes(key);
        // A quoted Markdown list starts with "- " and belongs to this option.
        const hasValue = boolean ? next === 'false' || next === 'true' : next && !/^-(?!\s)/.test(next);
        if (hasValue) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (tok.startsWith('-') && tok.length === 2) {
      const key = tok.slice(1);
      flagNames.push(key);
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(tok);
    }
  }
  return { positional, flags, flagNames };
}

// A typo or missing value must never expand a selection to all locations.
function setupTargets(command, { flags, positional, flagNames }) {
  if (positional.length) throw new Error('Use --targets to select apps.');
  const switches = ['global', 'dry-run', 'json'];
  if (command === 'install') switches.push('no-overwrite', 'no-backup');
  const seen = new Set();
  const aliases = new Map([['t', 'targets'], ['target', 'targets'], ['g', 'global']]);
  for (const key of flagNames) {
    const name = aliases.get(key) || key;
    if (seen.has(name)) throw new Error(`Repeated option: --${name}`);
    seen.add(name);
    const value = flags[key];
    if (switches.includes(name)) {
      if (value !== true && value !== 'true' && !(name === 'json' && value === 'false')) {
        throw new Error(`Invalid value for --${name}`);
      }
    } else if (['targets', 'dir', 'expect'].includes(name)) {
      if (typeof value !== 'string' || !value.trim()) throw new Error(`Missing value for --${name}`);
    } else {
      throw new Error(`Unknown ${command} option: --${key}`);
    }
  }
  if (seen.has('global') && seen.has('dir')) throw new Error('Use either --global or --dir.');
  const targets = strFlag(flags, 'targets', 'target', 't')?.split(',').map(t => t.trim().toLowerCase());
  if (targets && new Set(targets).size !== targets.length) throw new Error('Repeated target.');
  return targets;
}

function strFlag(flags, ...keys) {
  for (const k of keys) {
    if (typeof flags[k] === 'string') return flags[k];
  }
  return undefined;
}

function boolFlag(flags, ...keys) {
  return keys.some((k) => flags[k] === true || flags[k] === 'true');
}

function formatAge(updatedMs) {
  const diffSec = Math.max(0, Math.floor((Date.now() - updatedMs) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function printHelp() {
  console.log(`handoff-skills — Cross-agent /handoff & /pickup skill + deterministic CLI

Quick Usage:
  handoff-skills install --global              Install or update, backing up changed files
  handoff-skills install [--targets claude,codex,antigravity,cursor,copilot,agents,all]
  handoff-skills snap [slot] [--copy]          List changed or recent files without reading chats
  handoff-skills recover                       Choose a local Claude Code or Codex chat in this project
  handoff-skills recover --json                List matching sessions without showing messages
  handoff-skills recover --preview <id>        Show an excerpt and a confirmation code
  handoff-skills recover --save <id> --confirm <code>
                                              Save the reviewed excerpt to a new handoff
  handoff-skills list                          List all active handoff slots
  handoff-skills verify [slot]                 Check if files/branch drifted since handoff
  handoff-skills check [slot] [--fix] [--refresh-meta] [--copy]
                                              Validate token budget, sections & secrets
  handoff-skills read [slot] [--plain]         Print redacted Markdown or chat text
  handoff-skills copy [slot] [--plain]         Copy redacted Markdown or chat text to the OS clipboard
  handoff-skills done [slot]                   Archive a finished slot into .handoff/history/
  handoff-skills doctor                        Inspect detected agents & skill installations
  handoff-skills uninstall [--global] [--targets codex,claude] [--dry-run]
                                              Remove selected handoff and pickup folders and all contents
                                              Without --targets, require matching copies across all locations

Selecting existing notes:
  Search results use full-list numbers. Recheck list after updates.
  Use read name:3 or done name:3 for a note named 3.

Out of AI quota? Run recover in a terminal in your project folder.
  Choose a number, review the excerpt, then type y to save. Press Enter alone to cancel.
  This local command uses no model. Review the saved file before sharing.

Common Options:
  --dry-run                                   Preview installation or removal without writing
  --no-backup                                 Replace changed skill files without a backup (install)
  --no-overwrite                              Skip identical skills and stop on conflicts (install)
  --dir <path>                                Target directory (recover always uses the current project)
  --title <text>                              Human-readable handoff title
  --agent <name>                              Source agent label (e.g. claude, codex, antigravity)
  --goal / --verified / --dead-ends / --next  Populate sections directly via CLI
  --error-file <file>                         Attach tail of a failing log (auto-redacted)
  --copy                                      Also copy output to OS clipboard (off by default)
  --plain                                     Render read/copy for chat without changing the file
  --refresh-meta                              Reset the verification baseline to the current workspace
  --json                                      Machine-readable JSON output
`);
}

function printAmbiguous(slots) {
  console.log(`Multiple active handoff slots found (${slots.length}):`);
  slots.forEach(s => {
    const br = s.branch ? ` [${s.branch}]` : '';
    console.log(`  [${s.index}] ${s.slot} — "${s.title}"${br} (${formatAge(s.updatedMs)}, ~${s.tokensEstimate} tok)`);
  });
  console.log('Pass a slot name or number, e.g.: handoff-skills read ' + slots[0].index);
}

function main() {
  const [, , rawSub, ...rest] = process.argv;
  const sub = rawSub || 'snap';
  if (sub === 'recover') return runRecovery(rest);
  if (sub === '-h' || sub === '--help' || sub === 'help') {
    printHelp();
    return;
  }

  const args = parseArgs(rest);
  const cwd = path.resolve(strFlag(args.flags, 'dir') || process.cwd());
  const jsonOut = boolFlag(args.flags, 'json');

  switch (sub) {
    case 'install': {
      const scope = boolFlag(args.flags, 'global', 'g') ? 'global' : 'local';
      let res;
      try {
        res = installSkills({
          scope,
          targets: setupTargets(sub, args),
          expected: strFlag(args.flags, 'expect'),
          backup: !boolFlag(args.flags, 'no-backup'),
          projectDir: cwd,
          dryRun: boolFlag(args.flags, 'dry-run'),
          noOverwrite: boolFlag(args.flags, 'no-overwrite'),
        });
      } catch (err) {
        if (jsonOut) console.log(JSON.stringify({ ok: false, error: err.message }));
        else console.error(err.message);
        process.exitCode = 1;
        return;
      }
      if (jsonOut) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(res.dryRun
        ? `Preview only (${scope}). No files changed.`
        : `Installed /handoff & /pickup v${res.packageVersion} (${scope}):`);
      for (const item of res.installed) {
        const from = item.version ? ' v' + item.version : '';
        const backup = item.willBackup && res.dryRun ? ' (with backup)' : '';
        console.log(`  ${item.label}: ${item.action}${from} -> v${res.packageVersion}${backup}  ${item.baseDir}`);
      }
      if (res.backupDir) console.log(`Backup folder: ${res.backupDir}`);
      if (!res.dryRun) {
        console.log('\nRestart your coding app and open your project.');
        console.log('In chat, ask for /handoff demo. In a new chat in the same project, ask for /pickup demo.');
      }
      return;
    }

    case 'uninstall': {
      const scope = boolFlag(args.flags, 'global', 'g') ? 'global' : 'local';
      let res;
      try {
        res = uninstallSkills({
          scope, targets: setupTargets(sub, args), projectDir: cwd, dryRun: boolFlag(args.flags, 'dry-run'),
          expected: strFlag(args.flags, 'expect'),
        });
      } catch (err) {
        if (jsonOut) console.log(JSON.stringify({ ok: false, error: err.message }));
        else console.error(err.message);
        process.exitCode = 1;
        return;
      }
      if (jsonOut) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      if (res.dryRun) console.log(`Preview only (${scope}). No files changed.`);
      const entries = res.dryRun ? res.planned : res.removed;
      if (res.dryRun && entries.length) console.log('Removal includes all contents of the listed folders, including custom files.');
      if (!entries.length) console.log(`No ${scope} skills found to remove.`);
      for (const r of entries) {
        console.log(`  ${res.dryRun ? 'Would remove' : 'Removed'} [${r.target}/${r.skill}] ${r.path}`);
      }
      return;
    }

    case 'doctor': {
      const report = inspectInstallations({ projectDir: cwd });
      if (jsonOut) {
        console.log(JSON.stringify(report, null, 2));
        return;
      }
      console.log(`handoff-skills v${report[0].packageVersion}`);
      console.log('YES = both skills and their scripts are present. Detected folders alone do not confirm loading.');
      for (const row of report) {
        const status = (scope, detected) => {
          const version = row[scope + 'Version'];
          const state = row[scope + 'Installed'] ? 'YES' : detected ? 'detected' : '-';
          return `${scope}:${state}${version ? ' v' + version : ''} (${row[scope + 'Action']})`;
        };
        const global = status('global', row.detectedGlobal);
        const local = status('local', row.detectedLocal);
        console.log(`  ${row.target.padEnd(12)} | ${global.padEnd(36)} | ${local.padEnd(35)} | ${row.label}`);
      }
      return;
    }

    case 'snap': {
      const slot = args.positional[0] || strFlag(args.flags, 'slot', 's');
      const rawErrorFile = args.flags['error-file'];
      let errorLog = '';
      if (rawErrorFile !== undefined) {
        try {
          if (typeof rawErrorFile !== 'string' || !rawErrorFile.trim()) {
            throw new Error('Missing value for --error-file.');
          }
          errorLog = readErrorLogFile(rawErrorFile);
        } catch (err) {
          if (jsonOut) console.log(JSON.stringify({ ok: false, error: err.message }));
          else console.error(err.message);
          process.exitCode = 1;
          return;
        }
      }
      const res = createOrUpdateHandoff({
        cwd,
        slot,
        title: strFlag(args.flags, 'title'),
        agent: strFlag(args.flags, 'agent') || 'cli',
        goal: strFlag(args.flags, 'goal') || '',
        verified: strFlag(args.flags, 'verified') || '',
        deadEnds: strFlag(args.flags, 'dead-ends') || '',
        nextSteps: strFlag(args.flags, 'next') || '',
        errorLog,
      });
      const shouldCopy = boolFlag(args.flags, 'copy');
      const copied = shouldCopy ? copyToClipboard(res.markdown) : false;
      if (shouldCopy && !copied) {
        process.exitCode = 1;
        if (!jsonOut) console.error('Clipboard write failed. The handoff was saved.');
      }

      if (jsonOut) {
        console.log(JSON.stringify({ ...res, copied }, null, 2));
        return;
      }
      console.log(`Handoff saved: ${res.mdPath}`);
      console.log(`  Slot   : ${res.slot} (~${res.tokensEstimate} tokens)`);
      if (res.archivedPath) console.log(`  Backup : ${res.archivedPath}`);
      if (res.secretsRedacted > 0) {
        console.log(`  Safety : redacted ${res.secretsRedacted} secret(s) (${res.redactedTypes.join(', ')})`);
      }
      if (res.excludedAdded) console.log('  Git    : added .handoff/ to .git/info/exclude');
      if (copied) console.log('  Clip   : copied to clipboard (ready to Ctrl+V into any AI chat)');
      return;
    }

    case 'list':
    case 'ls': {
      const slots = listHandoffSlots(cwd);
      if (jsonOut) {
        console.log(JSON.stringify(slots, null, 2));
        return;
      }
      if (slots.length === 0) {
        console.log('No active handoff slots in .handoff/.');
        return;
      }
      console.log(`Active handoff slots (${slots.length}):`);
      slots.forEach(s => {
        const br = s.branch ? ` [${s.branch}]` : '';
        console.log(`  [${s.index}] ${s.slot} — "${s.title}"${br} (${formatAge(s.updatedMs)}, ~${s.tokensEstimate} tok)`);
      });
      return;
    }

    case 'verify': {
      const res = verifyHandoffDrift(cwd, args.positional[0]);
      if (jsonOut) {
        console.log(JSON.stringify(res, null, 2));
        process.exit(res.ok ? 0 : 2);
      }
      if (!res.ok) {
        if (res.resolution.status === 'ambiguous') {
          printAmbiguous(res.resolution.slots);
          process.exit(2);
        }
        console.error(
          res.resolution.status === 'empty'
            ? 'No active handoff slots found.'
            : `Handoff slot not found: ${res.resolution.selector}`
        );
        process.exit(1);
      }
      console.log(`Slot   : ${res.slot} (${res.mdPath})`);
      console.log(`Status : ${res.status}`);
      for (const r of res.reasons) {
        console.log(`  - ${r}`);
      }
      return;
    }

    case 'check': {
      const rawMaxTok = args.flags['max-tokens'];
      let maxTokens = 1400;
      if (rawMaxTok !== undefined) {
        maxTokens = typeof rawMaxTok === 'string' && rawMaxTok.trim() ? Number(rawMaxTok) : NaN;
        if (!Number.isFinite(maxTokens) || maxTokens <= 0) {
          const message = `Invalid --max-tokens value: ${rawMaxTok === true ? '(missing)' : rawMaxTok}. Expected a positive number.`;
          if (jsonOut) console.log(JSON.stringify({ ok: false, error: message }));
          else console.error(message);
          process.exitCode = 1;
          return;
        }
      }
      const res = checkHandoffFile(cwd, args.positional[0], {
        fix: boolFlag(args.flags, 'fix'),
        refreshMeta: boolFlag(args.flags, 'refresh-meta'),
        maxTokens,
        agent: strFlag(args.flags, 'agent') || 'agent',
      });
      if (!res.ok && res.resolution) {
        if (jsonOut) {
          console.log(JSON.stringify(res, null, 2));
        } else if (res.resolution.status === 'ambiguous') {
          printAmbiguous(res.resolution.slots);
        } else {
          console.error('No matching handoff slot found.');
        }
        process.exit(2);
      }
      // SECURITY: Never copy unredacted secrets to the clipboard!
      const wantCopy = boolFlag(args.flags, 'copy');
      const blockedCopy = wantCopy && !res.ok;
      const copied = wantCopy && res.ok ? copyToClipboard(res.content) : false;
      if (wantCopy && !blockedCopy && !copied) {
        res.ok = false;
        res.errors.push('Clipboard write failed.');
      }
      process.exitCode = res.ok ? 0 : 1;
      if (jsonOut) {
        console.log(JSON.stringify({ ...res, content: undefined, copied, blockedCopy }, null, 2));
        return;
      }
      console.log(`Check [${res.slot}]: ${res.ok ? 'PASS' : 'FAIL'} (~${res.tokensEstimate}/${res.maxTokens} tokens)`);
      if (res.secretsFixed > 0) {
        console.log(`  Fixed  : redacted ${res.secretsFixed} secret(s) (${res.redactedTypes.join(', ')})`);
      }
      for (const e of res.errors) console.error(`  ERROR  : ${e}`);
      for (const w of res.warnings) console.warn(`  WARN   : ${w}`);
      if (blockedCopy) {
        console.error('  Clip   : REFUSED to copy unredacted content to clipboard (re-run with --fix --copy).');
      } else if (copied) {
        console.log('  Clip   : copied sanitized handoff to clipboard');
      }
      return;
    }

    case 'read':
    case 'copy': {
      const resolved = resolveSlotForPickup(cwd, args.positional[0]);
      if (resolved.status !== 'matched') {
        if (jsonOut) {
          console.log(JSON.stringify(resolved, null, 2));
        } else if (resolved.status === 'ambiguous') {
          printAmbiguous(resolved.slots);
        } else {
          console.error(
            resolved.status === 'empty'
              ? 'No active handoff slots found.'
              : `Handoff slot not found: ${resolved.selector}`
          );
        }
        process.exit(2);
      }
      const safe = readHandoffContent(resolved.slot.mdPath, boolFlag(args.flags, 'plain'));
      if (sub === 'copy') {
        const ok = copyToClipboard(safe.text);
        if (!ok) process.exitCode = 1;
        if (jsonOut) {
          console.log(
            JSON.stringify({
              ok,
              slot: resolved.slot.slot,
              mdPath: resolved.slot.mdPath,
              secretsRedacted: safe.count,
              redactedTypes: safe.types,
            })
          );
        } else {
          if (safe.count > 0) {
            const name = resolved.slot.slot;
            const advice = /^[\p{L}\p{N}_.-]+$/u.test(name)
              ? `Run "handoff-skills check name:${name} --fix" to clean the file on disk too.`
              : 'Review the original file on disk for secrets.';
            console.warn(
              `Safety: redacted ${safe.count} unredacted secret(s) (${safe.types.join(', ')}) before copying. ${advice}`
            );
          }
          if (ok) console.log(`Copied "${resolved.slot.slot}" (${resolved.slot.mdPath}) to clipboard as plain UTF-8 text.`);
          else console.error('Clipboard write failed. Use the read command to view the sanitized text.');
        }
        return;
      }
      if (jsonOut) {
        console.log(JSON.stringify({ slot: resolved.slot, content: safe.text }, null, 2));
      } else {
        process.stdout.write(safe.text);
      }
      return;
    }

    case 'done':
    case 'archive': {
      const res = archiveDoneSlot(cwd, args.positional[0]);
      if (jsonOut) {
        console.log(JSON.stringify(res, null, 2));
        process.exit(res.ok ? 0 : 2);
      }
      if (!res.ok) {
        if (res.resolution.status === 'ambiguous') {
          printAmbiguous(res.resolution.slots);
        } else {
          console.error('No matching handoff slot found to archive.');
        }
        process.exit(2);
      }
      console.log(`Archived "${res.slot}" -> ${res.archivedPath}`);
      return;
    }

    default:
      console.error(`Unknown subcommand: ${sub}`);
      printHelp();
      process.exit(2);
  }
}

await main();
