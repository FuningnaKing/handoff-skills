import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PKG_ROOT = path.resolve(__dirname, '..');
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

function copyDirRecursive(src, dest, noOverwrite) {
  fs.mkdirSync(dest, { recursive: !noOverwrite });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    if (ent.isDirectory()) {
      copyDirRecursive(s, d, noOverwrite);
    } else if (ent.isFile()) {
      fs.copyFileSync(s, d, noOverwrite ? fs.constants.COPYFILE_EXCL : 0);
    }
  }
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
  targets = [],
  homeDir = os.homedir(),
  projectDir = process.cwd(),
  dryRun = false,
  noOverwrite = false,
} = {}) {
  const specs = getTargetSpecs(homeDir, projectDir);
  const chosen = resolveTargets({ scope, targets, homeDir, projectDir });
  const installed = [];
  const pending = [];

  // Check every destination before writing to any of the detected clients.
  for (const targetKey of chosen) {
    const baseDir = scope === 'global' ? specs[targetKey].globalDir : specs[targetKey].localDir;
    const skillDirs = [];
    for (const skillName of SKILL_NAMES) {
      const srcDir = path.join(SKILLS_SOURCE_DIR, skillName);
      const destDir = path.join(baseDir, skillName);
      if (!hasSkillFiles(srcDir)) {
        throw new Error(`Missing skill files in ${srcDir}. Extract the entire ZIP and try again.`);
      }
      if (noOverwrite && fs.lstatSync(destDir, { throwIfNoEntry: false })) {
        if (!sameSkill(srcDir, destDir)) {
          throw new Error(`Existing skill differs: ${destDir}\nNo files changed. Move this folder to a backup location and retry, or choose another --targets value.`);
        }
      } else {
        pending.push({ srcDir, destDir });
      }
      skillDirs.push(destDir);
    }
    installed.push({
      target: targetKey,
      label: specs[targetKey].label,
      baseDir,
      skillDirs,
    });
  }

  if (!dryRun) {
    for (const { srcDir, destDir } of pending) {
      fs.mkdirSync(path.dirname(destDir), { recursive: true });
      copyDirRecursive(srcDir, destDir, noOverwrite);
    }
  }
  return { scope, dryRun, installed };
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

function inspectLocation(root, baseDir) {
  const skills = SKILL_NAMES.map(skill => inspectSkill(root, path.join(baseDir, skill)));
  const installed = skills.every(s => s.installed);
  const uninstall = skills.some(s => s.state === 'protected') ? 'protected'
    : skills.every(s => s.state === 'absent') ? 'absent'
    : installed ? 'ready' : 'partial';
  return { installed, uninstall };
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
  const root = scope === 'global' ? homeDir : projectDir;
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
    const baseDir = scope === 'global' ? specs[target].globalDir : specs[target].localDir;
    for (const skill of SKILL_NAMES) {
      const dir = path.join(baseDir, skill);
      if (inspectForRemoval(dir)) planned.push({ target, skill, path: dir });
    }
  }

  // The Windows confirmation dialog must match the whole plan, even for partial installs.
  if (expected !== undefined && expected !== planned.map(r => r.target + '/' + r.skill).join(',')) {
    throw new Error('Uninstall list changed. No files changed. Go back and review the list again.');
  }
  if (!dryRun) {
    for (const item of planned) {
      const skill = inspectForRemoval(item.path);
      if (!skill) continue;
      // Remove only inspected entries. A newly added file prevents rmdir.
      for (const file of skill.files.keys()) fs.unlinkSync(file);
      for (const folder of skill.dirs.reverse()) fs.rmdirSync(folder);
      removed.push(item);
    }
  }
  return { scope, dryRun, planned, removed };
}

export function inspectInstallations({ homeDir = os.homedir(), projectDir = process.cwd() } = {}) {
  const specs = getTargetSpecs(homeDir, projectDir);
  const report = [];
  for (const [key, spec] of Object.entries(specs)) {
    const global = inspectLocation(homeDir, spec.globalDir);
    const local = inspectLocation(projectDir, spec.localDir);
    report.push({
      target: key,
      label: spec.label,
      detectedGlobal: fs.existsSync(spec.detectGlobal),
      globalDir: spec.globalDir,
      globalInstalled: global.installed,
      globalUninstall: global.uninstall,
      detectedLocal: fs.existsSync(spec.detectLocal),
      localDir: spec.localDir,
      localInstalled: local.installed,
      localUninstall: local.uninstall,
    });
  }
  return report;
}
