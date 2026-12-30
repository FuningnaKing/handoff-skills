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
    if (targets.includes('all')) return allKeys;
    const chosen = [];
    for (const raw of targets) {
      const k = raw.trim().toLowerCase();
      if (!specs[k]) {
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

export function uninstallSkills({
  scope = 'local',
  targets = [],
  homeDir = os.homedir(),
  projectDir = process.cwd(),
} = {}) {
  const specs = getTargetSpecs(homeDir, projectDir);
  const keys =
    targets.length > 0
      ? resolveTargets({ scope, targets, homeDir, projectDir })
      : Object.keys(specs);
  const removed = [];

  for (const targetKey of keys) {
    const baseDir = scope === 'global' ? specs[targetKey].globalDir : specs[targetKey].localDir;
    for (const skillName of SKILL_NAMES) {
      const destDir = path.join(baseDir, skillName);
      if (fs.existsSync(destDir)) {
        fs.rmSync(destDir, { recursive: true, force: true });
        removed.push({ target: targetKey, skill: skillName, path: destDir });
      }
    }
  }

  return { scope, removed };
}

export function inspectInstallations({ homeDir = os.homedir(), projectDir = process.cwd() } = {}) {
  const specs = getTargetSpecs(homeDir, projectDir);
  const report = [];
  for (const [key, spec] of Object.entries(specs)) {
    const globalInstalled = SKILL_NAMES.every((s) => hasSkillFiles(path.join(spec.globalDir, s)));
    const localInstalled = SKILL_NAMES.every((s) => hasSkillFiles(path.join(spec.localDir, s)));
    report.push({
      target: key,
      label: spec.label,
      detectedGlobal: fs.existsSync(spec.detectGlobal),
      globalDir: spec.globalDir,
      globalInstalled,
      detectedLocal: fs.existsSync(spec.detectLocal),
      localDir: spec.localDir,
      localInstalled,
    });
  }
  return report;
}
