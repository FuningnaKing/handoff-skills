import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BACKUP_DIR, STAGE_PREFIX, ensureGitExclude } from './core.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PKG_ROOT = path.resolve(__dirname, '..');
export const { version: PACKAGE_VERSION } = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
export const SKILLS_SOURCE_DIR = path.join(PKG_ROOT, 'skills');
export const SKILL_NAMES = ['handoff', 'pickup'];
const SKILL_FILES = ['SKILL.md', path.join('scripts', 'handoff.mjs')];

function hasSkillFiles(dir) {
  return SKILL_FILES.every((name) => {
    const stat = fs.statSync(path.join(dir, name), { throwIfNoEntry: false });
    return stat?.isFile() && stat.size > 0;
  });
}

function sameSkill(src, dest) {
  // A Git checkout on Windows can use CRLF while GitHub ZIPs use LF.
  const read = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n');
  return hasSkillFiles(dest) && SKILL_FILES.every((name) => read(src, name) === read(dest, name));
}

export function getTargetSpecs(homeDir = os.homedir(), projectDir = process.cwd()) {
  return {
    agents: {
      label: 'Universal (.agents / OpenCode / Codex)',
      detectGlobal: path.join(homeDir, '.agents'),
      globalDir: path.join(homeDir, '.agents', 'skills'),
      detectLocal: path.join(projectDir, '.agents'),
      localDir: path.join(projectDir, '.agents', 'skills'),
    },
    claude: {
      label: 'Claude Code',
      detectGlobal: path.join(homeDir, '.claude'),
      globalDir: path.join(homeDir, '.claude', 'skills'),
      detectLocal: path.join(projectDir, '.claude'),
      localDir: path.join(projectDir, '.claude', 'skills'),
    },
    codex: {
      label: 'OpenAI Codex',
      detectGlobal: path.join(homeDir, '.codex'),
      globalDir: path.join(homeDir, '.codex', 'skills'),
      detectLocal: path.join(projectDir, '.codex'),
      localDir: path.join(projectDir, '.codex', 'skills'),
    },
    antigravity: {
      label: 'Google Antigravity',
      detectGlobal: path.join(homeDir, '.gemini', 'config'),
      globalDir: path.join(homeDir, '.gemini', 'config', 'skills'),
      detectLocal: path.join(projectDir, '.agent'),
      localDir: path.join(projectDir, '.agent', 'skills'),
    },
    cursor: {
      label: 'Cursor',
      detectGlobal: path.join(homeDir, '.cursor'),
      globalDir: path.join(homeDir, '.cursor', 'skills'),
      detectLocal: path.join(projectDir, '.cursor'),
      localDir: path.join(projectDir, '.cursor', 'skills'),
    },
    copilot: {
      label: 'GitHub Copilot',
      detectGlobal: path.join(homeDir, '.copilot'),
      globalDir: path.join(homeDir, '.copilot', 'skills'),
      detectLocal: path.join(projectDir, '.github'),
      localDir: path.join(projectDir, '.github', 'skills'),
    },
  };
}

export function resolveTargets({ scope = 'local', targets = [], homeDir = os.homedir(), projectDir = process.cwd() } = {}) {
  const specs = getTargetSpecs(homeDir, projectDir);
  const allKeys = Object.keys(specs);

  if (targets.length > 0) {
    const chosen = [];
    for (const raw of targets) {
      const k = raw.trim().toLowerCase();
      if (k === 'all' && targets.length === 1) return allKeys;
      if (!Object.hasOwn(specs, k)) {
        throw new Error(`Unknown target "${raw}". Supported: ${allKeys.join(', ')}, all`);
      }
      if (!chosen.includes(k)) chosen.push(k);
    }
    return chosen;
  }

  // Auto-detect installed agents + always include universal `agents` directory
  const detected = ['agents'];
  for (const key of allKeys) {
    if (key === 'agents') continue;
    const probe = scope === 'global' ? specs[key].detectGlobal : specs[key].detectLocal;
    if (fs.existsSync(probe)) {
      detected.push(key);
    }
  }
  return detected;
}

