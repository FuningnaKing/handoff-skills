import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  archiveDoneSlot,
  checkHandoffFile,
  collectWorkspaceSnapshot,
  createOrUpdateHandoff,
  estimateTokens,
  listHandoffSlots,
  readHandoffContent,
  redactSecrets,
  resolveSlotForPickup,
  verifyHandoffDrift,
} from '../src/core.mjs';
import {
  inspectInstallations,
  installSkills,
  uninstallSkills,
} from '../src/installer.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initGitRepo(dir) {
  // Windows sandbox temp directories can be owned by the Administrators group.
  // Trust only this test's fresh directory, only for this process and its children.
  const index = Number(process.env.GIT_CONFIG_COUNT || 0);
  process.env['GIT_CONFIG_KEY_' + index] = 'safe.directory';
  process.env['GIT_CONFIG_VALUE_' + index] = fs.realpathSync(dir).split(path.sep).join('/');
  process.env.GIT_CONFIG_COUNT = String(index + 1);
  const git = (...args) =>
    execFileSync('git', args, { cwd: dir, stdio: 'ignore', windowsHide: true });
  git('init', '--template=');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test User');
  fs.writeFileSync(path.join(dir, 'app.js'), 'export const v = 1;\n', 'utf8');
  git('add', 'app.js');
  git('commit', '-m', 'initial commit');
}