export function installSkills({
  scope = 'local',
  targets,
  homeDir = os.homedir(),
  projectDir = process.cwd(),
  dryRun = false,
  noOverwrite = false,
  backup = true,
  expected,
} = {}) {
  if (!['local', 'global'].includes(scope)) throw new Error('Invalid install scope.');
  if (targets !== undefined && (!Array.isArray(targets) || !targets.length)) {
    throw new Error('Choose at least one install target.');
  }
  const root = path.resolve(scope === 'global' ? homeDir : projectDir);
  const specs = getTargetSpecs(homeDir, projectDir);
  const chosen = resolveTargets({ scope, targets, homeDir, projectDir });
  const source = packageFiles();
  const installed = [];
  const pending = [];

  for (const target of chosen) {
    const baseDir = path.resolve(scope === 'global' ? specs[target].globalDir : specs[target].localDir);
    const skillDirs = SKILL_NAMES.map(name => path.join(baseDir, name));
    const location = inspectLocation(root, baseDir, source);
    const { action, version, files, skills, snapshot } = location;
    if (action === 'protected') throw new Error(`Protected skill: ${baseDir}`);
    if (noOverwrite) {
      for (const [i, skill] of skills.entries()) {
        if (skill.state === 'absent') continue;
        if (files.some(f => f.skill === SKILL_NAMES[i] && !f.same)) {
          throw new Error(`Existing skill differs: ${skillDirs[i]}\nNo files changed. Omit --no-overwrite to update with a backup.`);
        }
      }
    }
    const willBackup = backup && !noOverwrite && location.willBackup;
    for (const file of files) {
      if (file.prior && (noOverwrite || action === 'repair')) continue;
      pending.push({ ...file, target, willBackup });
    }
    installed.push({
      target, label: specs[target].label, baseDir, skillDirs, version, snapshot, willBackup,
      action: noOverwrite ? (location.installed ? 'skip' : 'install') : action,
    });
  }
  if (expected !== undefined && expected !== installed.map(item => item.snapshot).join(',')) {
    throw new Error('Installation changed. Review the new versions before retrying.');
  }
  const backupRoot = path.join(root, BACKUP_DIR);
  if (installed.some(item => item.willBackup)) {
    const entry = fs.lstatSync(backupRoot, { throwIfNoEntry: false });
    if (entry && (!entry.isDirectory() || entry.isSymbolicLink() || entry.dev !== fs.lstatSync(root).dev)) {
      throw new Error(`Protected skill: ${backupRoot}`);
    }
  }
  let backupDir = null;
  if (!dryRun && pending.length) {
    fs.mkdirSync(root, { recursive: true });
    if (scope === 'local') ensureGitExclude(root);
    backupDir = applyInstall(root, installed, pending, source, backupRoot);
  }
  return { scope, dryRun, packageVersion: PACKAGE_VERSION, installed, backupDir };
}

// Keep originals on the same volume until every replacement has succeeded.
// The optional, persistent backup is independent of this short-lived staging area.
function applyInstall(root, installed, pending, source, backupRoot) {
  const device = fs.lstatSync(root).dev;
  const created = [];
  function ensureDir(dir) {
    const parts = path.relative(root, dir).split(path.sep);
    let current = root;
    for (const part of ['', ...parts]) {
      current = path.join(current, part);
      let entry = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!entry) {
        fs.mkdirSync(current, { mode: 0o700 });
        created.push(current);
        entry = fs.lstatSync(current);
      }
      if (!entry.isDirectory() || entry.isSymbolicLink() || entry.dev !== device) {
        throw new Error(`Protected skill: ${current}`);
      }
    }
  }

  const stage = fs.mkdtempSync(path.join(root, STAGE_PREFIX));
  let backupDir = null;
  let backupComplete = false;
  const changes = [];
  try {
    if (pending.some(f => f.willBackup)) {
      ensureDir(backupRoot);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      backupDir = fs.mkdtempSync(path.join(backupRoot, stamp + '-'));
      for (const file of pending) {
        if (!file.willBackup || !file.prior) continue;
        const copy = path.join(backupDir, file.target, file.skill, file.name);
        fs.mkdirSync(path.dirname(copy), { recursive: true });
        fs.copyFileSync(file.dest, copy, fs.constants.COPYFILE_EXCL);
        if (identify(copy).raw !== file.prior.raw) throw new Error(`Installation changed: ${file.dest}`);
      }
      backupComplete = true;
    }
    for (const [i, file] of pending.entries()) {
      file.staged = path.join(stage, `new-${i}`);
      fs.copyFileSync(file.src, file.staged, fs.constants.COPYFILE_EXCL);
    }
    for (const item of installed) {
      if (inspectLocation(root, item.baseDir, source).snapshot !== item.snapshot) {
        throw new Error(`Installation changed: ${item.baseDir}`);
      }
    }
    for (const [i, file] of pending.entries()) {
      ensureDir(path.dirname(file.dest));
      const entry = fs.lstatSync(file.dest, { throwIfNoEntry: false });
      if (file.prior ? !entry?.isFile() || identify(file.dest).raw !== file.prior.raw : entry) {
        throw new Error(`Installation changed: ${file.dest}`);
      }
      if (file.prior) {
        file.original = path.join(stage, `old-${i}`);
        fs.renameSync(file.dest, file.original);
        changes.push(file);
      }
      fs.renameSync(file.staged, file.dest);
      if (!file.prior) changes.push(file);
    }
  } catch (err) {
    const failures = [];
    for (const file of changes.reverse()) {
      try {
        if (file.original) fs.renameSync(file.original, file.dest);
        else fs.unlinkSync(file.dest);
      } catch (rollback) {
        failures.push(rollback.message);
      }
    }
    if (backupDir && !backupComplete) {
      try {
        fs.rmSync(backupDir, { recursive: true, force: true });
        backupDir = null;
      } catch (cleanup) {
        err.message += `\nIncomplete backup in ${backupDir}: ${cleanup.message}`;
      }
    }
    for (const dir of created.reverse()) {
      try { fs.rmdirSync(dir); } catch { /* Keep nonempty folders, including backups. */ }
    }
    if (failures.length) {
      throw new Error(`${err.message}\nRollback incomplete. Check ${stage}\n${failures.join('\n')}`);
    }
    fs.rmSync(stage, { recursive: true, force: true });
    if (backupComplete) err.message += `\nBackup folder: ${backupDir}`;
    throw err;
  }
  fs.rmSync(stage, { recursive: true, force: true });
  return backupDir;
}

// A selected skill is a folder, independent of the installer version.
// Inventory ordinary entries only. Never follow links, even for doctor.
function inspectSkill(root, dir) {
  const protectedSkill = { state: 'protected', installed: false };
  try {
    let current = path.resolve(root);
    const relative = path.relative(current, dir);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return protectedSkill;
    let device;
    for (const part of ['', ...relative.split(path.sep)]) {
      current = path.join(current, part);
      const entry = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!entry) return { state: 'absent', installed: false };
      if (entry.isSymbolicLink() || !entry.isDirectory()) return protectedSkill;
      if (device !== undefined && device !== entry.dev) return protectedSkill;
      device = entry.dev;
    }

    const dirs = [dir];
    const files = new Map();
    for (const folder of dirs) {
      for (const name of fs.readdirSync(folder)) {
        const child = path.join(folder, name);
        const entry = fs.lstatSync(child);
        if (entry.isSymbolicLink() || entry.dev !== device) return protectedSkill;
        if (entry.isDirectory()) dirs.push(child);
        else if (entry.isFile()) files.set(child, entry.size);
        else return protectedSkill;
      }
    }
    const installed = SKILL_FILES.every(name => files.get(path.join(dir, name)) > 0);
    return { state: 'ready', installed, dirs, files };
  } catch {
    // An unreadable path is different from an incomplete installation.
    return protectedSkill;
  }
}

// Keep the historical, narrower scope of an unqualified "uninstall".
function matchesPackage(dir, { installed, dirs, files }) {
  const src = path.join(SKILLS_SOURCE_DIR, path.basename(dir));
  return installed && dirs.length === 2 && files.size === SKILL_FILES.length &&
    SKILL_FILES.every(name => files.get(path.join(dir, name)) <= 2 * fs.statSync(path.join(src, name)).size) &&
    sameSkill(src, dir);
}

// Known unmodified prior releases (the first two pairs shipped identical skill
// files without a version header). Fingerprint the four files in SKILL_NAMES /
// SKILL_FILES order, ignoring CRLF, so clean upgrades auto-select as "update".
const LEGACY_PACKAGES = new Map([
  ['b6ab302d36444ce057343d5058b096e48b6fae28c5ea4a97474efd7c479963b0', '0.1.0–0.1.1'],
  ['604c67fdae44e690cc535abbe4e15796fd26ecd45d6aa51d2bbb51ff4b6a925f', '0.1.2–0.1.3'],
  ['eda30363a9eb121a38c6daea80fe118b2c3eb274ae6d1d17d50339c529894da9', '0.1.4'],
  ['97575078fdd94d0577d734990dc9d4525c70b5e3bbe5cb5976f3be78b66f2cee', '0.1.5'],
  ['ab9bafc2a49011a5adfde0aba5ba5fc3f0f446e9ee08f32e7716146edf81a22a', '0.1.6'],
  ['a1c9fe742d43c014f9219361afad721fe734f634b92b363806e72d01c6707fff', '0.1.7'],
]);

function digest(data) {
  return createHash('sha256').update(data).digest('hex');
}