test('secret redaction: masks real keys/URIs/PEM while keeping placeholders intact', () => {
  const sample = [
    'OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz123456',
    'GITHUB_TOKEN=ghp_1234567890abcdefghijklmnopqrstuv',
    'GOOGLE_KEY=AIzaSyA1234567890abcdefghijklmnopqrstuv',
    'AWS=AKIAIOSFODNN7EXAMPLE',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'DATABASE_URL=postgres://admin:SuperSecretPass99@db.internal:5432/prod',
    'REDIS_URL=redis://:RedisSecretPass88@cache.internal:6379/0',
    'CUSTOM_SECRET=my_live_secret_value_123',
    'DB_PASSWORD="my secret pass with spaces"',
    'DB_PASS="short alias spaced pass"',
    "APP_PASSWORD='another spaced pass 42'",
    'RAW_PASSWORD=unquoted spaced password 99 # trailing comment',
    '- DB_PASSWORD=bullet_secret_value_77',
    '- **API_KEY**: markdown_bold_secret_88',
    '- `AUTH_TOKEN=inline_code_secret_99`',
    '- password: "quoted markdown bullet pass"',
    '- DB_PASSWORD: unquoted colon spaced pass 99',
    '- **Password**: another colon spaced pass',
    '- **Token**: keep under 1200 tokens',
    'SAFE_PLACEHOLDER_KEY=<your-api-key>',
    'SAFE_TEMPLATE_TOKEN=${MY_TOKEN}',
    'tokensEstimate: 958',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA12345\n-----END RSA PRIVATE KEY-----',
  ].join('\n');

  const res = redactSecrets(sample);
  assert.ok(res.count >= 15, `Expected >= 15 redactions, got ${res.count}`);
  assert.doesNotMatch(res.text, /sk-proj-abcdef/);
  assert.doesNotMatch(res.text, /ghp_1234567890/);
  assert.doesNotMatch(res.text, /AIzaSyA12345/);
  assert.doesNotMatch(res.text, /AKIAIOSFODNN7EXAMPLE/);
  assert.doesNotMatch(res.text, /SuperSecretPass99/);
  assert.doesNotMatch(res.text, /RedisSecretPass88/);
  assert.doesNotMatch(res.text, /my_live_secret_value_123/);
  assert.doesNotMatch(res.text, /my secret pass with spaces/);
  assert.doesNotMatch(res.text, /short alias spaced pass/);
  assert.doesNotMatch(res.text, /another spaced pass 42/);
  assert.doesNotMatch(res.text, /unquoted spaced password 99/);
  assert.doesNotMatch(res.text, /bullet_secret_value_77/);
  assert.doesNotMatch(res.text, /markdown_bold_secret_88/);
  assert.doesNotMatch(res.text, /inline_code_secret_99/);
  assert.doesNotMatch(res.text, /quoted markdown bullet pass/);
  assert.doesNotMatch(res.text, /unquoted colon spaced pass 99/);
  assert.doesNotMatch(res.text, /another colon spaced pass/);
  assert.doesNotMatch(res.text, /MIIEpAIBAAKCAQEA12345/);
  assert.match(res.text, /- \*\*Token\*\*: keep under 1200 tokens/);
  assert.match(res.text, /SAFE_PLACEHOLDER_KEY=<your-api-key>/);
  assert.match(res.text, /SAFE_TEMPLATE_TOKEN=\$\{MY_TOKEN\}/);
  assert.match(res.text, /tokensEstimate: 958/);
  assert.match(res.text, /# trailing comment/);

  // Strict idempotency: running redactSecrets / check a second time MUST find 0 secrets (no false positive on URI_PASSWORD etc.)
  const secondPass = redactSecrets(res.text);
  assert.equal(
    secondPass.count,
    0,
    `Second redaction pass must be strictly idempotent (got ${secondPass.count}: ${secondPass.types.join(', ')})`
  );
});

test('multi-slot parallel isolation + history archiving + .git/info/exclude protection', () => {
  const repo = makeTempDir('handoff-git-');
  try {
    initGitRepo(repo);
    fs.writeFileSync(path.join(repo, 'app.js'), 'export const v = 2;\n', 'utf8');

    const slotA = createOrUpdateHandoff({
      cwd: repo,
      slot: 'auth-fix',
      title: 'Fix OAuth refresh loop',
      goal: '- Stop infinite refresh loop in auth middleware',
      verified: '- Confirmed in app.js:1',
      deadEnds: '- Tried disabling retry -> broke offline recovery',
      nextSteps: '1. Add single-flight lock around refresh()',
      errorLog: 'Error: ETIMEDOUT\n  at auth.js:42',
      now: new Date('2026-12-30T10:00:00Z'),
    });
    assert.ok(fs.existsSync(slotA.mdPath));
    assert.equal(slotA.excludedAdded, true);
    assert.equal(slotA.markdown.includes('```'), false, 'Handoff body must avoid nested triple-backtick fences for clean copy boxes');

    // Ensure .handoff is excluded via .git/info/exclude without creating .gitignore
    assert.equal(fs.existsSync(path.join(repo, '.gitignore')), false);
    const gitStatus = execFileSync('git', ['status', '--porcelain'], {
      cwd: repo,
      encoding: 'utf8',
    });
    assert.doesNotMatch(gitStatus, /\.handoff/);

    // Second parallel AI creates a separate slot without clobbering auth-fix
    const slotB = createOrUpdateHandoff({
      cwd: repo,
      slot: 'billing-ui',
      title: 'Add invoice table',
      goal: '- Render paginated invoice list',
      verified: '- API returns ISO dates',
      deadEnds: '- None yet.',
      nextSteps: '1. Wire table sorting',
      now: new Date('2026-12-30T10:05:00Z'),
    });
    assert.ok(fs.existsSync(slotA.mdPath));
    assert.ok(fs.existsSync(slotB.mdPath));

    const slots = listHandoffSlots(repo);
    assert.equal(slots.length, 2);
    assert.equal(slots[0].slot, 'billing-ui');
    assert.equal(slots[1].slot, 'auth-fix');

    // Ambiguous pickup when >1 slots and no selector
    const amb = resolveSlotForPickup(repo, '');
    assert.equal(amb.status, 'ambiguous');
    assert.equal(amb.slots.length, 2);

    // Select by numeric index or partial name
    assert.equal(resolveSlotForPickup(repo, '2').slot.slot, 'auth-fix');
    assert.equal(resolveSlotForPickup(repo, 'billing').slot.slot, 'billing-ui');

    // Re-updating auth-fix archives previous version into history/
    const slotA2 = createOrUpdateHandoff({
      cwd: repo,
      slot: 'auth-fix',
      title: 'Fix OAuth refresh loop (round 2)',
      goal: '- Lock added, tests pending',
      verified: '- Confirmed in app.js:1',
      deadEnds: '- Tried disabling retry',
      nextSteps: '1. Run npm test',
      now: new Date('2026-12-30T10:10:00Z'),
    });
    assert.ok(slotA2.archivedPath && fs.existsSync(slotA2.archivedPath));

    // Archive completed slot cleanly
    const done = archiveDoneSlot(repo, 'billing-ui');
    assert.equal(done.ok, true);
    assert.equal(fs.existsSync(slotB.mdPath), false);
    assert.equal(listHandoffSlots(repo).length, 1);

    // Single remaining slot auto-matches with empty selector
    const single = resolveSlotForPickup(repo, '');
    assert.equal(single.status, 'matched');
    assert.equal(single.slot.slot, 'auth-fix');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('drift detection: CLEAN right after snap, DRIFTED after file edit or new dirty file', () => {
  const repo = makeTempDir('handoff-drift-');
  try {
    initGitRepo(repo);
    fs.writeFileSync(path.join(repo, 'app.js'), 'export const v = 10;\n', 'utf8');

    createOrUpdateHandoff({
      cwd: repo,
      slot: 'perf-opt',
      goal: '- Optimize parser',
      deadEnds: '- Regex lookbehind slowed Node 18',
      nextSteps: '1. Benchmark loop',
    });

    const clean = verifyHandoffDrift(repo, 'perf-opt');
    assert.equal(clean.ok, true);
    assert.equal(clean.status, 'CLEAN');
    assert.equal(clean.drifted, false);

    // Mutate tracked file + add an untracked file
    fs.writeFileSync(path.join(repo, 'app.js'), 'export const v = 999;\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'extra.js'), 'console.log(1);\n', 'utf8');

    const drifted = verifyHandoffDrift(repo, 'perf-opt');
    assert.equal(drifted.ok, true);
    assert.equal(drifted.status, 'DRIFTED');
    assert.deepEqual(drifted.changedFiles, ['app.js']);
    assert.deepEqual(drifted.newDirtyFiles, ['extra.js']);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('check audit: fails on unredacted secret, fixes in place with --fix, works in non-Git dirs', () => {
  const dir = makeTempDir('handoff-nongit-');
  try {
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello world\n', 'utf8');
    const created = createOrUpdateHandoff({
      cwd: dir,
      slot: 'solo-task',
      goal: '- Ship MVP',
      verified: '- notes.txt present',
      deadEnds: '- None yet.',
      nextSteps: '1. Finish tests',
    });

    // Simulate an agent accidentally writing a raw key into the markdown file
    fs.appendFileSync(created.mdPath, '\nDebug key: sk-proj-99999999999999999999999999\n', 'utf8');

    const failCheck = checkHandoffFile(dir, 'solo-task', { fix: false });
    assert.equal(failCheck.ok, false);
    assert.equal(failCheck.secretsFound, 1);
    assert.doesNotMatch(JSON.stringify(failCheck), /sk-proj-99999/);
    assert.match(fs.readFileSync(created.mdPath, 'utf8'), /sk-proj-99999/);

    const fixedCheck = checkHandoffFile(dir, 'solo-task', { fix: true, refreshMeta: true });
    assert.equal(fixedCheck.ok, true);
    assert.equal(fixedCheck.secretsFixed, 1);
    assert.doesNotMatch(fs.readFileSync(created.mdPath, 'utf8'), /sk-proj-99999/);
    assert.ok(estimateTokens(fixedCheck.content) > 20);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('regression: non-Git workspace newly added file triggers DRIFTED on verify', () => {
  const dir = makeTempDir('handoff-nongit-drift-');
  try {
    fs.writeFileSync(path.join(dir, 'existing.js'), 'export const a = 1;\n', 'utf8');
    createOrUpdateHandoff({
      cwd: dir,
      slot: 'nongit-slot',
      goal: '- Track non-Git files',
      deadEnds: '- None yet.',
      nextSteps: '1. Add module',
    });

    const before = verifyHandoffDrift(dir, 'nongit-slot');
    assert.equal(before.status, 'CLEAN');
    assert.equal(before.drifted, false);

    // Add a brand new file inside the non-Git project after handoff
    fs.writeFileSync(path.join(dir, 'brand_new.js'), 'export const b = 2;\n', 'utf8');

    const after = verifyHandoffDrift(dir, 'nongit-slot');
    assert.equal(after.status, 'DRIFTED');
    assert.equal(after.drifted, true);
    assert.deepEqual(after.newDirtyFiles, ['brand_new.js']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('regression: non-Git workspace >20 files detects modification & deletion of older files', () => {
  const dir = makeTempDir('handoff-nongit-many-');
  try {
    const baseTime = Date.now() - 100000;
    for (let i = 1; i <= 28; i++) {
      const f = path.join(dir, `file_${String(i).padStart(2, '0')}.txt`);
      fs.writeFileSync(f, `content-${i}\n`, 'utf8');
      const t = new Date(baseTime + i * 1000);
      fs.utimesSync(f, t, t); // file_01 is oldest (rank #28, outside top 20!)
    }

    createOrUpdateHandoff({
      cwd: dir,
      slot: 'many-files',
      goal: '- Track >20 non-Git files',
      deadEnds: '- None yet.',
      nextSteps: '1. Verify older files',
    });

    assert.equal(verifyHandoffDrift(dir, 'many-files').status, 'CLEAN');

    // Modify the oldest file (#28) and delete the second-oldest file (#27)
    fs.writeFileSync(path.join(dir, 'file_01.txt'), 'mutated-oldest\n', 'utf8');
    fs.unlinkSync(path.join(dir, 'file_02.txt'));

    const drift = verifyHandoffDrift(dir, 'many-files');
    assert.equal(drift.status, 'DRIFTED');
    assert.equal(drift.drifted, true);
    assert.deepEqual(drift.changedFiles, ['file_01.txt']);
    assert.deepEqual(drift.deletedFiles, ['file_02.txt']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('all three entry points refuse unsafe check --copy and sanitize explicit copies and reads', () => {
  const dir = makeTempDir('handoff-sec-copy-');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const hook = fileURLToPath(new URL('./clipboard-fixture.cjs', import.meta.url));
  const log = path.join(dir, 'clipboard.txt');
  try {
    const created = createOrUpdateHandoff({
      cwd: dir,
      slot: 'sec-test',
      goal: '- Security check\n  - **项目**: `D:\\工作区\\my app`\n  - `node --test "tests/**/*.mjs"`',
      deadEnds: '- None yet.',
      nextSteps: '1. Verify check refuses copy',
    });
    createOrUpdateHandoff({ cwd: dir, slot: 'other' }); // --plain must not swallow the selector.
    for (const entry of ['bin/handoff-skills.mjs', 'skills/handoff/scripts/handoff.mjs', 'skills/pickup/scripts/handoff.mjs']) {
      const run = (...args) => spawnSync(process.execPath,
        ['--require', hook, path.join(root, entry), ...args, '--dir', dir],
        { encoding: 'utf8', windowsHide: true, env: { ...process.env, CLIP_LOG: log } });
      const unsafe = created.markdown + '\n- **Password:** `DummyValue9988`\n';
      fs.writeFileSync(created.mdPath, unsafe);
      fs.writeFileSync(log, 'untouched');
      assert.equal(run('check', 'other', '--copy', 'false').status, 0);
      assert.equal(fs.readFileSync(log, 'utf8'), 'untouched', entry);
      const proc = run('check', 'sec-test', '--copy', '--json');
      assert.equal(proc.status, 1, entry);
      const parsed = JSON.parse(proc.stdout);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.copied, false);
      assert.equal(parsed.blockedCopy, true);
      assert.equal(fs.readFileSync(log, 'utf8'), 'untouched');
      const safe = unsafe.replace('DummyValue9988', '[REDACTED:SECRET]');
      assert.equal(run('read', 'sec-test').stdout.replace(/\r\n/g, '\n'), safe);
      assert.equal(JSON.parse(run('read', 'sec-test', '--json').stdout).content, safe);
      assert.equal(run('copy', 'sec-test').status, 0);
      assert.equal(fs.readFileSync(log, 'utf8'), safe);
      const plain = JSON.parse(run('read', 'sec-test', '--plain', '--json').stdout).content;
      assert.match(plain, /^slot: sec-test/m);
      assert.match(plain, /^1 · Goal & Current State/m);
      assert.match(plain, /Password: \[REDACTED:SECRET\]/);
      assert.ok(plain.includes('项目: D:\\工作区\\my app'));
      assert.ok(plain.includes('node --test "tests/**/*.mjs"'));
      assert.doesNotMatch(plain, /<!--|-->/);
      assert.doesNotMatch(plain.replace('tests/**/*.mjs', ''), /\*\*/);
      assert.doesNotMatch(plain, /DummyValue9988|^---$|^[ \t]+|^#|`|&#x20;/m);
      assert.equal(fs.readFileSync(log, 'utf8'), safe);
      assert.equal(run('copy', '--plain', 'sec-test').status, 0);
      assert.equal(fs.readFileSync(log, 'utf8'), plain);
      assert.equal(fs.readFileSync(created.mdPath, 'utf8'), unsafe);
      fs.appendFileSync(created.mdPath, 'LEAK=sk-proj-secretvaluemustneverbecopied12345\n');
      assert.equal(run('check', 'sec-test', '--copy').status, 1);
      assert.equal(run('check', 'sec-test', '--fix', '--copy').status, 0);
      assert.equal(fs.readFileSync(log, 'utf8'), safe + 'LEAK=[REDACTED:API_KEY]\n');
      assert.equal(fs.readFileSync(created.mdPath, 'utf8'), fs.readFileSync(log, 'utf8'));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('credential values can contain mixed quotes, escaped quotes and Markdown delimiters', () => {
  for (const line of [
    '- **Password:** DummyValue9988',
    '- Password: `DummyValue9988`',
    '- **Password**: `DummyValue9988`',
    '- **Password:** `DummyValue9988`',
    'DB_PASSWORD="dog\'s DummyValue9988"',
    'DB_PASSWORD="some \\"quotes\\" DummyValue9988"',
    "DB_PASS='double \"quotes\" DummyValue9988'",
    'DB_PASS=one#DummyValue9988',
    'Password:DummyValue9988',
    '{"password": "dog\'s DummyValue9988", "pass":"DummyValue9988"}',
    'DB_PASSWORD="unclosed DummyValue9988',
    '- `TOKEN`: `DummyValue9988`',
    'PASS=DummyValue9988 and sk-proj-abcdefghijklmnopqrstuvwxyz123456',
    'Note: DB_PASSWORD=DummyValue9988',
    '- **Goal**: Password: DummyValue9988',
    'DB_PASSWORD="DummyValue9988\\',
  ]) {
    const r = redactSecrets(line);
    assert.doesNotMatch(r.text, /DummyValue9988/, line);
    assert.equal(redactSecrets(r.text).count, 0, line);
  }
  const prose = '- **Token**: estimated at 1000 tokens\n- **Token**: keep under 1200 tokens';
  assert.equal(redactSecrets(prose).text, prose);
  const json = '{"password":"dog\'s DummyValue9988","pass":"DummyValue9988","version":2}';
  assert.equal(JSON.parse(redactSecrets(json).text).version, 2);
});

function workspace(t) {
  const cwd = makeTempDir('handoff-test-');
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

test('filtered matches keep full-list numbers for read and done across all runners', (t) => {
  for (const file of ['bin/handoff-skills.mjs', 'skills/handoff/scripts/handoff.mjs', 'skills/pickup/scripts/handoff.mjs']) {
    const cwd = workspace(t);
    const script = fileURLToPath(new URL('../' + file, import.meta.url));
    const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', windowsHide: true });
    for (const [i, slot] of ['bug-api', 'bug-web', 'release'].entries()) {
      createOrUpdateHandoff({ cwd, slot, now: new Date(100000 + 1000 * i) });
    }
    const matches = run('read', 'bug');
    assert.match(matches.stdout, /\[2\] bug-web/);
    assert.match(matches.stdout, /\[3\] bug-api/);
    assert.doesNotMatch(matches.stdout, /read 1\b/);
    assert.deepEqual(resolveSlotForPickup(cwd, 'bug').slots.map(s => s.index), [2, 3]);
    assert.equal(JSON.parse(run('read', '2', '--json').stdout).slot.slot, 'bug-web');
    assert.equal(JSON.parse(run('done', '2', '--json').stdout).slot, 'bug-web');
    assert.deepEqual(listHandoffSlots(cwd).map(s => s.slot), ['release', 'bug-api']);
  }
});

test('numeric names are addressable explicitly and invalid indexes never match by substring', (t) => {
  const cwd = workspace(t);
  const numeric = createOrUpdateHandoff({ cwd, slot: '1', now: new Date(100000) });
  createOrUpdateHandoff({ cwd, slot: 'version-99', now: new Date(200000) });
  assert.equal(resolveSlotForPickup(cwd, '1').slot.slot, 'version-99');
  fs.appendFileSync(numeric.mdPath, '\nPassword: DummyValue9988\n');
  const hook = fileURLToPath(new URL('./clipboard-fixture.cjs', import.meta.url));
  const cli = fileURLToPath(new URL('../bin/handoff-skills.mjs', import.meta.url));
  const copied = spawnSync(process.execPath, ['--require', hook, cli, 'copy', 'name:1'], {
    cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, CLIP_LOG: path.join(cwd, 'clipboard.txt') },
  });
  assert.equal(copied.status, 0);
  assert.match(copied.stderr, /check name:1 --fix/);
  assert.equal(archiveDoneSlot(cwd, '99').ok, false);
  assert.equal(archiveDoneSlot(cwd, 'name:1').slot, '1');
  assert.equal(archiveDoneSlot(cwd, 'name:1').ok, false);
});

test('exact imported filename and metadata survive normalization collisions in either sort order', (t) => {
  for (const importedTime of [100, 300]) {
    const cwd = workspace(t);
    const sibling = createOrUpdateHandoff({ cwd, slot: 'sprint-1', now: new Date(200000) });
    const imported = path.join(cwd, '.handoff/sprint.1.md');
    const meta = path.join(cwd, '.handoff/.meta/sprint.1.json');
    fs.writeFileSync(imported, 'imported');
    fs.utimesSync(imported, importedTime, importedTime);
    fs.writeFileSync(meta, '{"title":"import"}');
    assert.equal(resolveSlotForPickup(cwd, 'sprint.1').slot.mdPath, imported);
    const result = archiveDoneSlot(cwd, 'sprint.1');
    assert.equal(fs.readFileSync(result.archivedPath, 'utf8'), 'imported');
    assert.equal(fs.existsSync(imported) || fs.existsSync(meta), false);
    assert.ok(fs.existsSync(sibling.mdPath) && fs.existsSync(sibling.metaPath));
  }
});

test('project backups and staging stay out of Git and workspace snapshots', (t) => {
  for (const useGit of [true, false]) {
    const cwd = workspace(t);
    const projectDir = path.join(cwd, 'nested');
    fs.mkdirSync(projectDir);
    const git = (...args) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' });
    const exclude = path.join(cwd, '.git/info/exclude');
    const existing = '.handoff/\n.codex/';
    if (useGit) {
      initGitRepo(cwd);
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.writeFileSync(exclude, existing);
    }
    const options = { projectDir, targets: ['codex'] };
    installSkills({ ...options, dryRun: true });
    if (useGit) assert.equal(fs.readFileSync(exclude, 'utf8'), existing);
    installSkills(options);
    fs.writeFileSync(path.join(projectDir, '.codex/skills/handoff/SKILL.md'), 'mine');
    const { backupDir } = installSkills(options);
    const backup = path.join(backupDir, 'codex/handoff/SKILL.md');
    const temp = path.join(projectDir, '.handoff-skills-tmp-abc123');
    fs.mkdirSync(temp);
    fs.writeFileSync(path.join(temp, 'original'), 'mine');
    if (useGit) {
      assert.doesNotMatch(git('add', '--dry-run', '-A'), /handoff-skills-/);
      assert.equal(fs.readFileSync(exclude, 'utf8').split('.handoff-skills-backups/').length, 2);
      git('add', '-f', '--', path.relative(cwd, backup));
    }
    const snapshot = collectWorkspaceSnapshot(cwd);
    assert.doesNotMatch(JSON.stringify([snapshot.knownFiles, snapshot.fileHashes, snapshot.diffStat]), /handoff-skills-/);
    const note = createOrUpdateHandoff({ cwd, slot: 'review' });
    assert.doesNotMatch(fs.readFileSync(note.mdPath, 'utf8'), /handoff-skills-/);
  }
});

test('handoff saves a checked Markdown file without printing the body or writing the clipboard', (t) => {
  const dir = workspace(t);
  const cwd = path.join(dir, '交接 demo');
  fs.mkdirSync(cwd);
  const notePath = path.join(cwd, '.handoff', 'auth-fix.md');
  const log = path.join(dir, 'clipboard.txt');
  const hook = fileURLToPath(new URL('./clipboard-fixture.cjs', import.meta.url));
  const script = fileURLToPath(new URL('../skills/handoff/scripts/handoff.mjs', import.meta.url));
  const run = (...args) => execFileSync(process.execPath, ['--require', hook, script, ...args, '--dir', cwd], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, CLIP_LOG: log, CLIP_FAILURE: '0' },
  });
  const check = () => JSON.parse(run('check', 'auth-fix', '--fix', '--max-tokens', '1200', '--json'));
  const saved = run('snap', 'auth-fix', '--title', '修复登录', '--agent', 'test');
  assert.ok(saved.includes(notePath));
  assert.doesNotMatch(saved, /修复登录|## 1\.|<!--/);
  assert.match(check().warnings.join('\n'), /unfilled template/i);

  const sections = ['- 检查登录状态', '- 本轮只改测试', '- DB_PASSWORD=DummyValue9988',
    '- 旧会话会跳过登录，改用独立会话已验证', '- 未尝试其他方案', '1. 补登录测试'];
  const template = fs.readFileSync(notePath, 'utf8');
  fs.writeFileSync(notePath, template.replace(/<!--.*?-->/g, () => sections.shift()));
  assert.deepEqual(sections, []);
  const result = check();
  assert.equal(result.ok, true);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.mdPath, notePath);
  assert.equal(result.copied, false);
  assert.doesNotMatch(JSON.stringify(result), /检查登录状态|DummyValue9988/);
  const note = fs.readFileSync(result.mdPath, 'utf8');
  assert.equal(result.tokensEstimate, estimateTokens(note));
  assert.match(note, /检查登录状态/);
  assert.match(note, /^## .*Prior User Instructions.*\n- 本轮只改测试$/m);
  assert.match(note, /^## .*Pitfalls & Workarounds\n- 旧会话会跳过登录，改用独立会话已验证$/m);
  assert.match(note, /\[REDACTED:SECRET\]/);
  assert.doesNotMatch(note, /DummyValue9988|<!--/);
  assert.equal(verifyHandoffDrift(cwd, 'auth-fix').status, 'CLEAN');
  assert.equal(fs.existsSync(log), false);
});

test('new sections warn until filled, stay out of metadata and do not copy stale instructions into a fresh snapshot', (t) => {
  const cwd = workspace(t);
  const options = { cwd, slot: 'demo', goal: 'Review labels', verified: 'Current label is Submit',
    deadEnds: 'No rejected approaches', nextSteps: 'Preview the change' };
  const fields = { userInstructions: 'Only discuss wording\nDB_PASSWORD=DemoPassword9988',
    pitfalls: 'Long labels wrap at 320px\nAPI_KEY=DummySecret3344' };
  const full = createOrUpdateHandoff({ ...options, ...fields });
  assert.deepEqual(checkHandoffFile(cwd, 'demo').warnings, []);
  assert.doesNotMatch(fs.readFileSync(full.metaPath, 'utf8'), /Only discuss wording|Long labels|DemoPassword9988|DummySecret3344/);
  assert.equal(full.secretsRedacted, 2);
  assert.doesNotMatch(full.markdown, /DemoPassword9988|DummySecret3344/);
  for (const key of Object.keys(fields)) {
    const note = createOrUpdateHandoff({ ...options, ...fields, [key]: '  ' });
    assert.match(checkHandoffFile(cwd, 'demo').warnings.join('\n'), /unfilled template/i);
    const plain = readHandoffContent(note.mdPath, true).text;
    assert.doesNotMatch(plain, /<!--|-->/);
    assert.ok(!plain.includes(fields[key].split('\n')[0]));
  }
  createOrUpdateHandoff({ cwd, slot: 'legacy', rawMarkdown:
    '## 1. Goal & Current State\nReview\n## 3. Dead Ends (DO NOT RETRY)\nNone\n## 4. Exact Next Steps\nCheck\n' });
  assert.deepEqual(checkHandoffFile(cwd, 'legacy').warnings, []);
});

test('check distinguishes pitfalls from dead ends and catches deleted or empty sections in seven-section notes', (t) => {
  const cwd = workspace(t);
  const { mdPath, markdown } = createOrUpdateHandoff({ cwd, slot: 'demo', goal: 'Review',
    userInstructions: 'Discuss only', verified: 'Submit', pitfalls: 'Wraps', deadEnds: 'None', nextSteps: 'Try Save',
    errorLog: '## 2. Prior User Instructions\nold\n## 4. Pitfalls\nold' });
  const check = text => {
    fs.writeFileSync(mdPath, text);
    return checkHandoffFile(cwd, 'demo').warnings;
  };
  for (const [section, label] of [[2, 'Prior User Instructions'], [4, 'Pitfalls']]) {
    const block = markdown.split('\n\n').find(part => part.startsWith('## ' + section + '.'));
    assert.ok(block);
    for (const replacement of ['', block.split('\n')[0] + '\n  ']) {
      const warnings = check(markdown.replace(block, replacement));
      assert.equal(warnings.length, 1);
      assert.ok(warnings[0].includes(label));
    }
  }
  const stripped = markdown.replace(/^## 2\..*\n.*\n/m, '').replace(/^## 4\..*\n.*\n/m, '');
  assert.ok(stripped.includes('> ## 2. Prior User Instructions\n> old\n> ## 4. Pitfalls\n> old'));
  const missing = ['Missing recommended section: "Prior User Instructions"', 'Missing recommended section: "Pitfalls"'];
  assert.deepEqual(check(stripped), missing);
  // Pasting raw output into the snapshot can remove the generated quote markers.
  assert.deepEqual(check(stripped.replace(/^> /gm, '')), missing);
  const zh = '## 1. 目标\n审查\n## 2. 用户嘱咐\n只讨论\n## 4. 踩过的坑与解决办法\n换行\n## 6. 下一步\n预览\n';
  assert.deepEqual(check(zh), ['Missing recommended section: "Dead Ends"']);
  assert.deepEqual(check(zh.replace('## 6.', '## 5. 失败方案\n无\n## 6.').replaceAll('\n', '\r\n')), []);
  assert.deepEqual(check('## 1. 目标\n审查\n## 3. 踩过的坑\n无\n## 4. 下一步\n预览\n'), []);
});

test('check ignores headings in examples, comments and logs, and flags comment-only sections', t => {
  const cwd = workspace(t);
  const { mdPath, markdown } = createOrUpdateHandoff({ cwd, slot: 'audit', goal: 'Review',
    userInstructions: 'Discuss only', verified: 'Submit', pitfalls: 'Wraps', deadEnds: 'None', nextSteps: 'Preview' });
  const check = text => {
    fs.writeFileSync(mdPath, text);
    return checkHandoffFile(cwd, 'audit').warnings;
  };
  const missing = markdown.replace(/^## 4\..*\nWraps\n/m, '');
  for (const [start, end] of [['<!--', '-->'], ['~~~md', '~~~'], ['````md', '````']]) {
    const example = [start, '## 4. Pitfalls', 'sample', end].join('\n');
    assert.deepEqual(check(missing.replace('Submit', example)), ['Missing recommended section: "Pitfalls"']);
  }
  assert.deepEqual(check(markdown.replace('Discuss only', '<!-- TODO -->\n<!-- pending\nreview -->')),
    ['Empty recommended section: "Prior User Instructions"']);
  assert.deepEqual(check(markdown.replace('Wraps', '<!-- note --> None <!-- done -->')), []);
  assert.deepEqual(check(markdown + '\n> <!-- Fill in example -->'), []);
  assert.deepEqual(check(markdown.replace('Submit', '~~~\n<!-- Fill in example -->\n~~~')), []);
  assert.deepEqual(check(markdown.replace('Submit', 'Use `<!--` to start a comment')), []);
});

test('check recognizes modern unnumbered sections while accepting older Chinese headings', t => {
  const cwd = workspace(t);
  const { mdPath, markdown } = createOrUpdateHandoff({ cwd, slot: 'audit', goal: 'Review',
    userInstructions: 'Discuss only', verified: 'Submit', pitfalls: 'Wraps', deadEnds: 'None', nextSteps: 'Preview' });
  const check = text => {
    fs.writeFileSync(mdPath, text.replaceAll('\n', '\r\n'));
    return checkHandoffFile(cwd, 'audit').warnings;
  };
  const plain = markdown.replace(/^## \d+\. /gm, '## ');
  const missing = plain.replace(/^## Pitfalls.*\nWraps\n/m, '');
  assert.deepEqual(check(missing + '## Pitfalls\nlog'), ['Missing recommended section: "Pitfalls"']);
  assert.deepEqual(check(plain.replace(/^## Prior User.*\nDiscuss only\n/m, '')),
    ['Missing recommended section: "Prior User Instructions"']);
  assert.deepEqual(check('## 目标\n继续\n## 用户之前的嘱咐\n无\n## 踩过的坑\n无\n## 下一步\n测试'),
    ['Missing recommended section: "Dead Ends"']);
  assert.deepEqual(check('## 目标\n继续\n## 踩过的坑\n无\n## 下一步\n测试'), []);
});

test('redaction handles Chinese punctuation and sensitive URL parameters without losing adjacent data', () => {
  for (const input of ['日志：DB_PASSWORD=DemoSecret', '注意，密码：DemoSecret', '“密码”：DemoSecret',
    'note:DB_PASSWORD=DemoSecret', '链接：https://example.test/?access_token=DemoSecret&view=1',
    'https://example.test/?view=1&api_key=DemoSecret#tab', 'https://example.test/#token=DemoSecret',
    'https://demo:p@ss,DemoSecret@example.test/api', 'https://demo:p@ss;DemoSecret@example.test/api']) {
    const result = redactSecrets(input);
    assert.doesNotMatch(result.text, /DemoSecret/, input);
    assert.equal(redactSecrets(result.text).count, 0, input);
  }
  const url = '[open](https://example.test/?token=abc&view=1&password=xyz#tab) keep';
  assert.equal(redactSecrets(url).text, '[open](https://example.test/?token=[REDACTED:SECRET]&view=1&password=[REDACTED:SECRET]#tab) keep');
  const safe = 'https://example.test/?max_tokens=100&token_count=20&value=abc';
  assert.equal(redactSecrets(safe).text, safe);
});

test('redaction covers encoded parameter names, Chinese labels and adjacent Markdown', () => {
  for (const key of ['api%5Fkey', '%74oken', 'access%2Dtoken', '%E5%AF%86%E7%A0%81', 'api+key']) {
    const prefix = 'https://example.test/?bad%ZZ=x&amp;' + key + '=';
    const result = redactSecrets(prefix + 'DemoSecret&view=1#tab');
    assert.equal(result.text, prefix + '[REDACTED:SECRET]&view=1#tab');
    assert.equal(redactSecrets(result.text).count, 0);
  }
  for (const line of ['标题：**密码**：DemoSecret', '标题：**密码：** DemoSecret',
    '提示：**API_KEY**=DemoSecret', '请注意，密码是：DemoSecret', '请把数据库密码改为：DemoSecret',
    '访问令牌设置为：DemoSecret', '密钥为：DemoSecret']) {
    const result = redactSecrets(line);
    assert.equal(result.text, line.replace('DemoSecret', '[REDACTED:SECRET]'));
    assert.equal(redactSecrets(result.text).count, 0);
  }
  for (const safe of ['https://e.test/?token%5Fcount=2&bad%ZZ=3', '标题：**注意**：继续', '密码是否有效：否']) {
    assert.equal(redactSecrets(safe).text, safe);
  }
});

test('redaction treats explicit JSON authorization values as a complete credential', () => {
  for (const value of ['DemoSecret', ['Basic DemoSecret'], { nested: 'DemoSecret' },
    'Bearer abc DemoSecret', 'Basic abc, DemoSecret', 'Custom DemoSecret', 918273645]) {
    for (const indent of [0, 2]) {
      const headers = { Authorization: value, 'Content-Type': 'text/plain' };
      const result = redactSecrets(JSON.stringify({ headers, version: 2 }, null, indent));
      assert.doesNotMatch(result.text, /DemoSecret|918273645/);
      const log = JSON.parse(result.text);
      assert.equal(log.version, 2);
      assert.equal(log.headers['Content-Type'], 'text/plain');
      assert.equal(redactSecrets(result.text).count, 0);
    }
  }
  for (const safe of ['Basic <your-credentials>', 'Bearer ${MY_TOKEN}', '<your-token>', '[REDACTED:SECRET]', null, '']) {
    const log = JSON.stringify({ Authorization: safe });
    assert.deepEqual(redactSecrets(log), { text: log, count: 0, types: [] });
  }
});

test('redaction scopes name/value header pairs to their own JSON objects', () => {
  const headers = [
    { name: 'Authorization', value: 'Bearer DemoSecret', comment: 'keep' },
    { name: 'Accept', value: 'text/plain' },
    { value: 'DemoSecret', name: 'proxy-authorization' },
    { name: 'authorization', info: { value: 'keep' }, value: ['Basic DemoSecret'] },
    { key: 'Authorization', value: 'Basic DemoSecret' },
  ];
  for (const indent of [0, 2]) {
    const log = JSON.stringify({ headers, value: 'outer' }, null, indent);
    for (const input of [log, JSON.stringify({ msg: log })]) {
      const result = redactSecrets(input);
      assert.doesNotMatch(result.text, /DemoSecret/);
      const parsed = JSON.parse(result.text);
      const data = parsed.msg ? JSON.parse(parsed.msg) : parsed;
      assert.equal(data.value, 'outer');
      assert.deepEqual(data.headers[1], headers[1]);
      assert.equal(data.headers[0].comment, 'keep');
      assert.equal(data.headers[3].info.value, 'keep');
      assert.equal(redactSecrets(result.text).count, 0);
    }
  }
});

test('redaction handles multiline JSON in Markdown quotes during reads and check --fix', t => {
  const cwd = workspace(t);
  const { mdPath } = createOrUpdateHandoff({ cwd, slot: 'quoted', goal: 'Review' });
  for (const key of ['password', 'Authorization']) {
    for (const value of [['DemoSecret'], { inner: 'DemoSecret' }, 'DemoSecret']) {
      const json = JSON.stringify({ [key]: value, keep: '中文' }, null, 2);
      const input = json.replace(/^/gm, '> ');
      fs.writeFileSync(mdPath, input);
      const result = readHandoffContent(mdPath);
      assert.doesNotMatch(result.text, /DemoSecret/);
      assert.equal(JSON.parse(result.text.replace(/^> /gm, '')).keep, '中文');
      assert.equal(checkHandoffFile(cwd, 'quoted').ok, false);
      checkHandoffFile(cwd, 'quoted', { fix: true });
      assert.equal(fs.readFileSync(mdPath, 'utf8'), result.text);
      assert.equal(redactSecrets(result.text).count, 0);
    }
  }
});

test('redaction respects curl header argument boundaries and escaped quotes', () => {
  for (const [open, header, close] of [
    ['"', 'Proxy-Authorization: Custom DemoSecret', '"'],
    ["'", 'Authorization: Digest username="demo", response="DemoSecret"', "'"],
    ["'", 'Authorization: Bearer abc DemoSecret', "'"],
    ['"', 'Authorization: Custom a\\"DemoSecret', '"'],
    ['"', 'Authorization: Custom DemoSecret', '"'],
  ]) {
    const tail = close + ' -H "Accept: text/plain" https://example.test';
    const result = redactSecrets('curl -H ' + open + header + tail);
    assert.doesNotMatch(result.text, /DemoSecret/);
    assert.ok(result.text.endsWith(tail), result.text);
    assert.equal(redactSecrets(result.text).count, 0);
  }
});

test('redaction still handles namespaced JSON authorization keys', () => {
  for (const key of ['X-Authorization', 'headers.Authorization', 'proxyAuthorization']) {
    const input = JSON.stringify({ [key]: 'Basic DemoSecret', keep: 42 });
    const result = redactSecrets(input);
    assert.deepEqual(JSON.parse(result.text), { [key]: 'Basic [REDACTED:AUTH_CREDENTIAL]', keep: 42 });
    assert.equal(redactSecrets(result.text).count, 0);
  }
});

test('redaction masks Markdown and folded authorization headers without losing their layout', () => {
  for (const label of ['**Authorization**: ', '**Authorization:** ', '`Authorization`：',
    '**Proxy-Authorization：** ', 'Authorization:\n  ', '> Authorization:\r\n>   ']) {
    const result = redactSecrets(label + 'Bearer DemoSecret，继续');
    assert.equal(result.text, label + 'Bearer [REDACTED:BEARER_TOKEN]，继续');
    assert.equal(redactSecrets(result.text).count, 0);
    assert.equal(redactSecrets(label + 'Basic <your-token>').text, label + 'Basic <your-token>');
  }
  for (const value of ['abc DemoSecret', 'Abcdefgh1234567890 DemoSecret', '\n  DemoSecret', '\r\n>   DemoSecret']) {
    const result = redactSecrets('Authorization: Bearer ' + value + '\nDone');
    assert.doesNotMatch(result.text, /DemoSecret/);
    assert.ok(result.text.endsWith('\nDone'));
    assert.equal(redactSecrets(result.text).count, 0);
  }
  for (const [value, expected] of [
    ['"DemoSecret" next', '"[REDACTED:BEARER_TOKEN]" next'],
    ['DemoSecret status=200', '[REDACTED:BEARER_TOKEN] status=200'],
    ['DemoSecret  Content-Type: text/plain', '[REDACTED:BEARER_TOKEN]  Content-Type: text/plain'],
    ['DemoSecret，继续', '[REDACTED:BEARER_TOKEN]，继续'],
  ]) {
    const result = redactSecrets('Authorization: Bearer ' + value);
    assert.equal(result.text, 'Authorization: Bearer ' + expected);
    assert.equal(redactSecrets(result.text).count, 0);
  }
  for (const safe of ['Authorization:\n## Next', 'Authorization:\n\n  Context', 'Authorization: Bearer\nDone']) {
    assert.equal(redactSecrets(safe).text, safe);
  }
});

test('explicit authorization headers are masked in short and JSON forms', () => {
  for (const scheme of ['Basic', 'Bearer', 'Token', 'ApiKey', 'Digest']) {
    const value = scheme === 'Digest' ? 'username="demo", response="DemoSecret"' : 'Ab12';
    const header = scheme + ' ' + value;
    const json = JSON.stringify({ Authorization: header, version: 2 });
    for (const input of [json, 'Authorization: ' + header]) {
      const result = redactSecrets(input);
      assert.doesNotMatch(result.text, /Ab12|DemoSecret/, input);
      assert.equal(redactSecrets(result.text).count, 0, input);
      if (input === json) assert.equal(JSON.parse(result.text).version, 2);
    }
  }
  for (const safe of ['Bearer mode', 'Authorization: Basic <your-token>',
    '{"Authorization":"Bearer ${MY_TOKEN}"}', 'Authorization: Token [REDACTED:AUTH_CREDENTIAL]']) {
    assert.equal(redactSecrets(safe).text, safe);
  }
});

test('redaction preserves fields after quoted headers and masks credentials inside nested links', () => {
  for (const input of [
    'Authorization: Basic `DemoSecret`',
    'Authorization: ApiKey id:DemoSecret',
    'Authorization: Bearer "DemoSecret" next',
    'https://example.test/?next=https://login.test/?token=DemoSecret&after=1',
    'https://example.test/?a=1&amp;api_key=DemoSecret&after=1',
    'https://example.test/?token=one&token=DemoSecret&after=1',
  ]) {
    const result = redactSecrets(input);
    assert.doesNotMatch(result.text, /DemoSecret/, input);
    assert.equal(redactSecrets(result.text).count, 0, input);
    if (input.includes('&after=')) assert.match(result.text, /&after=1$/);
  }
  for (const fields of [
    { Authorization: ' Bearer DemoSecret' },
    { header: 'Authorization: Digest username="demo", response="DemoSecret"' },
    { Authorization: 'Token id:DemoSecret' },
    { url: 'https://example.test/?access_token=DemoSecret&view=1' },
  ]) {
    const result = redactSecrets(JSON.stringify({ ...fields, version: 2 }));
    assert.doesNotMatch(result.text, /DemoSecret/);
    assert.equal(JSON.parse(result.text).version, 2);
    assert.equal(redactSecrets(result.text).count, 0);
  }
  for (const line of ['https://example.test/?token=${DEMO}&after=1', 'Authorization: Bearer "${DEMO}"',
    'Authorization: Basic <your-credentials>', 'https://example.test/?token_count=1&max_tokens=3']) {
    assert.equal(redactSecrets(line).text, line);
  }
});

test('redaction preserves JSON log fields, hyphenated query keys and Chinese quotes', () => {
  for (const msg of [
    'log: Authorization: Digest username="demo", response="DemoSecret"',
    'log: Authorization: Basic "DemoSecret"',
    'log: DB_PASSWORD=DemoSecret',
    '注意，密码：DemoSecret',
    'https://e.test/?access-token=DemoSecret&next=1',
  ]) {
    const input = '> ' + JSON.stringify({ msg, version: 2, keep: '中文' });
    const result = redactSecrets(input);
    assert.doesNotMatch(result.text, /DemoSecret/, msg);
    const parsed = JSON.parse(result.text.slice(2));
    assert.equal(parsed.version, 2);
    assert.equal(parsed.keep, '中文');
    assert.equal(redactSecrets(result.text).count, 0, msg);
    if (msg.startsWith('http')) assert.match(parsed.msg, /&next=1$/);
  }
  for (const value of ["don'tDemoSecret", 'my(secret)DemoSecret', 'DemoSecret']) {
    const result = redactSecrets('[open](https://e.test/?access-token=' + value + '&view=1) next');
    assert.equal(result.text, '[open](https://e.test/?access-token=[REDACTED:SECRET]&view=1) next');
    assert.equal(redactSecrets(result.text).count, 0);
  }
  for (const [open, close] of [['“', '”'], ['‘', '’']]) {
    const result = redactSecrets('注意，密码：' + open + 'DemoSecret' + close + '，下一步');
    assert.equal(result.text, '注意，密码：' + open + '[REDACTED:SECRET]' + close + '，下一步');
    assert.equal(redactSecrets(result.text).count, 0);
  }
});

test('redaction keeps nested secrets private and preserves formatted JSON logs', () => {
  for (const input of [
    'DB_PASSWORD=\'{"x":"DemoSecret"}\'',
    'DB_PASSWORD={"x":"DemoSecret","y":"MoreSecret"}',
    '密码：“don’tDemoSecret”，下一步',
    '密码：‘带“号”DemoSecret’，下一步',
  ]) {
    const result = redactSecrets(input);
    assert.doesNotMatch(result.text, /DemoSecret|MoreSecret/, input);
    if (input.startsWith('密码')) assert.match(result.text, /，下一步$/);
    assert.equal(redactSecrets(result.text).count, 0, input);
  }
  for (const indent of [0, 2]) {
    const fields = {
      msg: 'log: DB_PASSWORD=DemoSecret',
      header: 'log: Authorization: Digest username="demo", response="MoreSecret"',
      password: 'DemoSecret', 'api.key': 'MoreSecret', token: 123456, version: 2, keep: '中文',
    };
    const result = redactSecrets(JSON.stringify(fields, null, indent));
    assert.doesNotMatch(result.text, /DemoSecret|MoreSecret|123456/);
    const parsed = JSON.parse(result.text);
    assert.equal(parsed.version, 2);
    assert.equal(parsed.keep, '中文');
    assert.equal(redactSecrets(result.text).count, 0);
  }
});

test('redaction handles structured values, split headers and dotted URL keys', () => {
  const secret = { list: ['DemoSecret', { escaped: '}"[\\MoreSecret' }] };
  for (const value of [secret, secret.list]) {
    for (const indent of [0, 2]) {
      const input = JSON.stringify({ token: value, keep: 2 }, null, indent);
      const result = redactSecrets(input);
      assert.doesNotMatch(result.text, /DemoSecret|MoreSecret/);
      assert.deepEqual(JSON.parse(result.text), { token: '[REDACTED:SECRET]', keep: 2 });
      assert.equal(redactSecrets(result.text).count, 0);
    }
    const env = redactSecrets('DB_PASSWORD=' + JSON.stringify(value, null, 2) + '\nKEEP=1');
    assert.doesNotMatch(env.text, /DemoSecret|MoreSecret/);
    assert.match(env.text, /\nKEEP=1$/);
    assert.equal(redactSecrets(env.text).count, 0);
  }
  const header = redactSecrets('{"Authorization":\n "Basic DemoSecret","next":true}');
  assert.doesNotMatch(header.text, /DemoSecret/);
  assert.equal(JSON.parse(header.text).next, true);
  assert.equal(redactSecrets(header.text).count, 0);
  assert.equal(redactSecrets('https://e.test/?api.key=DemoSecret&view=1').text,
    'https://e.test/?api.key=[REDACTED:SECRET]&view=1');
});

test('redaction preserves string arrays and handles multiline assignments in JSON log messages', () => {
  for (const msg of [
    'DB_PASSWORD=' + JSON.stringify({ nested: ['DemoSecret'] }, null, 2),
    'params: ' + JSON.stringify({ token: ['DemoSecret'], keep: 2 }, null, 2),
    'api.key=DemoSecret',
    'Authorization: Digest username="demo", response="DemoSecret"',
  ]) {
    for (const value of [msg, [msg, 'keep'], ['keep', msg]]) {
      const result = redactSecrets(JSON.stringify({ msg: value, keep: 1 }));
      assert.doesNotMatch(result.text, /DemoSecret/);
      const parsed = JSON.parse(result.text);
      assert.equal(parsed.keep, 1);
      if (Array.isArray(value)) assert.equal(parsed.msg[value.indexOf('keep')], 'keep');
      assert.equal(redactSecrets(result.text).count, 0);
    }
  }
});

test('handoff fields, plain reads and check --fix mask credentials consistently', t => {
  const cwd = workspace(t);
  const userInstructions = '注意，密码：DemoSecret';
  const pitfalls = '请求：https://example.test/?access_token=DemoSecret&view=1\n{"Authorization":"Bearer DemoSecret"}';
  const saved = createOrUpdateHandoff({ cwd, slot: 'private', userInstructions, pitfalls });
  assert.doesNotMatch(saved.markdown, /DemoSecret/);
  assert.equal(checkHandoffFile(cwd, 'private').secretsFound, 0);
  fs.appendFileSync(saved.mdPath, userInstructions + '\n' + pitfalls);
  assert.equal(checkHandoffFile(cwd, 'private').ok, false);
  for (const plain of [true, false]) assert.doesNotMatch(readHandoffContent(saved.mdPath, plain).text, /DemoSecret/);
  assert.equal(checkHandoffFile(cwd, 'private', { fix: true }).ok, true);
  assert.doesNotMatch(fs.readFileSync(saved.mdPath, 'utf8'), /DemoSecret/);
  assert.equal(checkHandoffFile(cwd, 'private').secretsFound, 0);
});

test('snap retains Markdown bullet arguments as section text instead of treating them as slot names', (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const hook = fileURLToPath(new URL('./clipboard-fixture.cjs', import.meta.url));
  for (const entry of ['bin/handoff-skills.mjs', 'skills/handoff/scripts/handoff.mjs', 'skills/pickup/scripts/handoff.mjs']) {
    const cwd = workspace(t);
    const run = (...args) => execFileSync(process.execPath, ['--require', hook, path.join(root, entry), ...args], {
      cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, CLIP_FAILURE: '1' },
    });
    const saved = JSON.parse(run('snap', '--goal', '- **Goal**: `D:\\A\\app`\n- Second item',
      '--verified', '- Verified fact', '--dead-ends', '- Rejected idea', '--next', '- Run tests',
      '--user-instructions', '- 只改文案\n- 暂不发布', '--pitfalls', '- 窄屏会换行，已验证短文案',
      '--slot', 'demo', '--json'));
    assert.equal(saved.slot, 'demo', entry);
    assert.equal(saved.copied, false);
    assert.ok(saved.markdown.includes('- **Goal**: `D:\\A\\app`\n- Second item'), entry);
    const plain = run('read', 'demo', '--plain');
    assert.deepEqual(JSON.parse(run('check', 'demo', '--json')).warnings, [], entry);
    for (const item of ['Goal: D:\\A\\app', 'Second item', 'Verified fact', 'Rejected idea', 'Run tests',
      '只改文案', '暂不发布', '窄屏会换行，已验证短文案']) {
      assert.ok(plain.includes('• ' + item), entry + ' ' + item);
    }
    for (const flag of ['--user-instructions', '--pitfalls']) {
      assert.throws(() => run('snap', 'demo', flag, '--json'), e =>
        e.status === 1 && JSON.parse(e.stdout).error === 'Missing value for ' + flag, entry);
    }
    assert.equal(run('read', 'demo', '--plain'), plain, entry);
    const fallback = JSON.parse(run('snap', '--goal', '- 保留列表', '--pitfalls', 'false', '--copy', 'false', '--json'));
    assert.match(fallback.markdown, /^## 4\. Pitfalls & Workarounds\nfalse$/m);
    assert.equal(fallback.slot, 'default', entry);
    assert.equal(fallback.copied, false, entry);
    assert.match(fallback.markdown, /^- 保留列表$/m);
  }
});

test('saving a slot repeatedly within one second keeps every prior version', (t) => {
  const cwd = workspace(t);
  const now = new Date('2026-12-30T10:10:00Z');
  const save = goal => createOrUpdateHandoff({ cwd, slot: 'demo', now, goal });
  const first = save('first');
  const second = save('second');
  const third = save('third');
  assert.notEqual(second.archivedPath, third.archivedPath);
  assert.equal(fs.readFileSync(second.archivedPath, 'utf8'), first.markdown);
  assert.equal(fs.readFileSync(third.archivedPath, 'utf8'), second.markdown);
  assert.equal(fs.readFileSync(first.mdPath, 'utf8'), third.markdown);
});

test('plain chat renders nested formatting and preserves literal code, paths and globs', (t) => {
  const dir = workspace(t);
  const file = path.join(dir, 'demo.md');
  const input = [
    '- **Single-file `.handoff/latest.md`**: Rejected',
    '  - **语法 `x ** 2` 与 `src/**/*.mjs`**',
    '  - `D:\\路径\\foo` and `**literal**`',
    '- **`DB_PASS`**: `DummyValue9988`',
  ].join('\r\n');
  fs.writeFileSync(file, input);
  assert.equal(readHandoffContent(file, true).text, [
    '• Single-file .handoff/latest.md: Rejected',
    '◦ 语法 x ** 2 与 src/**/*.mjs',
    '◦ D:\\路径\\foo and **literal**',
    '• DB_PASS: [REDACTED:SECRET]',
  ].join('\n'));
  assert.equal(fs.readFileSync(file, 'utf8'), input);
});

test('plain chat recovers one escaped handoff from a chat paste, leaving literal examples alone', (t) => {
  const file = path.join(workspace(t), 'pasted.md');
  const pasted = [
    '\\---\\', 'slot: demo\\', 'title: "中文测试"\\', '\\---\\', '\\',
    '\\# Handoff: 中文测试\\', '\\', '\\## 1. Goal & Current State\\',
    '\\- \\*\\*Goal\\*\\*: \\`D:\\工作区\\app\\`\\',
    '&#x20; \\- \\`skills/\\*/scripts/handoff.mjs\\`\\',
    '&#x20; \\- \\`D:\\我的项目\\_internal\\*.js\\`\\',
    '&#x20; \\- \\*\\*DB\\_PASS\\*\\*: \\`DummyValue9988\\`\\',
    '1\\. Run \\`node test\\`\\', '2\\. Open \\`https\\://example.com\\`',
  ].join('\r\n');
  fs.writeFileSync(file, pasted);
  assert.equal(readHandoffContent(file, true).text, [
    'slot: demo', 'title: "中文测试"', '', 'Handoff: 中文测试', '',
    '1 · Goal & Current State', '• Goal: D:\\工作区\\app',
    '◦ skills/*/scripts/handoff.mjs', '◦ D:\\我的项目\\_internal\\*.js',
    '◦ DB_PASS: [REDACTED:SECRET]',
    '1 · Run node test', '2 · Open https://example.com',
  ].join('\n'));
  assert.equal(fs.readFileSync(file, 'utf8'), pasted);
  const literal = 'Example: \\# and &#x20;\nD:\\git\\_private\\\nUNC \\\\host\\share';
  fs.writeFileSync(file, literal);
  assert.equal(readHandoffContent(file, true).text, literal);
});

test('clipboard failures return a nonzero exit code without losing the saved note', (t) => {
  const dir = workspace(t);
  const root = fileURLToPath(new URL('../', import.meta.url));
  const hook = fileURLToPath(new URL('./clipboard-fixture.cjs', import.meta.url));
  createOrUpdateHandoff({ cwd: dir, slot: 'demo' });
  for (const entry of ['bin/handoff-skills.mjs', 'skills/handoff/scripts/handoff.mjs', 'skills/pickup/scripts/handoff.mjs']) {
    for (const args of [['copy', 'demo', '--plain'], ['check', 'demo', '--copy'], ['snap', 'demo', '--copy']]) {
      const result = spawnSync(process.execPath, ['--require', hook, path.join(root, entry), ...args, '--json'],
        { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...process.env, CLIP_FAILURE: '1' } });
      assert.equal(result.status, 1, entry + ' ' + args.join(' '));
      const json = JSON.parse(result.stdout);
      assert.equal(args[0] === 'copy' ? json.ok : json.copied, false);
      assert.ok(fs.existsSync(json.mdPath));
    }
  }
});

test('mixed credential labels work in Chinese text, nested markup and multiline fields', () => {
  for (const line of [
    '- **`DB_PASS`**: `DummyValue9988`',
    '- **Password**：DummyValue9988',
    '密码：DummyValue9988',
    'API 密钥：DummyValue9988',
    'api-key: DummyValue9988',
    'Password: "first\nDummyValue9988"',
  ]) {
    const result = redactSecrets(line);
    assert.doesNotMatch(result.text, /DummyValue9988/, line);
    assert.equal(redactSecrets(result.text).count, 0, line);
  }
  const prose = 'Tokenizer: local\nTokenCount: 1234\ntoken_budget: 1200';
  assert.equal(redactSecrets(prose).text, prose);
});

test('credential aliases with suffixes and standalone code labels keep their full value private', () => {
  for (const line of [
    'AUTH_TOKEN_V2=DummyValue9988',
    'SECRET_KEY_BASE=DummyValue9988',
    'github_api_key_1=DummyValue9988',
    'API_KEY_TEST=DummyValue9988',
    'RefreshTokenValue=DummyValue9988',
    'API Key: DummyValue9988',
    '数据库密码：DummyValue9988',
    '`AUTH_TOKEN`=foo `DummyValue9988`',
    '- `AUTH_TOKEN`=foo `DummyValue9988`',
  ]) {
    const result = redactSecrets(line);
    assert.doesNotMatch(result.text, /DummyValue9988/, line);
    assert.equal(redactSecrets(result.text).count, 0, line);
  }
  const sample = '`AUTH_TOKEN=DummyValue9988` then run `node test`';
  assert.equal(redactSecrets(sample).text, '`AUTH_TOKEN=[REDACTED:SECRET]` then run `node test`');
  const prose = 'token_budget: 2000\ntokensEstimate: 57\nmax_tokens: 127\ntokenizer: local';
  assert.equal(redactSecrets(prose).text, prose);
});

test('credentials survive neither Markdown escaping nor short URI or multiline values', () => {
  for (const line of [
    '\\- \\*\\*Password:\\*\\* \\`DummyValue9988\\`\\',
    '\\- \\`DB\\_PASS=DummyValue9988\\`',
    '\\*\\*DB\\_PASSWORD\\*\\*: DummyValue9988',
    'DB_PASS=foo `DummyValue9988`',
    'PASSWORD="one\nDummyValue9988"',
    'password: your-DummyValue9988',
    'redis\\://:DummyValue9988@host',
  ]) {
    const r = redactSecrets(line);
    assert.doesNotMatch(r.text, /DummyValue9988/, line);
    assert.equal(redactSecrets(r.text).count, 0, line);
  }
  assert.equal(redactSecrets('redis://:abc@host').text, 'redis://:[REDACTED:URI_PASSWORD]@host');
  assert.equal(redactSecrets('DB_PASSWORD="false"').text, 'DB_PASSWORD="[REDACTED:SECRET]"');
});

test('quoted secrets in titles keep valid front matter, even when read again', (t) => {
  const cwd = workspace(t);
  const title = 'Review DB_PASS="dog\'s DummyValue9988" now';
  const saved = createOrUpdateHandoff({cwd, slot: 'demo', title});
  const line = saved.markdown.split('\n')[2];
  assert.equal(saved.title, 'Review DB_PASS="[REDACTED:SECRET]" now');
  assert.equal(JSON.parse(line.slice(7)), saved.title);
  assert.equal(redactSecrets(saved.markdown).count, 0);
  const raw = saved.markdown.replace(line, 'title: ' + JSON.stringify(title));
  assert.equal(redactSecrets(raw).text, saved.markdown);
});

test('title and agent are sanitized in API, sidecar, lists and legacy metadata repairs', (t) => {
  const cwd = workspace(t);
  const key = 'sk-proj-' + 'a'.repeat(28);
  const title = 'Investigate ' + key;
  const saved = createOrUpdateHandoff({ cwd, slot: 'demo', title, agent: 'PASS=DummyValue9988' });
  const clean = value => assert.doesNotMatch(JSON.stringify(value), /sk-proj-|DummyValue9988/);
  clean(saved);
  assert.equal(saved.title, 'Investigate [REDACTED:API_KEY]');
  assert.ok(saved.secretsRedacted >= 2);
  assert.ok(saved.redactedTypes.includes('OPENAI_OR_ANTHROPIC_KEY'));
  clean(fs.readFileSync(saved.metaPath, 'utf8'));
  const labeled = createOrUpdateHandoff({ cwd, slot: 'demo', title: 'PASS=DummyValue9988' });
  assert.equal(labeled.markdown.split('\n')[2], 'title: "PASS=[REDACTED:SECRET]"');
  clean(labeled);
  const legacy = { ...saved.meta, title, agent: key };
  fs.writeFileSync(saved.metaPath, JSON.stringify(legacy));
  fs.writeFileSync(path.join(cwd, 'later'), 'new file');
  clean(listHandoffSlots(cwd));
  clean(verifyHandoffDrift(cwd));
  assert.equal(checkHandoffFile(cwd).ok, false);
  assert.equal(checkHandoffFile(cwd, 'demo', { fix: true }).ok, true);
  assert.equal(verifyHandoffDrift(cwd).status, 'DRIFTED');
  clean(fs.readFileSync(saved.metaPath, 'utf8'));
  fs.unlinkSync(saved.metaPath);
  fs.writeFileSync(saved.mdPath, '# Handoff: ' + title);
  clean(listHandoffSlots(cwd));
  checkHandoffFile(cwd, 'demo', { fix: true, refreshMeta: true, agent: key });
  clean(fs.readFileSync(saved.metaPath, 'utf8'));
});

test('refresh picks up edited Markdown titles and keeps them searchable on subsequent reads', t => {
  for (const field of ['both', 'heading', 'front matter']) {
    const cwd = workspace(t);
    const saved = createOrUpdateHandoff({ cwd, slot: 'plan', title: 'Old title' });
    const edited = saved.markdown.split('\n').map(line => {
      if (field === 'heading' && !line.startsWith('# ')) return line;
      if (field === 'front matter' && !line.startsWith('title:')) return line;
      return line.replace('Old title', 'New title');
    }).join('\n');
    fs.writeFileSync(saved.mdPath, edited);
    for (let i = 0; i < 2; i++) {
      assert.equal(checkHandoffFile(cwd, 'plan', { refreshMeta: true }).ok, true);
      assert.equal(JSON.parse(fs.readFileSync(saved.metaPath)).title, 'New title', field);
      assert.equal(listHandoffSlots(cwd)[0].title, 'New title', field);
      assert.equal(verifyHandoffDrift(cwd, 'New title').status, 'CLEAN', field);
      assert.equal(resolveSlotForPickup(cwd, 'Old title').status, 'not_found', field);
    }
    assert.equal(fs.readFileSync(saved.mdPath, 'utf8'), edited);
  }
});

test('Git detects a changed index even when the working file and MM status stay identical', t => {
  const cwd = workspace(t);
  initGitRepo(cwd);
  const file = path.join(cwd, 'app.js');
  const stage = value => {
    fs.writeFileSync(file, value);
    execFileSync('git', ['add', 'app.js'], { cwd, windowsHide: true });
    fs.writeFileSync(file, 'working copy');
  };
  stage('first');
  const saved = createOrUpdateHandoff({ cwd, slot: 'plan' });
  assert.equal(verifyHandoffDrift(cwd).status, 'CLEAN');
  stage('second');
  const result = verifyHandoffDrift(cwd);
  assert.equal(result.status, 'DRIFTED');
  assert.deepEqual(result.changedFiles, ['app.js']);
  delete saved.meta.gitIndex;
  fs.writeFileSync(saved.metaPath, JSON.stringify(saved.meta));
  assert.equal(verifyHandoffDrift(cwd).status, 'PARTIAL');
  checkHandoffFile(cwd, 'plan', { refreshMeta: true });
  assert.equal(verifyHandoffDrift(cwd).status, 'CLEAN');
});

test('Git compares the staged file even when the working copy remains deleted', t => {
  const cwd = workspace(t);
  initGitRepo(cwd);
  const file = path.join(cwd, 'app.js');
  const stageAndDelete = value => {
    fs.writeFileSync(file, value);
    execFileSync('git', ['add', 'app.js'], { cwd, windowsHide: true });
    fs.unlinkSync(file);
  };
  stageAndDelete('first');
  const saved = createOrUpdateHandoff({ cwd, slot: 'plan' });
  assert.equal(saved.meta.gitStatus['app.js'], 'MD');
  assert.equal(verifyHandoffDrift(cwd).status, 'CLEAN');
  stageAndDelete('second');
  const changed = verifyHandoffDrift(cwd);
  assert.deepEqual(changed.changedFiles, ['app.js']);
  assert.deepEqual(changed.deletedFiles, []);
});

test('Git tracks unmerged index stages independently of working file content', t => {
  const cwd = workspace(t);
  initGitRepo(cwd);
  const git = (args, input) => execFileSync('git', args, {
    cwd, input, encoding: 'utf8', windowsHide: true,
  }).trim();
  const blob = text => git(['hash-object', '-w', '--stdin'], text);
  const base = git(['rev-parse', 'HEAD:app.js']);
  const ours = blob('ours');
  const conflict = theirs => git(['update-index', '--index-info'], [
    '0 ' + '0'.repeat(base.length) + '\tapp.js',
    '100644 ' + base + ' 1\tapp.js',
    '100644 ' + ours + ' 2\tapp.js',
    '100644 ' + blob(theirs) + ' 3\tapp.js',
  ].join('\n') + '\n');
  conflict('first');
  const saved = createOrUpdateHandoff({ cwd, slot: 'plan' });
  assert.equal(saved.meta.gitStatus['app.js'], 'UU');
  assert.equal(verifyHandoffDrift(cwd).status, 'CLEAN');
  conflict('second');
  assert.deepEqual(verifyHandoffDrift(cwd).changedFiles, ['app.js']);
});

test('Git verifies non-ASCII filenames, staged renames, deletions and restored files', (t) => {
  const cwd = workspace(t);
  initGitRepo(cwd);
  const git = (...args) => execFileSync('git', args, { cwd, windowsHide: true, stdio: 'ignore' });
  git('config', 'core.quotePath', 'true');
  git('mv', 'app.js', '新版 代码.js');
  fs.writeFileSync(path.join(cwd, '说明.md'), 'one');
  const saved = createOrUpdateHandoff({ cwd, slot: 'demo' });
  assert.deepEqual(saved.meta.staged, ['新版 代码.js']);
  assert.deepEqual(saved.meta.untracked, ['说明.md']);
  assert.equal(verifyHandoffDrift(cwd).status, 'CLEAN');
  fs.writeFileSync(path.join(cwd, '说明.md'), 'two');
  fs.writeFileSync(path.join(cwd, '新版 代码.js'), 'three');
  const changed = verifyHandoffDrift(cwd);
  assert.equal(changed.status, 'DRIFTED');
  assert.deepEqual(changed.changedFiles.sort(), ['新版 代码.js', '说明.md'].sort());
  fs.unlinkSync(path.join(cwd, '新版 代码.js'));
  checkHandoffFile(cwd, 'demo', { refreshMeta: true });
  assert.equal(verifyHandoffDrift(cwd).status, 'CLEAN');
  git('restore', '新版 代码.js');
  assert.equal(verifyHandoffDrift(cwd).status, 'DRIFTED');
});

test('Git hash budget is inclusive and unverified dirty paths do not imply deletion', (t) => {
  const cwd = workspace(t);
  initGitRepo(cwd);
  for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(cwd, 'file-' + i), 'one');
  createOrUpdateHandoff({ cwd, slot: 'demo' });
  assert.equal(verifyHandoffDrift(cwd).status, 'CLEAN');
  fs.writeFileSync(path.join(cwd, 'zz'), 'one');
  assert.equal(verifyHandoffDrift(cwd).status, 'DRIFTED');
  checkHandoffFile(cwd, 'demo', { refreshMeta: true });
  fs.writeFileSync(path.join(cwd, 'zz'), 'two');
  const partial = verifyHandoffDrift(cwd);
  assert.equal(partial.status, 'PARTIAL');
  assert.deepEqual(partial.deletedFiles, []);
  fs.unlinkSync(path.join(cwd, 'zz'));
  assert.equal(verifyHandoffDrift(cwd).status, 'DRIFTED');
});

test('Git distinguishes legacy deletions, unavailable status and restored clean files', (t) => {
  const cwd = workspace(t);
  initGitRepo(cwd);
  fs.unlinkSync(path.join(cwd, 'app.js'));
  const saved = createOrUpdateHandoff({ cwd, slot: 'demo' });
  const legacy = { ...saved.meta };
  delete legacy.gitStatus;
  fs.writeFileSync(saved.metaPath, JSON.stringify(legacy));
  assert.equal(verifyHandoffDrift(cwd).status, 'PARTIAL');
  fs.writeFileSync(saved.metaPath, JSON.stringify(saved.meta));
  const index = path.join(cwd, '.git', 'index');
  const original = fs.readFileSync(index);
  fs.writeFileSync(index, 'invalid temporary index');
  const unavailable = verifyHandoffDrift(cwd);
  assert.equal(unavailable.status, 'PARTIAL');
  assert.match(unavailable.reasons.join(' '), /status unavailable/i);
  assert.deepEqual(unavailable.deletedFiles, []);
  fs.writeFileSync(index, original);
  execFileSync('git', ['restore', 'app.js'], { cwd, windowsHide: true });
  const restored = verifyHandoffDrift(cwd);
  assert.equal(restored.status, 'DRIFTED');
  assert.deepEqual(restored.changedFiles, ['app.js']);
  fs.unlinkSync(saved.metaPath);
  assert.equal(verifyHandoffDrift(cwd).status, 'NO_META');
});

test('non-Git exact file budget, overflow and shifted scan windows do not invent new files', (t) => {
  const cwd = workspace(t);
  for (let i = 0; i < 500; i++) fs.writeFileSync(path.join(cwd, 'file-' + i), 'one');
  createOrUpdateHandoff({ cwd, slot: 'demo' });
  assert.equal(verifyHandoffDrift(cwd).status, 'CLEAN');
  fs.writeFileSync(path.join(cwd, 'zz'), 'one');
  assert.notEqual(verifyHandoffDrift(cwd).status, 'CLEAN');
  checkHandoffFile(cwd, 'demo', { refreshMeta: true });
  fs.writeFileSync(path.join(cwd, 'zz'), 'two');
  const partial = verifyHandoffDrift(cwd);
  assert.equal(partial.status, 'PARTIAL');
  assert.match(partial.reasons.join(' '), /500/);
  fs.unlinkSync(path.join(cwd, 'file-0'));
  const v = verifyHandoffDrift(cwd);
  assert.equal(v.status, 'DRIFTED');
  assert.deepEqual(v.deletedFiles, ['file-0']);
  assert.deepEqual(v.newDirtyFiles, []);
});

test('depth and file size limits distinguish incomplete scans from confirmed edits', (t) => {
  const cwd = workspace(t);
  const dir = path.join(cwd, ...Array(6).fill('dir'));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'data.bin');
  fs.writeFileSync(file, Buffer.alloc(2 ** 21));
  fs.mkdirSync(path.join(cwd, 'node_modules'));
  fs.writeFileSync(path.join(cwd, 'node_modules', 'ignored'), 'ignored');
  createOrUpdateHandoff({ cwd, slot: 'demo' });
  assert.equal(verifyHandoffDrift(cwd).status, 'CLEAN');
  fs.appendFileSync(file, 'x');
  assert.notEqual(verifyHandoffDrift(cwd).status, 'CLEAN');
  checkHandoffFile(cwd, 'demo', { refreshMeta: true });
  assert.equal(verifyHandoffDrift(cwd).status, 'PARTIAL');
  fs.writeFileSync(file, 'small');
  assert.notEqual(verifyHandoffDrift(cwd).status, 'CLEAN');
  fs.mkdirSync(path.join(dir, 'deeper'));
  fs.writeFileSync(path.join(dir, 'deeper', 'x'), 'one');
  checkHandoffFile(cwd, 'demo', { refreshMeta: true });
  fs.writeFileSync(path.join(dir, 'deeper', 'x'), 'two');
  assert.equal(verifyHandoffDrift(cwd).status, 'PARTIAL');
  fs.writeFileSync(file, 'modified');
  assert.equal(verifyHandoffDrift(cwd).status, 'DRIFTED');
});

test('an empty baseline detects additions, legacy partial lists only prove changes to known files', (t) => {
  const cwd = workspace(t);
  createOrUpdateHandoff({ cwd, slot: 'demo' });
  fs.writeFileSync(path.join(cwd, 'new'), 'one');
  assert.deepEqual(verifyHandoffDrift(cwd).newDirtyFiles, ['new']);
  const { meta, metaPath } = createOrUpdateHandoff({ cwd, slot: 'demo' });
  delete meta.knownFiles;
  delete meta.coverage;
  fs.writeFileSync(metaPath, JSON.stringify(meta));
  fs.writeFileSync(path.join(cwd, 'unknown'), 'two');
  const legacy = verifyHandoffDrift(cwd);
  assert.equal(legacy.status, 'PARTIAL');
  assert.deepEqual(legacy.newDirtyFiles, []);
  fs.writeFileSync(path.join(cwd, 'new'), 'three');
  assert.equal(verifyHandoffDrift(cwd).status, 'DRIFTED');
});

test('install preview lists locations without claiming success or writing files', (t) => {
  const cwd = workspace(t);
  const cli = fileURLToPath(new URL('../bin/handoff-skills.mjs', import.meta.url));
  const preview = execFileSync(process.execPath, [cli, 'install', '--dry-run', '--no-overwrite'], {
    cwd, encoding: 'utf8', windowsHide: true,
  });
  assert.match(preview, /Preview only/);
  assert.match(preview, /\.agents/);
  assert.doesNotMatch(preview, /Installed|Restart|\/pickup demo/);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('update reports versions, preserves extras and backs up the previous pair outside skills', (t) => {
  const homeDir = workspace(t);
  const options = { homeDir, projectDir: homeDir, scope: 'global', targets: ['codex'] };
  const report = () => inspectInstallations(options).find(r => r.target === 'codex');
  const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).version;
  assert.equal(report().globalAction, 'install');
  assert.equal(installSkills(options).backupDir, null);
  const before = report();
  assert.equal(before.packageVersion, version);
  assert.equal(before.globalVersion, version);
  assert.equal(before.localVersion, version);
  assert.equal(before.globalAction, 'reinstall');
  const note = path.join(before.globalDir, 'handoff/SKILL.md');
  const runtime = path.join(before.globalDir, 'pickup/scripts/handoff.mjs');
  const extra = path.join(before.globalDir, 'handoff/mine.txt');
  const original = fs.readFileSync(note);
  const script = fs.readFileSync(runtime);
  fs.writeFileSync(extra, 'keep');
  fs.utimesSync(note, 100, 100);
  assert.equal(installSkills(options).backupDir, null);
  assert.notEqual(fs.statSync(note).mtimeMs, 100000);
  fs.writeFileSync(note, 'modified\r\n');
  assert.equal(report().globalAction, 'overwrite');
  assert.equal(report().globalVersion, version);
  const preview = installSkills({ ...options, dryRun: true });
  assert.equal(preview.installed[0].action, 'overwrite');
  assert.equal(preview.backupDir, null);
  assert.deepEqual(fs.readdirSync(homeDir), ['.codex']);
  assert.throws(() => installSkills({ ...options, expected: before.globalSnapshot }), /Installation changed/);
  assert.equal(fs.readFileSync(note, 'utf8'), 'modified\r\n');
  const { backupDir } = installSkills(options);
  assert.equal(path.dirname(backupDir), path.join(homeDir, '.handoff-skills-backups'));
  assert.equal(fs.readFileSync(path.join(backupDir, 'codex/handoff/SKILL.md'), 'utf8'), 'modified\r\n');
  assert.deepEqual(fs.readFileSync(path.join(backupDir, 'codex/pickup/scripts/handoff.mjs')), script);
  assert.deepEqual(fs.readFileSync(note), original);
  assert.equal(fs.readFileSync(extra, 'utf8'), 'keep');
  fs.writeFileSync(runtime, 'unknown script');
  assert.equal(report().globalVersion, null);
  assert.equal(report().globalAction, 'overwrite');
  fs.unlinkSync(note);
  assert.equal(report().globalUninstall, 'partial');
  const second = installSkills(options);
  assert.notEqual(second.backupDir, backupDir);
  assert.deepEqual(fs.readFileSync(note), original);
  assert.deepEqual(fs.readFileSync(runtime), script);
  uninstallSkills(options);
  assert.equal(fs.readFileSync(path.join(backupDir, 'codex/handoff/SKILL.md'), 'utf8'), 'modified\r\n');
});

test('update checks the script body, scripts path and backup location before replacing anything', (t) => {
  const projectDir = workspace(t);
  const options = { projectDir, targets: ['codex'] };
  const result = installSkills(options);
  const status = () => inspectInstallations({ projectDir, homeDir: projectDir }).find(r => r.target === 'codex');
  const runtime = path.join(result.installed[0].baseDir, 'pickup/scripts/handoff.mjs');
  const folder = path.dirname(runtime);
  const backupRoot = path.join(projectDir, '.handoff-skills-backups');
  fs.appendFileSync(runtime, '\n// user change\n');
  assert.equal(status().localVersion, result.packageVersion);
  assert.equal(status().localAction, 'overwrite');
  fs.writeFileSync(backupRoot, 'occupied');
  assert.throws(() => installSkills(options), /Protected/);
  assert.equal(fs.readFileSync(backupRoot, 'utf8'), 'occupied');
  assert.match(fs.readFileSync(runtime, 'utf8'), /user change/);
  fs.unlinkSync(backupRoot);
  fs.renameSync(folder, path.join(projectDir, 'saved-scripts'));
  fs.writeFileSync(folder, 'occupied');
  assert.equal(status().localAction, 'protected');
  assert.throws(() => installSkills(options), /Protected/);
  assert.equal(fs.readFileSync(folder, 'utf8'), 'occupied');
  assert.equal(fs.existsSync(backupRoot), false);
  assert.ok(!fs.readdirSync(projectDir).some(name => name.startsWith('.handoff-skills-tmp-')));
});

test('update CLI accepts explicit opt-out and rejects malformed options before writing', (t) => {
  const cwd = workspace(t);
  const cli = fileURLToPath(new URL('../bin/handoff-skills.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, 'install', '--json', ...args],
    { cwd, env: { ...process.env, HOME: cwd, USERPROFILE: cwd }, encoding: 'utf8', windowsHide: true });
  assert.equal(run('--targets', 'codex').status, 0);
  const note = path.join(cwd, '.codex/skills/pickup/SKILL.md');
  fs.writeFileSync(note, 'old');
  for (const args of [['--targets'], ['--targets='], ['--targets', 'codex,'], ['--targtes', 'codex'],
    ['--no-overwite'], ['--targets', 'codex,CODEX'], ['--no-backup=maybe'], ['--dry-run=maybe'], ['--targets', 'codex', '-t', 'all']]) {
    assert.equal(run(...args).status, 1, args.join(' '));
    assert.equal(fs.readFileSync(note, 'utf8'), 'old');
  }
  const result = run('--targets', 'codex', '--no-backup');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).backupDir, null);
  assert.notEqual(fs.readFileSync(note, 'utf8'), 'old');
  assert.deepEqual(fs.readdirSync(cwd), ['.codex']);
});

test('update preflights all paths and rolls back earlier clients on a write failure', (t) => {
  const projectDir = workspace(t);
  const options = { projectDir, targets: ['cursor', 'claude', 'codex'], backup: false };
  installSkills({ projectDir, targets: ['claude', 'codex'] });
  const first = path.join(projectDir, '.claude/skills/handoff/SKILL.md');
  const last = path.join(projectDir, '.codex/skills/pickup/SKILL.md');
  fs.writeFileSync(first, 'keep my changes');
  fs.unlinkSync(last);
  fs.mkdirSync(last);
  assert.throws(() => installSkills(options), /Protected/);
  assert.equal(fs.existsSync(path.join(projectDir, '.cursor')), false);
  fs.rmdirSync(last);
  fs.writeFileSync(last, 'also keep');
  const rename = fs.renameSync;
  let triggered = false;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === last && !triggered) {
      triggered = true;
      assert.notEqual(fs.readFileSync(first, 'utf8'), 'keep my changes');
      throw new Error('simulated locked file');
    }
    return rename(from, to);
  });
  assert.throws(() => installSkills(options), /simulated locked file/);
  assert.ok(triggered);
  assert.equal(fs.readFileSync(first, 'utf8'), 'keep my changes');
  assert.equal(fs.readFileSync(last, 'utf8'), 'also keep');
  assert.deepEqual(fs.readdirSync(projectDir).sort(), ['.claude', '.codex']);
});

test('protected install skips identical files and preflights every target before writing', (t) => {
  const homeDir = workspace(t);
  const options = { scope: 'global', homeDir, noOverwrite: true };
  fs.mkdirSync(path.join(homeDir, '.codex'));
  installSkills(options);
  const codex = path.join(homeDir, '.codex', 'skills');
  const note = path.join(codex, 'pickup', 'SKILL.md');
  const crlf = fs.readFileSync(note, 'utf8').replace(/\r?\n/g, '\r\n');
  fs.writeFileSync(note, crlf);
  fs.utimesSync(note, 100, 100);
  installSkills(options);
  assert.equal(fs.statSync(note).mtimeMs, 100000);
  assert.equal(fs.readFileSync(note, 'utf8'), crlf);

  const runtime = path.join(codex, 'pickup', 'scripts', 'handoff.mjs');
  fs.writeFileSync(runtime, 'custom script');
  fs.mkdirSync(path.join(homeDir, '.claude'));
  assert.throws(() => installSkills(options), /Existing skill differs: .*pickup/);
  assert.equal(fs.existsSync(path.join(homeDir, '.claude', 'skills')), false);
  assert.equal(fs.readFileSync(runtime, 'utf8'), 'custom script');
});

test('doctor requires both skill definitions and both nonempty runtimes', (t) => {
  const homeDir = workspace(t);
  const projectDir = workspace(t);
  const options = { homeDir, projectDir, targets: ['agents'] };
  const report = () => inspectInstallations(options).find(row => row.target === 'agents');
  installSkills(options);
  installSkills({ ...options, scope: 'global' });
  assert.equal(report().globalInstalled, true);
  assert.equal(report().localInstalled, true);
  fs.unlinkSync(path.join(report().globalDir, 'handoff', 'scripts', 'handoff.mjs'));
  fs.writeFileSync(path.join(report().localDir, 'pickup', 'SKILL.md'), '');
  assert.equal(report().globalInstalled, false);
  assert.equal(report().localInstalled, false);
});

test('missing files alone require repair without overwriting or backing up identical files', (t) => {
  const projectDir = workspace(t);
  const options = { projectDir, homeDir: projectDir, targets: ['codex'] };
  const report = () => inspectInstallations(options).find(r => r.target === 'codex');
  installSkills(options);
  const dir = report().localDir;
  const kept = path.join(dir, 'handoff/SKILL.md');
  const missing = path.join(dir, 'pickup/SKILL.md');
  fs.utimesSync(kept, 100, 100);
  fs.unlinkSync(missing);
  assert.equal(report().localAction, 'repair');
  assert.equal(report().globalWillBackup, false);
  assert.equal(installSkills(options).backupDir, null);
  assert.equal(fs.statSync(kept).mtimeMs, 100000);
  assert.ok(fs.existsSync(missing));
  fs.unlinkSync(missing);
  fs.writeFileSync(kept, 'edited');
  assert.equal(report().localAction, 'overwrite');
  assert.equal(report().globalWillBackup, true);
  assert.ok(installSkills(options).backupDir);
});

for (const method of ['renameSync', 'rmdirSync']) {
  test('uninstall restores all clients and custom content on late ' + method + ' failure', (t) => {
    const projectDir = workspace(t);
    const options = { projectDir, targets: ['claude', 'codex'] };
    installSkills(options);
    const first = path.join(projectDir, '.claude/skills/handoff');
    const last = path.join(projectDir, '.codex/skills/pickup');
    const custom = path.join(first, 'mine/notes.txt');
    fs.mkdirSync(path.join(first, 'mine/empty'), { recursive: true });
    fs.writeFileSync(custom, 'my edits');
    const original = fs[method];
    t.mock.method(fs, method, (src, ...args) => {
      if (src === (method === 'renameSync' ? path.join(last, 'scripts/handoff.mjs') : last)) {
        assert.equal(fs.existsSync(first), false);
        throw new Error('locked file');
      }
      return original(src, ...args);
    });
    assert.throws(() => uninstallSkills(options), /locked file/);
    assert.equal(fs.readFileSync(custom, 'utf8'), 'my edits');
    assert.ok(fs.statSync(path.join(first, 'mine/empty')).isDirectory());
    assert.deepEqual(fs.readdirSync(projectDir).sort(), ['.claude', '.codex']);
    for (const client of options.targets) {
      assert.equal(installSkills({ ...options, targets: [client], dryRun: true }).installed[0].action, 'reinstall');
    }
  });
}

test('uninstall rollback preserves concurrent edits and reports recoverable originals', (t) => {
  const projectDir = workspace(t);
  const options = { projectDir, targets: ['codex'] };
  installSkills(options);
  const first = path.join(projectDir, '.codex/skills/handoff/SKILL.md');
  fs.writeFileSync(first, 'earlier edit');
  const rmdir = fs.rmdirSync;
  t.mock.method(fs, 'rmdirSync', (dir, ...args) => {
    if (dir === path.dirname(first)) fs.writeFileSync(first, 'concurrent edit');
    return rmdir(dir, ...args);
  });
  assert.throws(() => uninstallSkills(options), /Rollback incomplete.*\.handoff-skills-tmp-/);
  assert.equal(fs.readFileSync(first, 'utf8'), 'concurrent edit');
  const stage = fs.readdirSync(projectDir).find(name => name.startsWith('.handoff-skills-tmp-'));
  assert.equal(fs.readFileSync(path.join(projectDir, stage, '.codex/skills/handoff/SKILL.md'), 'utf8'), 'earlier edit');
});

test('uninstall preview, scoped removal and retries leave notes and other skills alone', (t) => {
  const cwd = workspace(t);
  const cli = fileURLToPath(new URL('../bin/handoff-skills.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, 'uninstall', '--json', ...args],
    { cwd, encoding: 'utf8', windowsHide: true });
  installSkills({ projectDir: cwd, targets: ['codex', 'agents'] });
  const base = path.join(cwd, '.codex', 'skills');
  fs.mkdirSync(path.join(cwd, '.handoff'));
  fs.writeFileSync(path.join(cwd, '.handoff', 'demo.md'), 'my project');
  fs.mkdirSync(path.join(base, 'other'));
  const preview = run('--targets', 'codex', '--dry-run');
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(fs.existsSync(path.join(base, 'handoff')));
  assert.deepEqual(JSON.parse(preview.stdout).removed, []);
  assert.deepEqual(JSON.parse(preview.stdout).planned.map(r => r.skill), ['handoff', 'pickup']);
  for (const args of [['--targets'], ['--targets='], ['--targets', ','], ['--target', 'all,typo'],
    ['--targtes', 'codex'], ['codex'], ['--dry-run=maybe'], ['--dry-run=false'], ['--dir'], ['--targets', 'constructor'],
    ['--targets', 'codex', '--expect', 'codex/handoff'], ['--expect='], ['--global=false'],
    ['--global', '--dir', cwd, '--dry-run'],
    ['--targets', 'codex', '--target', 'all'], ['--targets', 'codex', '--targets', 'all']]) {
    const invalid = run(...args);
    assert.equal(invalid.status, 1, args.join(' '));
    assert.ok(JSON.parse(invalid.stdout).error);
  }
  assert.throws(() => uninstallSkills({ projectDir: cwd, targets: [] }));
  const result = run('--targets', 'codex');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).removed.length, 2);
  assert.deepEqual(fs.readdirSync(base), ['other']);
  assert.equal(fs.readFileSync(path.join(cwd, '.handoff', 'demo.md'), 'utf8'), 'my project');
  assert.ok(fs.existsSync(path.join(cwd, '.agents', 'skills', 'pickup', 'SKILL.md')));
  assert.deepEqual(JSON.parse(run('-t', 'codex').stdout).removed, []);
});

test('selected locations allow old, edited and incomplete skill folders including custom files', (t) => {
  const homeDir = workspace(t);
  const options = { homeDir, scope: 'global', targets: ['claude', 'codex'] };
  installSkills(options);
  const base = path.join(homeDir, '.codex', 'skills');
  const note = path.join(base, 'pickup', 'SKILL.md');
  const extra = path.join(base, 'pickup', 'assets', 'local', 'notes.txt');
  const report = () => inspectInstallations({ homeDir }).find(r => r.target === 'codex');
  fs.writeFileSync(path.join(base, 'handoff', 'scripts', 'handoff.mjs'), '// old runtime');
  fs.writeFileSync(note, 'local edits');
  fs.mkdirSync(path.dirname(extra), { recursive: true });
  fs.writeFileSync(extra, 'custom');
  assert.equal(report().globalUninstall, 'ready');
  assert.equal(report().globalInstalled, true);
  fs.unlinkSync(note);
  assert.equal(report().globalInstalled, false);
  assert.equal(report().globalUninstall, 'partial');
  const selected = { ...options, targets: ['codex'] };
  const preview = uninstallSkills({ ...selected, dryRun: true });
  assert.deepEqual(preview.planned.map(r => r.path), ['handoff', 'pickup'].map(name => path.join(base, name)));
  assert.equal(fs.readFileSync(extra, 'utf8'), 'custom');
  assert.deepEqual(uninstallSkills({ ...selected, expected: 'codex/handoff,codex/pickup' }).removed, preview.planned);
  assert.deepEqual(fs.readdirSync(base), []);
  assert.ok(fs.existsSync(path.join(homeDir, '.claude', 'skills', 'pickup', 'SKILL.md')));
  fs.mkdirSync(path.join(base, 'pickup'));
  assert.deepEqual(uninstallSkills(selected).removed.map(r => r.skill), ['pickup']);
});

test('uninstall requires an explicit target to remove non-matching copies', (t) => {
  const cwd = workspace(t);
  const cli = fileURLToPath(new URL('../bin/handoff-skills.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, 'uninstall', ...args],
    { cwd, encoding: 'utf8', windowsHide: true });
  installSkills({ projectDir: cwd, targets: ['codex', 'agents'] });
  const note = path.join(cwd, '.codex', 'skills', 'pickup', 'SKILL.md');
  fs.writeFileSync(note, 'custom');
  const implicit = run();
  assert.equal(implicit.status, 1);
  assert.match(implicit.stderr, /--targets/);
  assert.ok(fs.existsSync(path.join(cwd, '.agents', 'skills', 'handoff')));
  const preview = run('--targets', 'codex', '--dry-run');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /all contents/i);
  assert.equal(fs.readFileSync(note, 'utf8'), 'custom');
  assert.equal(run('--targets', 'codex').status, 0);
  assert.equal(fs.existsSync(note), false);
  assert.ok(fs.existsSync(path.join(cwd, '.agents', 'skills', 'handoff')));
});

test('uninstall blocks links and permission failures, including changes after preview', (t) => {
  const projectDir = workspace(t);
  const options = { projectDir, targets: ['codex'] };
  installSkills(options);
  const skill = path.join(projectDir, '.codex/skills/handoff');
  const file = path.join(skill, 'scripts/handoff.mjs');
  const nested = path.join(skill, 'custom', 'nested');
  fs.mkdirSync(nested, { recursive: true });
  const real = fs.lstatSync;
  let blocked;
  let fail;
  let checks = 0;
  try {
    fs.lstatSync = (name, ...args) => {
      const current = real(name, ...args);
      if (name !== blocked || ++checks < fail) return current;
      if (fail === 2) throw Object.assign(new Error('Access denied'), { code: 'EACCES' });
      return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false };
    };
    for (blocked of [projectDir, path.join(projectDir, '.codex'), path.dirname(skill), skill, path.dirname(file),
      file, path.join(skill, 'SKILL.md'), nested]) {
      fail = 1;
      assert.throws(() => uninstallSkills(options), /Protected/);
      const report = inspectInstallations({ projectDir, homeDir: projectDir });
      assert.equal(report.find(item => item.target === 'codex').globalUninstall, 'protected');
    }
    blocked = file;
    checks = 0;
    fail = 2;
    assert.throws(() => uninstallSkills(options), /Access denied|Protected/);
    assert.ok(fs.existsSync(file));
    assert.ok(fs.existsSync(path.join(skill, 'SKILL.md')));
  } finally {
    fs.lstatSync = real;
  }
});

test('uninstall checks all selected locations for device changes and special files before removing any', (t) => {
  const projectDir = workspace(t);
  const options = { projectDir, targets: ['claude', 'codex'] };
  installSkills(options);
  const base = path.join(projectDir, '.codex', 'skills');
  const folder = path.join(base, 'pickup', 'custom');
  const file = path.join(folder, 'attachment');
  fs.mkdirSync(folder);
  fs.writeFileSync(file, 'keep');
  const real = fs.lstatSync;
  let blocked;
  t.mock.method(fs, 'lstatSync', (name, ...args) => {
    const entry = real(name, ...args);
    if (name === blocked) {
      if (name === file) entry.isFile = () => false;
      else entry.dev += 1;
    }
    return entry;
  });
  for (blocked of [base, folder, file]) {
    assert.throws(() => uninstallSkills(options), /Protected/);
    assert.ok(fs.existsSync(path.join(projectDir, '.claude', 'skills', 'handoff', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(base, 'handoff', 'SKILL.md')));
    assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
  }
});

test('uninstall refuses directory links at every level, including the client root', (t) => {
  for (const relative of ['.codex', '.codex/skills', '.codex/skills/handoff', '.codex/skills/handoff/scripts',
    '.codex/skills/handoff/custom/nested']) {
    const projectDir = workspace(t);
    const options = { projectDir, targets: ['claude', 'codex'] };
    installSkills(options);
    const link = path.join(projectDir, relative);
    fs.mkdirSync(link, { recursive: true });
    const outside = path.join(projectDir, 'other');
    fs.renameSync(link, outside);
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'outside');
    try {
      fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (err) {
      if (err.code === 'EPERM' && process.platform === 'win32') return t.skip('Cannot create junctions in this sandbox');
      throw err;
    }
    assert.throws(() => uninstallSkills(options), /Protected/, relative);
    assert.ok(fs.existsSync(path.join(projectDir, '.claude/skills/handoff/SKILL.md')));
    assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'outside');
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(projectDir, '.codex/skills/handoff/scripts/handoff.mjs')));
  }
});

test('Windows installer checks prerequisites, honors selections and protects existing skills',
  { skip: process.platform !== 'win32' }, async (t) => {
    const root = workspace(t);
    const home = path.join(root, 'test home');
    const cwd = path.join(root, '交接 demo');
    const src = fileURLToPath(new URL('../', import.meta.url));
    fs.mkdirSync(home);
    fs.mkdirSync(cwd);
    for (const file of ['install.cmd', 'uninstall.cmd']) fs.copyFileSync(path.join(src, file), path.join(cwd, file));
    // Windows ignores environment key casing, but a spread copy of process.env does not.
    // Give the launcher a private home and only the Node version running this test.
    const system32 = path.join(process.env.SystemRoot, 'System32');
    const env = {
      HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.SystemRoot, TEMP: root, TMP: root, HANDOFF_TEST_HOME: home,
      PATH: [path.dirname(process.execPath), system32].join(path.delimiter),
    };
    const options = { cwd, windowsHide: true, encoding: 'utf8', input: '\r\n', timeout: 15000 };
    assert.equal(execFileSync(process.execPath, ['-p', 'require("node:os").homedir()'],
      { ...options, env }).trim(), home);
    const run = (vars = env, launcher = 'install.cmd') => {
      // Cold PowerShell + WPF startup can exceed 15s on hosted Windows runners.
      const action = vars.HANDOFF_TEST_ACTION;
      const timeout = action ? 90_000 : options.timeout;
      const start = Date.now();
      const result = spawnSync('cmd.exe', ['/d', '/c', '.\\' + launcher], { ...options, env: vars, timeout });
      const elapsed = Date.now() - start;
      if (action) t.diagnostic(`Windows installer (${action}): ${elapsed}ms`);
      if (result.error) {
        throw new Error([
          `${launcher} (${action || 'prerequisites'}) failed after ${elapsed}ms (limit ${timeout}ms)`,
          result.error.message, `status=${result.status} signal=${result.signal}`,
          result.stdout, result.stderr,
        ].join('\n'), { cause: result.error });
      }
      return result;
    };
    const incomplete = run();
    assert.equal(incomplete.status, 1);
    assert.match(incomplete.stdout, /Extract the entire ZIP/);
    assert.match(run(env, 'uninstall.cmd').stdout, /Extract the entire ZIP/);
    // Node 22 on Windows can garble the Chinese destination in recursive cpSync.
    for (const item of ['bin', 'src', 'skills', 'package.json']) {
      await fs.promises.cp(path.join(src, item), path.join(cwd, item), { recursive: true });
    }
    for (const module of ['recovery.mjs', 'cli-args.mjs']) {
      const file = path.join(cwd, 'src', module);
      fs.renameSync(file, file + '.missing');
      assert.match(run({ ...env, PATH: system32 }).stdout, /Extract the entire ZIP/);
      fs.renameSync(file + '.missing', file);
    }
    const missing = run({ ...env, PATH: system32 });
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /Install Node.js LTS/);
    assert.deepEqual(fs.readdirSync(home), []);
    // Drive the actual WPF controls without showing a modal window on CI.
    const entry = path.join(cwd, 'src', 'install-windows.ps1');
    fs.renameSync(entry, path.join(cwd, 'src', 'actual-installer.ps1'));
    fs.copyFileSync(path.join(src, 'tests', 'windows-installer.ps1'), entry);
    const exercise = (action, expected, launcher = 'install.cmd') => {
      const result = run({ ...env, HANDOFF_TEST_ACTION: action }, launcher);
      assert.equal(result.status, 0, action + '\n' + result.stdout + result.stderr);
      const report = inspectInstallations({ homeDir: home, projectDir: cwd });
      for (const item of report) {
        if (launcher === 'install.cmd') assert.equal(fs.existsSync(item.globalDir), expected.includes(item.target), item.target);
        assert.equal(item.globalInstalled, expected.includes(item.target), item.target);
      }
    };
    exercise('cancel', []);
    exercise('empty', [], 'uninstall.cmd');
    for (const app of ['.claude', '.codex']) fs.mkdirSync(path.join(home, app));
    exercise('single', ['codex']);
    const skill = path.join(home, '.codex', 'skills', 'pickup', 'SKILL.md');
    fs.utimesSync(skill, 100, 100);
    exercise('multiple', ['codex', 'cursor', 'agents']);
    assert.notEqual(fs.statSync(skill).mtimeMs, 100000);
    fs.writeFileSync(skill, 'user version');
    exercise('overwrite', ['claude', 'codex', 'cursor', 'agents']);
    const backups = path.join(home, '.handoff-skills-backups');
    const copies = fs.readdirSync(backups);
    assert.equal(copies.length, 1);
    assert.equal(fs.readFileSync(path.join(backups, copies[0], 'codex/pickup/SKILL.md'), 'utf8'), 'user version');
    assert.notEqual(fs.readFileSync(skill, 'utf8'), 'user version');
    exercise('edit-after-open', ['claude', 'codex', 'cursor', 'agents']);
    assert.equal(fs.readFileSync(skill, 'utf8'), 'edited while open');
    exercise('no-backup', ['claude', 'codex', 'cursor', 'agents']);
    assert.notEqual(fs.readFileSync(skill, 'utf8'), 'edited while open');
    assert.deepEqual(fs.readdirSync(backups), copies);
    fs.unlinkSync(skill);
    exercise('repair', ['claude', 'codex', 'cursor', 'agents']);
    assert.deepEqual(fs.readdirSync(backups), copies);
    fs.writeFileSync(skill, 'user version');
    exercise('switch', ['claude', 'codex', 'cursor', 'agents']);
    exercise('locked', ['claude', 'codex', 'cursor', 'agents'], 'uninstall.cmd');
    exercise('refresh-failed', ['claude', 'codex', 'cursor', 'agents'], 'uninstall.cmd');
    // A second skill appeared after the user reviewed a partial install.
    fs.renameSync(path.join(home, '.claude/skills/pickup'), path.join(home, 'saved-pickup'));
    exercise('changed', ['claude', 'codex', 'cursor', 'agents'], 'uninstall.cmd');
    exercise('remove-one', ['codex', 'cursor', 'agents'], 'uninstall.cmd');
    assert.equal(fs.readFileSync(skill, 'utf8'), 'user version');
    exercise('remove-rest', [], 'uninstall.cmd');
    for (const client of ['.claude', '.codex', '.cursor', '.agents']) {
      assert.deepEqual(fs.readdirSync(path.join(home, client, 'skills')), []);
    }
  });

test('cross-agent installer: auto-detects agents, installs self-contained runtime, uninstalls cleanly', () => {
  const fakeHome = makeTempDir('handoff-home-');
  const fakeProj = makeTempDir('handoff-proj-');
  try {
    // Pretend user has Claude Code and Antigravity configured globally
    fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.gemini', 'config'), { recursive: true });

    const res = installSkills({ scope: 'global', homeDir: fakeHome, projectDir: fakeProj });
    const installedTargets = res.installed.map((i) => i.target).sort();
    assert.deepEqual(installedTargets, ['agents', 'antigravity', 'claude']);

    // Run the installed standalone skill script directly in an unrelated workspace (zero external deps!)
    const standaloneScript = path.join(
      fakeHome,
      '.gemini',
      'config',
      'skills',
      'handoff',
      'scripts',
      'handoff.mjs'
    );
    assert.ok(fs.existsSync(standaloneScript));

    const snapOut = execFileSync(
      process.execPath,
      [standaloneScript, 'snap', 'smoke', '--dir', fakeProj, '--no-copy', '--json'],
      { encoding: 'utf8', windowsHide: true }
    );
    const parsed = JSON.parse(snapOut);
    assert.equal(parsed.slot, 'smoke');
    assert.ok(fs.existsSync(parsed.mdPath));

    const doc = inspectInstallations({ homeDir: fakeHome, projectDir: fakeProj });
    assert.equal(doc.find((r) => r.target === 'claude').globalInstalled, true);
    assert.equal(doc.find((r) => r.target === 'antigravity').globalInstalled, true);

    const removed = uninstallSkills({ scope: 'global', homeDir: fakeHome, projectDir: fakeProj });
    assert.equal(removed.removed.length, 6); // 3 targets * 2 skills
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(fakeProj, { recursive: true, force: true });
  }
});

test('redacts Authorization Basic/Token/ApiKey, npm/hf tokens and URI passwords containing @ idempotently', () => {
  const sample = [
    'Authorization: Basic dXNlcjpwYXNzMTIzNDU2==',
    'Authorization: Token my_super_secret_token_999',
    'Authorization: ApiKey abcdef1234567890',
    'Authorization: Bearer dXNlcjpwYXNzMTIzNDU2==',
    'NPM=npm_1234567890abcdefghijklmnopqrstuvwx',
    'HF=hf_abcdefghijklmnopqrstuvwxyz1234567890',
    'DATABASE_URL=postgres://admin:p@ss@word@db.internal:5432/app',
    'QUERY=https://user:pass@example.com?email=a@b.com',
    'PAIR=postgres://u:p1@h1,redis://:p2@h2',
    'SAFE_AUTH=Authorization: Basic <your-token>',
    'SAFE_VAR=Authorization: Token ${API_TOKEN}',
  ].join('\n');

  const first = redactSecrets(sample);
  assert.doesNotMatch(first.text, /dXNlcjpwYXNz|my_super_secret_token_999|abcdef1234567890|npm_123456|hf_abcdef|p@ss@word|u:p1@|:p2@|user:pass@/);
  assert.match(first.text, /Authorization: Basic \[REDACTED:AUTH_CREDENTIAL\]/);
  assert.match(first.text, /Authorization: Token \[REDACTED:AUTH_CREDENTIAL\]/);
  assert.match(first.text, /Authorization: ApiKey \[REDACTED:AUTH_CREDENTIAL\]/);
  assert.match(first.text, /Authorization: Bearer \[REDACTED:BEARER_TOKEN\]$/m);
  assert.match(first.text, /DATABASE_URL=postgres:\/\/admin:\[REDACTED:URI_PASSWORD\]@db\.internal:5432\/app/);
  assert.match(first.text, /QUERY=https:\/\/user:\[REDACTED:URI_PASSWORD\]@example\.com\?email=a@b\.com/);
  assert.match(first.text, /PAIR=postgres:\/\/u:\[REDACTED:URI_PASSWORD\]@h1,redis:\/\/:\[REDACTED:URI_PASSWORD\]@h2/);
  assert.match(first.text, /SAFE_AUTH=Authorization: Basic <your-token>/);
  assert.match(first.text, /SAFE_VAR=Authorization: Token \$\{API_TOKEN\}/);
  assert.equal(redactSecrets(first.text).count, 0);
});

test('Digest redaction covers the entire header, folded parameters and quoted titles', () => {
  const masked = 'Authorization: Digest [REDACTED:AUTH_CREDENTIAL]';
  const header = 'Authorization: Digest username="demo, user", realm="example", nonce="TEST_NONCE", uri="/test", response="TEST_RESPONSE"';
  for (const [input, expected] of [
    [header, masked],
    ['> ' + header.replace(', nonce=', ',\r\n>   nonce=') + '\r\n> Next line', '> ' + masked + '\r\n> Next line'],
    ['aUthOrization: dIGEst username="demo",\n  response="TEST_RESPONSE"\nDone', 'aUthOrization: dIGEst [REDACTED:AUTH_CREDENTIAL]\nDone'],
    ['title: ' + JSON.stringify(header), 'title: ' + JSON.stringify(masked)],
  ]) {
    const result = redactSecrets(input);
    assert.equal(result.text, expected);
    assert.equal(result.count, 1);
    assert.deepEqual(result.types, ['AUTH_HEADER_CREDENTIAL']);
    assert.deepEqual(redactSecrets(result.text), { text: expected, count: 0, types: [] });
  }
  for (const placeholder of ['<your-credentials>', '${API_TOKEN}', '[REDACTED:AUTH_CREDENTIAL]']) {
    const text = 'Authorization: Digest ' + placeholder + '\n  unrelated=keep';
    assert.deepEqual(redactSecrets(text), { text, count: 0, types: [] });
  }
});

for (const entry of ['bin/handoff-skills.mjs', 'skills/handoff/scripts/handoff.mjs', 'skills/pickup/scripts/handoff.mjs']) {
  const script = fileURLToPath(new URL('../' + entry, import.meta.url));
  const run = (cwd, ...args) => spawnSync(process.execPath, [script, ...args], {
    cwd, encoding: 'utf8', windowsHide: true,
  });

  test(entry + ' rejects missing or repeated --dir before archiving the current slot', t => {
    const cwd = workspace(t);
    const saved = createOrUpdateHandoff({ cwd, slot: 'plan' });
    for (const args of [['--dir'], ['--dir='], ['--dir', '  '], ['--dir', '--dir=.']]) {
      const result = run(cwd, 'done', 'plan', ...args, '--json');
      assert.equal(result.status, 1, args.join(' '));
      assert.match(JSON.parse(result.stdout).error, /--dir/);
      assert.equal(fs.readFileSync(saved.mdPath, 'utf8'), saved.markdown);
      assert.ok(fs.existsSync(saved.metaPath));
    }
    assert.equal(run(cwd, 'done', 'plan', '--json').status, 0);
  });

  test(entry + ' rejects unsupported write options before touching files or the clipboard', t => {
    const cwd = workspace(t);
    const saved = createOrUpdateHandoff({ cwd, slot: 'plan' });
    const meta = fs.readFileSync(saved.metaPath, 'utf8');
    const originalFiles = fs.readdirSync(path.dirname(saved.mdPath)).sort();
    const hook = fileURLToPath(new URL('./clipboard-fixture.cjs', import.meta.url));
    const log = path.join(cwd, 'clipboard.txt');
    for (const args of [
      ['done', 'plan', '--dry-run'], ['archive', '--dryrun', 'plan'], ['done', '--help'],
      ['done', '--slto', 'other'], ['done', '-plan'], ['done', '-json'], ['done', '  '], ['archive', 'plan', '--json'],
      ['snap', 'plan', '--dry-run'], ['snap', 'plan', '--title'], ['snap', '--slto', 'other'], ['snap', 'plan', '--copy', '--no-copy'],
      ['check', 'plan', '--refresh-meta', '--dry-run'], ['copy', 'plan', '--dry-run'],
    ]) {
      const result = spawnSync(process.execPath, ['--require', hook, script, ...args, '--json'], {
        cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, CLIP_LOG: log, CLIP_FAILURE: '0' },
      });
      assert.equal(result.status, 1, args.join(' '));
      assert.match(JSON.parse(result.stdout).error, /option|slot|Missing value/i);
      assert.equal(fs.readFileSync(saved.mdPath, 'utf8'), saved.markdown);
      assert.equal(fs.readFileSync(saved.metaPath, 'utf8'), meta);
      assert.deepEqual(fs.readdirSync(path.dirname(saved.mdPath)).sort(), originalFiles);
      assert.ok(!fs.existsSync(log));
    }
    assert.equal(run(cwd, 'archive', 'plan', '--json').status, 0);
  });

  test(entry + ' respects numeric boolean values without consuming a leading slot index', t => {
    const cwd = workspace(t);
    const saved = createOrUpdateHandoff({ cwd, slot: 'plan' });
    fs.appendFileSync(saved.mdPath, '\nPASSWORD=TEST_ONLY\n');
    const original = fs.readFileSync(saved.mdPath, 'utf8');
    const meta = fs.readFileSync(saved.metaPath, 'utf8');
    for (const args of [['--fix', '0'], ['--fix=0'], ['--fix', 'false'], ['--fix', 'maybe']]) {
      const result = run(cwd, 'check', 'plan', ...args, '--json');
      assert.equal(result.status, 1);
      assert.equal(JSON.parse(result.stdout).ok, false);
      assert.equal(fs.readFileSync(saved.mdPath, 'utf8'), original);
    }
    const fixed = run(cwd, 'check', 'plan', '--fix=1', '--refresh-meta', '0', '--json');
    assert.equal(fixed.status, 0, fixed.stdout);
    assert.equal(JSON.parse(fixed.stdout).secretsFixed, 1);
    assert.equal(fs.readFileSync(saved.metaPath, 'utf8'), meta);
    createOrUpdateHandoff({ cwd, slot: 'earlier', now: new Date(1000) });
    assert.equal(JSON.parse(run(cwd, 'read', '--json', '1').stdout).slot.slot, 'plan');
  });

  test(entry + ' disables check actions with a leading zero and keeps one-based indexes', t => {
    const cwd = workspace(t);
    const saved = createOrUpdateHandoff({ cwd, slot: 'plan' });
    const meta = fs.readFileSync(saved.metaPath, 'utf8');
    const hook = fileURLToPath(new URL('./clipboard-fixture.cjs', import.meta.url));
    const log = path.join(cwd, 'clipboard.txt');
    const check = (...args) => spawnSync(process.execPath, ['--require', hook, script, 'check', ...args, '--json'], {
      cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, CLIP_LOG: log, CLIP_FAILURE: '0' },
    });
    for (const args of [['--copy', '0'], ['--refresh-meta', '0', 'plan'], ['--copy', '0', '--refresh-meta', '0']]) {
      const p = check(...args);
      assert.equal(p.status, 0, p.stderr + p.stdout);
      assert.equal(JSON.parse(p.stdout).copied, false);
    }
    assert.equal(fs.existsSync(log), false);
    assert.equal(fs.readFileSync(saved.metaPath, 'utf8'), meta);
    fs.appendFileSync(saved.mdPath, '\nPASSWORD=TEST_ONLY\n');
    const original = fs.readFileSync(saved.mdPath, 'utf8');
    const disabled = check('--fix', '0');
    assert.equal(disabled.status, 1);
    assert.equal(JSON.parse(disabled.stdout).secretsFixed, 0);
    assert.equal(fs.readFileSync(saved.mdPath, 'utf8'), original);
    createOrUpdateHandoff({ cwd, slot: 'earlier', now: new Date(1000) });
    assert.equal(check('--fix', '0').status, 2);
    const fixed = check('--fix', '1');
    assert.equal(fixed.status, 0, fixed.stderr + fixed.stdout);
    assert.equal(JSON.parse(fixed.stdout).slot, 'plan');
    assert.equal(JSON.parse(fixed.stdout).secretsFixed, 1);
  });

  test(entry + ' keeps explicit snap slots separate from numeric copy values', t => {
    const cwd = workspace(t);
    const hook = fileURLToPath(new URL('./clipboard-fixture.cjs', import.meta.url));
    const log = path.join(cwd, 'clipboard.txt');
    const snap = (...args) => spawnSync(process.execPath, ['--require', hook, script, 'snap', ...(args.includes('--json') ? [] : ['--json']), ...args], {
      cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, CLIP_LOG: log, CLIP_FAILURE: '0' },
    });
    const originals = ['0', '1'].map(slot => {
      const saved = JSON.parse(snap(slot, '--title', 'original ' + slot).stdout);
      assert.equal(saved.slot, slot);
      return saved;
    });
    for (const [args, copy] of [
      [['--slot', 'demo', '--copy', '0'], false],
      [['--copy', '1', '-s', 'demo'], true],
      [['--copy', '0', '--slot=demo'], false],
      [['--copy', '0', '--s=demo'], false],
      [['--slot', 'demo', '--copy', '1'], true],
      [['-s', 'demo', '--copy=0'], false],
      [['--copy', '0', 'demo'], false],
      [['demo', '--copy', '0'], false],
      [['--no-copy', 'demo'], false],
      [['--json', '1', '--copy', '0', '--slot', 'demo'], false],
    ]) {
      fs.writeFileSync(log, 'untouched');
      const p = snap(...args);
      assert.equal(p.status, 0, p.stderr + p.stdout);
      const saved = JSON.parse(p.stdout);
      assert.equal(saved.slot, 'demo', args.join(' '));
      assert.equal(saved.copied, copy);
      assert.equal(fs.readFileSync(log, 'utf8'), copy ? saved.markdown : 'untouched');
    }
    fs.writeFileSync(log, 'untouched');
    const fallback = JSON.parse(snap('--copy', '0').stdout);
    assert.equal(fallback.slot, 'default');
    assert.equal(fallback.copied, false);
    for (const args of [['--slot'], ['--slot='], ['--slot', '--copy', '0'], ['-s', '  '], ['-s', 'demo', '--slot', 'other'],
      ['--slot', 'demo', '--', '0'], ['demo', '--slot', 'other']]) {
      const p = snap('--copy', ...args);
      assert.equal(p.status, 1, args.join(' '));
      assert.match(JSON.parse(p.stdout).error, /slot/);
    }
    const done = run(cwd, 'done', '--slot', 'demo', '--json', '1');
    assert.equal(done.status, 1);
    assert.match(JSON.parse(done.stdout).error, /slot/);
    for (const saved of [...originals, fallback]) assert.equal(fs.readFileSync(saved.mdPath, 'utf8'), saved.markdown);
    assert.equal(fs.readFileSync(log, 'utf8'), 'untouched');
    assert.equal(JSON.parse(snap('--', '--slot').stdout).slot, 'slot');
    const literal = JSON.parse(snap('--copy', '--', '0').stdout);
    assert.equal(literal.slot, '0');
    assert.equal(literal.copied, true);
    assert.equal(fs.readFileSync(log, 'utf8'), literal.markdown);
  });

  test(entry + ' masks multiline secrets before trimming the error log to 20 lines', t => {
    const cwd = workspace(t);
    const log = path.join(cwd, 'run.log');
    for (const [start, end, type] of [
      ['-----BEGIN PRIVATE KEY-----', '-----END PRIVATE KEY-----', 'PEM_PRIVATE_KEY'],
      ['DB_PASSWORD="start', 'finish"', 'QUOTED_SECRET'],
    ]) {
      fs.writeFileSync(log, [start, ...Array(18).fill('PRIVATE_TEST_DATA'), end, 'after-log'].join('\r\n'));
      const result = run(cwd, 'snap', 'log', '--error-file', log, '--json');
      assert.equal(result.status, 0);
      const note = JSON.parse(result.stdout);
      assert.doesNotMatch(result.stdout, /PRIVATE_TEST_DATA/);
      assert.doesNotMatch(fs.readFileSync(note.mdPath, 'utf8'), /PRIVATE_TEST_DATA/);
      assert.match(note.markdown, /> after-log/);
      assert.equal(note.secretsRedacted, 1);
      assert.deepEqual(note.redactedTypes, [type]);
      assert.equal(checkHandoffFile(cwd, 'log').secretsFound, 0);
    }
  });
}

test('snap masks Digest before taking the log tail and check repairs old partial redactions', t => {
  const cwd = workspace(t);
  const script = fileURLToPath(new URL('../bin/handoff-skills.mjs', import.meta.url));
  const log = path.join(cwd, 'run.log');
  fs.writeFileSync(log, ['Authorization: Digest username="demo",', '  response="TEST_RESPONSE"',
    ...Array(18).fill('trace'), 'end of log'].join('\n'));
  const saved = JSON.parse(execFileSync(process.execPath, [script, 'snap', 'digest', '--error-file', log, '--no-copy', '--json'],
    { cwd, encoding: 'utf8', windowsHide: true }));
  assert.doesNotMatch(saved.markdown, /demo|TEST_RESPONSE/);
  assert.match(saved.markdown, /> end of log/);
  assert.ok(saved.secretsRedacted > 0);
  fs.appendFileSync(saved.mdPath, '> Authorization: Digest [REDACTED:AUTH_CREDENTIAL]"demo", realm="example",\n>   nonce="TEST_NONCE"\n> Next line\n');
  const report = checkHandoffFile(cwd, 'digest');
  assert.equal(report.ok, false);
  assert.equal(report.secretsFound, 1);
  assert.equal(checkHandoffFile(cwd, 'digest', { fix: true }).secretsFixed, 1);
  const repaired = fs.readFileSync(saved.mdPath, 'utf8');
  assert.doesNotMatch(repaired, /demo|TEST_NONCE|example/);
  assert.match(repaired, /> Authorization: Digest \[REDACTED:AUTH_CREDENTIAL\]\n> Next line/);
  assert.equal(checkHandoffFile(cwd, 'digest').secretsFound, 0);
});

test('the npm package includes both installer screenshots referenced by the READMEs', () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const [command, ...args] = process.env.npm_execpath
    ? [process.execPath, process.env.npm_execpath]
    : process.platform === 'win32' ? ['cmd.exe', '/d', '/c', 'npm.cmd'] : ['npm'];
  const [pkg] = JSON.parse(execFileSync(command, [...args, 'pack', '--dry-run', '--json', '--ignore-scripts'],
    { cwd, encoding: 'utf8', windowsHide: true }));
  for (const readme of ['README.md', 'README.zh-CN.md']) {
    const [, image] = fs.readFileSync(path.join(cwd, readme), 'utf8').match(/<img src="\.\/(docs\/installer-[a-z]+\.png)"/);
    assert.equal(pkg.files.find(f => f.path === image)?.size, fs.statSync(path.join(cwd, image)).size, image);
  }
});

test('error-file validation, max-tokens validation, malformed meta timestamps, Chinese headings and standalone --help', (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const cwd = workspace(t);
  const logFile = path.join(cwd, 'run.log');
  fs.writeFileSync(logFile, 'Error: failed cleanly\n', 'utf8');

  for (const entry of ['bin/handoff-skills.mjs', 'skills/handoff/scripts/handoff.mjs', 'skills/pickup/scripts/handoff.mjs']) {
    const run = (...args) => spawnSync(process.execPath, [path.join(root, entry), ...args], {
      cwd, encoding: 'utf8', windowsHide: true,
    });

    // Standalone scripts and main CLI all support --help
    for (const flag of ['--help', '-h', 'help']) {
      const h = run(flag);
      assert.equal(h.status, 0, `${entry} ${flag}`);
      assert.match(h.stdout, /snap|Usage/i, `${entry} ${flag}`);
    }

    // Missing, empty or directory --error-file fails cleanly without writing a handoff or crashing with EISDIR stack
    const missing = run('snap', 'bad-err', '--error-file', path.join(cwd, 'missing.log'), '--json');
    assert.equal(missing.status, 1, entry);
    assert.equal(JSON.parse(missing.stdout).ok, false);
    assert.match(JSON.parse(missing.stdout).error, /not found/i);
    assert.equal(fs.existsSync(path.join(cwd, '.handoff', 'bad-err.md')), false);

    const asDir = run('snap', 'dir-err', '--error-file', cwd, '--json');
    assert.equal(asDir.status, 1, entry);
    assert.equal(JSON.parse(asDir.stdout).ok, false);
    assert.match(JSON.parse(asDir.stdout).error, /not a regular file/i);
    assert.equal(asDir.stderr, '');

    const noVal = run('snap', 'noval-err', '--error-file', '--json');
    assert.equal(noVal.status, 1, entry);
    assert.equal(JSON.parse(noVal.stdout).ok, false);

    // Valid error-file still attaches cleanly
    const good = run('snap', 'good-err', '--error-file', logFile, '--json');
    assert.equal(good.status, 0, entry);
    assert.match(JSON.parse(good.stdout).markdown, /Error: failed cleanly/);

    // Invalid --max-tokens values fail cleanly
    for (const value of ['abc', '0', '-1', '-0.5', undefined]) {
      const res = run('check', 'good-err', '--max-tokens', ...(value ? [value] : []), '--json');
      assert.equal(res.status, 1, entry);
      assert.equal(JSON.parse(res.stdout).ok, false);
      assert.equal(JSON.parse(res.stdout).error, 'Invalid --max-tokens value: ' + (value ?? '(missing)') + '. Expected a positive number.');
    }
  }

  // Malformed updatedAt in sidecar falls back to file mtime instead of NaN
  const metaPath = path.join(cwd, '.handoff', '.meta', 'good-err.json');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  meta.updatedAt = 'not-a-valid-date';
  fs.writeFileSync(metaPath, JSON.stringify(meta), 'utf8');
  const listed = listHandoffSlots(cwd);
  assert.equal(Number.isFinite(listed[0].updatedMs), true);
  const cliList = spawnSync(process.execPath, [path.join(root, 'bin/handoff-skills.mjs'), 'list'], {
    cwd, encoding: 'utf8', windowsHide: true,
  });
  assert.doesNotMatch(cliList.stdout, /NaN/);

  // Chinese section headings pass check without false missing-section warnings
  const cnPath = path.join(cwd, '.handoff', 'cn-headings.md');
  fs.writeFileSync(cnPath, '# Handoff: 中文\n\n## 1. 目标与现状\n- a\n\n## 3. 踩过的坑\n- b\n\n## 4. 下一步\n- c\n', 'utf8');
  const cnCheck = checkHandoffFile(cwd, 'cn-headings', { maxTokens: Number.NaN });
  assert.equal(cnCheck.ok, true);
  assert.equal(cnCheck.maxTokens, 1400);
  assert.deepEqual(cnCheck.warnings, []);
});