function identify(file) {
  const data = fs.readFileSync(file);
  // Preserve arbitrary bytes. A BOM or a lone CR is a local change.
  const content = data.toString('latin1').replace(/\r\n/g, '\n');
  const version = /^#![^\n]*\n\/\/ handoff-skills v(\d+\.\d+\.\d+)\n/.exec(content)?.[1];
  return { raw: digest(data), normalized: digest(Buffer.from(content, 'latin1')), version };
}

function packageFiles() {
  return SKILL_NAMES.flatMap(skill => {
    const dir = path.join(SKILLS_SOURCE_DIR, skill);
    if (!hasSkillFiles(dir)) {
      throw new Error(`Missing skill files in ${dir}. Extract the entire ZIP and try again.`);
    }
    return SKILL_FILES.map(name => {
      const src = path.join(dir, name);
      return { skill, name, src, ...identify(src) };
    });
  });
}

function inspectLocation(root, baseDir, source) {
  const skills = SKILL_NAMES.map(skill => inspectSkill(root, path.join(baseDir, skill)));
  const installed = skills.every(s => s.installed);
  const uninstall = skills.some(s => s.state === 'protected') ? 'protected'
    : skills.every(s => s.state === 'absent') ? 'absent'
    : installed ? 'ready' : 'partial';
  const blocked = { installed, uninstall, action: 'protected', willBackup: false, version: null, snapshot: null };
  if (uninstall === 'protected') return blocked;

  const files = [];
  try {
    for (const { skill, name, src, normalized } of source) {
      const dest = path.join(baseDir, skill, name);
      const inventory = skills[SKILL_NAMES.indexOf(skill)];
      const present = inventory.files?.has(dest) || false;
      // A directory in place of a managed file, a case alias, or a non-directory
      // scripts entry prevents installation but does not prevent manual removal.
      if (!present) {
        if (fs.lstatSync(dest, { throwIfNoEntry: false })) return blocked;
        const parent = fs.lstatSync(path.dirname(dest), { throwIfNoEntry: false });
        if (parent && (!parent.isDirectory() || parent.isSymbolicLink())) return blocked;
      }
      const prior = present ? identify(dest) : null;
      files.push({ skill, name, src, dest, prior, same: prior?.normalized === normalized });
    }
  } catch {
    return blocked;
  }
  const runtimes = files.filter(f => f.name !== 'SKILL.md');
  const declared = runtimes[0].prior?.version;
  const legacy = installed && LEGACY_PACKAGES.get(digest(files.map(f => f.prior.normalized).join(',')));
  const version = legacy || (declared && runtimes.every(f => f.prior?.version === declared) ? declared : null);
  const willBackup = files.some(f => f.prior && !f.same);
  const action = uninstall === 'absent' ? 'install' : files.every(f => f.same) ? 'reinstall'
    : !willBackup ? 'repair' : legacy ? 'update' : 'overwrite';
  const snapshot = digest(JSON.stringify([baseDir, skills.map(s => s.state), files.map(f => f.prior?.raw)]));
  return { installed, uninstall, version, action, willBackup, snapshot, files, skills };
}

export function uninstallSkills({
  scope = 'local',
  targets,
  homeDir = os.homedir(),
  projectDir = process.cwd(),
  dryRun = false,
  expected,
} = {}) {
  const implicit = targets === undefined;
  if (implicit) targets = ['all'];
  if (!Array.isArray(targets) || !targets.length) throw new Error('Choose at least one uninstall target.');
  if (!['global', 'local'].includes(scope)) throw new Error('Invalid uninstall scope.');
  const specs = getTargetSpecs(homeDir, projectDir);
  const keys = resolveTargets({ scope, targets, homeDir, projectDir });
  const root = path.resolve(scope === 'global' ? homeDir : projectDir);
  const planned = [];
  const removed = [];

  function inspectForRemoval(dir) {
    const skill = inspectSkill(root, dir);
    if (skill.state === 'absent') return null;
    if (skill.state === 'protected') {
      throw new Error(`Protected skill: ${dir}\nCheck for links, mounted directories, special files or missing permissions.`);
    }
    if (implicit && !matchesPackage(dir, skill)) {
      throw new Error(`Skill differs from this package: ${dir}\nUse --targets to select the apps whose skill folders and all contents you want to remove.`);
    }
    return skill;
  }

  // Check every selection before the first write, then recheck each skill.
  for (const target of keys) {
    const baseDir = path.resolve(scope === 'global' ? specs[target].globalDir : specs[target].localDir);
    for (const skill of SKILL_NAMES) {
      const dir = path.join(baseDir, skill);
      if (inspectForRemoval(dir)) planned.push({ target, skill, path: dir });
    }
  }

  // The Windows confirmation dialog must match the whole plan, even for partial installs.
  if (expected !== undefined && expected !== planned.map(r => r.target + '/' + r.skill).join(',')) {
    throw new Error('Uninstall list changed. No files changed. Review the list again.');
  }
  if (!dryRun && planned.length) {
    if (scope === 'local') ensureGitExclude(root);
    applyUninstall(root, planned, inspectForRemoval);
    removed.push(...planned);
  }
  return { scope, dryRun, planned, removed };
}

// Stage individual files so a newly created entry makes rmdir fail instead
// of deleting uninspected content. All selected clients share one rollback.
function applyUninstall(root, planned, inspectForRemoval) {
  const device = fs.lstatSync(root).dev;
  const moved = [];
  const removedDirs = [];
  function checkDir(dir) {
    let current = root;
    let entry;
    for (const part of ['', ...path.relative(root, dir).split(path.sep)]) {
      current = path.join(current, part);
      entry = fs.lstatSync(current);
      if (!entry.isDirectory() || entry.isSymbolicLink() || entry.dev !== device) {
        throw new Error(`Protected skill: ${current}`);
      }
    }
    return entry;
  }
  checkDir(root);
  const stage = fs.mkdtempSync(path.join(root, STAGE_PREFIX));
  try {
    for (const item of planned) {
      const skill = inspectForRemoval(item.path);
      if (!skill) throw new Error('Uninstall list changed during removal: ' + item.path);
      for (const file of skill.files.keys()) {
        const saved = path.join(stage, path.relative(root, file));
        fs.mkdirSync(path.dirname(saved), { recursive: true });
        checkDir(path.dirname(file));
        const entry = fs.lstatSync(file);
        if (!entry.isFile() || entry.dev !== device) throw new Error(`Protected skill: ${file}`);
        fs.renameSync(file, saved);
        moved.push({ file, saved });
      }
      for (const dir of skill.dirs.reverse()) {
        const { mode } = checkDir(dir);
        fs.rmdirSync(dir);
        removedDirs.push({ dir, mode });
      }
    }
  } catch (err) {
    const failures = [];
    for (const { dir, mode } of removedDirs.reverse()) {
      try {
        checkDir(path.dirname(dir));
        if (!fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir, { mode });
        checkDir(dir);
      } catch (rollback) { failures.push(rollback.message); }
    }
    for (const { file, saved } of moved.reverse()) {
      try {
        checkDir(path.dirname(file));
        // Both methods fail if someone wrote a replacement during uninstall.
        try { fs.linkSync(saved, file); }
        catch (linkError) {
          if (linkError.code === 'EEXIST') throw linkError;
          fs.copyFileSync(saved, file, fs.constants.COPYFILE_EXCL);
        }
      } catch (rollback) { failures.push(rollback.message); }
    }
    if (failures.length) {
      throw new Error(`${err.message}\nRollback incomplete. Check ${stage}\n${failures.join('\n')}`);
    }
    try { fs.rmSync(stage, { recursive: true, force: true }); }
    catch (cleanup) { err.message += `\nCheck staging folder ${stage}: ${cleanup.message}`; }
    throw err;
  }
  try { fs.rmSync(stage, { recursive: true, force: true }); }
  catch (err) { throw new Error(`Skills removed. Could not clean up ${stage}: ${err.message}`); }
}

export function inspectInstallations({ homeDir = os.homedir(), projectDir = process.cwd() } = {}) {
  const specs = getTargetSpecs(homeDir, projectDir);
  const report = [];
  const source = packageFiles();
  for (const [key, spec] of Object.entries(specs)) {
    const global = inspectLocation(homeDir, spec.globalDir, source);
    const local = inspectLocation(projectDir, spec.localDir, source);
    report.push({
      target: key,
      packageVersion: PACKAGE_VERSION,
      label: spec.label,
      detectedGlobal: fs.existsSync(spec.detectGlobal),
      globalDir: spec.globalDir,
      globalInstalled: global.installed,
      globalUninstall: global.uninstall,
      globalVersion: global.version,
      globalAction: global.action,
      globalWillBackup: global.willBackup,
      globalSnapshot: global.snapshot,
      detectedLocal: fs.existsSync(spec.detectLocal),
      localDir: spec.localDir,
      localInstalled: local.installed,
      localUninstall: local.uninstall,
      localVersion: local.version,
      localAction: local.action,
      localWillBackup: local.willBackup,
      localSnapshot: local.snapshot,
    });
  }
  return report;
}
