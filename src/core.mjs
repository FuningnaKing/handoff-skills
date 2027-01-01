import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const HANDOFF_DIR = '.handoff';
export const META_DIR = '.meta';
export const HISTORY_DIR = 'history';
export const BACKUP_DIR = '.handoff-skills-backups';
export const STAGE_PREFIX = '.handoff-skills-tmp-';
const LOCAL_DIRS = [HANDOFF_DIR, BACKUP_DIR, STAGE_PREFIX + '*'];
const GIT_EXCLUSIONS = LOCAL_DIRS.map(dir => ':(exclude,glob)**/' + dir + '/**');

const IGNORED_DIRS = new Set([
  '.git',
  HANDOFF_DIR,
  BACKUP_DIR,
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  '.cache',
  '.turbo',
]);

const SECRET_RULES = [
  {
    name: 'PEM_PRIVATE_KEY',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: '[REDACTED:PEM_PRIVATE_KEY]',
  },
  {
    name: 'OPENAI_OR_ANTHROPIC_KEY',
    re: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
    replace: '[REDACTED:API_KEY]',
  },
  {
    name: 'GITHUB_TOKEN',
    re: /\b(?:gh[pousr]\\?_[A-Za-z0-9]{20,}|github\\?_pat\\?_(?:[A-Za-z0-9]|\\?_){20,})\b/g,
    replace: '[REDACTED:GITHUB_TOKEN]',
  },
  {
    name: 'GOOGLE_API_KEY',
    re: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    replace: '[REDACTED:GOOGLE_API_KEY]',
  },
  {
    name: 'AWS_ACCESS_KEY',
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replace: '[REDACTED:AWS_ACCESS_KEY]',
  },
  {
    name: 'SLACK_TOKEN',
    re: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g,
    replace: '[REDACTED:SLACK_TOKEN]',
  },
  {
    name: 'STRIPE_KEY',
    re: /\b(?:pk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/g,
    replace: '[REDACTED:STRIPE_KEY]',
  },
  {
    name: 'NPM_TOKEN',
    re: /\bnpm_[A-Za-z0-9]{30,}\b/g,
    replace: '[REDACTED:NPM_TOKEN]',
  },
  {
    name: 'HF_TOKEN',
    re: /\bhf_[A-Za-z0-9]{25,}\b/g,
    replace: '[REDACTED:HF_TOKEN]',
  },
  {
    name: 'JWT_TOKEN',
    re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replace: '[REDACTED:JWT]',
  },
  {
    name: 'BEARER_TOKEN',
    re: /\b(Bearer[ \t]+)(?!\[REDACTED)([A-Za-z0-9._~+/=-]{16,})(?![A-Za-z0-9._~+/=-])/gi,
    replace: '$1[REDACTED:BEARER_TOKEN]',
  },
  {
    name: 'URI_CREDENTIAL',
    re: /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|https?)\\?:\/\/[^:\s/@]*:)((?:[^\s/?#"'`<>)\]]+|[^@\s/]+))(@)/gi,
    replace: '$1[REDACTED:URI_PASSWORD]$3',
  },
];

// Match the key separately so a non-credential (e.g. "title:") never consumes
// a credential later on the same line. Markdown allows the colon inside bold.
const CREDENTIAL_PREFIX = /(?:^|(?<=[:：=])|(?<![\w.-])-|[，。；！？、（【“‘\s>*+`"'({[,])(?:\\?\*\\?\*)?(?:\\?["'`])?(api[ \t]+(?:key|密钥)|(?:[a-z0-9\u4e00-\u9fff.-]|\\?_)+)(?:\\?["'`”’])?(?:\\?\*\\?\*)?[ \t]*([:=：])/gim;
const CREDENTIAL_KEY = /(?:API_?KEY|SECRET(?:_?KEY)?|TOKEN|PASSWORD|PASSWD|PRIVATE_?KEY|ACCESS_?KEY|AUTH_?KEY|(?:^|_)PASS|密码|密钥|令牌|口令)(?:$|_|\d|value$)/i;
const METRIC_KEY = /^(?:max_?tokens?|tokens?_?(?:estimate|count|budget|limit|usage)|secrets?_?(?:found|fixed|redacted))$/i;
const SAFE_VALUE = /^(?:\[REDACTED:[A-Z_]+\]|<(?:your[-_ ])?(?:api[-_ ]?key|token|password|secret)>|\$\{[a-z_]\w*\}|(?:process\.env|os\.environ|os\.getenv|config|env|args|req|this)[.([][\w.'"\]()]+)$/i;
// The closing quote must match the opener. Escaped characters and other
// quote types belong to the value. An unclosed quote runs to the line end.
const QUOTED_VALUE = /(["'`])((?:\\(?:[^\r\n]|(?=[\r\n]|$))|(?!\1)[^\\\r\n])*)(?:\1|(?=[\r\n]|$))/y;
const SMART_VALUE = /“([^”\r\n]*)”|‘([^’\r\n]*)’/y;
const BARE_VALUE = /[^\r\n]+/y;
// Continue a quoted .env value only through a matching close. Stop at
// section breaks and new assignments so a typo cannot eat the next section.
const CONTINUATION = /(["'])(?:\\[^\r\n]|(?!\1)[^\\\r\n]|\r?\n(?![ \t]*(?:\r?\n|#|[a-z_]\w*[ \t]*=)))*\1/iy;

const AUTHORIZATION = /authorization$/i;
const AUTH_SCHEME = /^[ \t]*(Basic|Token|ApiKey|Bearer|Digest)(?:[ \t]+|$)/i;
const AUTH_PLACEHOLDER = /^(?:\[REDACTED:[A-Z_]+\]|<(?:your[-_ ])?(?:token|credentials?|secret|api[-_ ]?key)>|\$\{[a-z_]\w*\})$/i;

// Bound quoted headers and credentials to their string. Digest headers
// in plain logs may instead continue onto comma-separated parameter lines.
function redactAuthorizationHeaders(text, types) {
  const header = /(\\?\*\\?\*)?\b(?:proxy[-_ ]?|x-)?Authorization["'\x60]?(?:\\?\*\\?\*)?[ \t]*[:：]\1[ \t]*/gi;
  // A folded header must continue on an indented line, possibly in a Markdown quote.
  const fold = /\r?\n(?:[ \t]*>)*[ \t]+(?=[^ \t\r\n#>])/y;
  function afterFold(pos) {
    fold.lastIndex = pos;
    return fold.test(text) ? fold.lastIndex : pos;
  }
  const parameter = /\r?\n[ \t]*(?:>[ \t]*)*(,[ \t]*)?[a-z][\w*-]*[ \t]*=[^\r\n]*/iy;
  let count = 0;
  let cursor = 0;
  let result = '';
  for (let match; (match = header.exec(text));) {
    const start = afterFold(header.lastIndex);
    // An entire header can be quoted (curl -H), or only its value.
    // Use the matching unescaped delimiter so subsequent flags survive.
    QUOTED_VALUE.lastIndex = match.index - 1;
    const arg = /["'\x60]/.test(text[match.index - 1]) && QUOTED_VALUE.exec(text);
    const embedded = arg && arg[2].startsWith(match[0]) && arg[0].length === arg[2].length + 2;
    QUOTED_VALUE.lastIndex = BARE_VALUE.lastIndex = start;
    const quoted = !embedded && QUOTED_VALUE.exec(text);
    const line = embedded ? arg[2].slice(match[0].length) : quoted ? quoted[2] : BARE_VALUE.exec(text)?.[0];
    if (!line) continue;
    const prefix = AUTH_SCHEME.exec(line);
    if (!prefix) {
      const value = line.trimEnd();
      if (!value || AUTH_PLACEHOLDER.test(value) || SAFE_VALUE.test(value)) continue;
      const pos = start + (quoted ? 1 : 0);
      result += text.slice(cursor, pos) + '[REDACTED:AUTH_CREDENTIAL]';
      cursor = header.lastIndex = pos + value.length;
      types.add('AUTH_HEADER_CREDENTIAL');
      count++;
      continue;
    }
    const digest = /^digest$/i.test(prefix[1]);
    let valueStart = start + (quoted ? 1 : 0) + prefix[0].length;
    let value = line.slice(prefix[0].length);
    if (!quoted && !embedded && !digest) {
      if (!value) {
        valueStart = afterFold(valueStart);
        BARE_VALUE.lastIndex = valueStart;
        value = BARE_VALUE.exec(text)?.[0] ?? '';
      }
      QUOTED_VALUE.lastIndex = valueStart;
      const token = QUOTED_VALUE.exec(text);
      if (token) {
        // Keep the delimiters so a later scan sees the same value boundary.
        valueStart++;
        value = token[2];
      } else {
        // Retain adjacent log fields, but mask multi-word credentials in full.
        value = value.split(/["'\x60,;)\\，。；！？]|[ \t](?=[a-z][\w.-]*(?:=[^= \t]|:[ \t]))/i, 1)[0].trimEnd();
      }
    }
    header.lastIndex = valueStart + value.length;
    if (!quoted && !embedded && digest) {
      for (;;) {
        parameter.lastIndex = header.lastIndex;
        const next = parameter.exec(text);
        if (!next || (value.trim() && !value.trimEnd().endsWith(',') && !next[1])) break;
        value = next[0].trimEnd();
        header.lastIndex = parameter.lastIndex;
      }
    }
    if (!value.trim() || AUTH_PLACEHOLDER.test(value.trim())) continue;
    const bearer = /^bearer$/i.test(prefix[1]);
    const marker = bearer ? '[REDACTED:BEARER_TOKEN]' : '[REDACTED:AUTH_CREDENTIAL]';
    result += text.slice(cursor, valueStart) + (digest && !/\s$/.test(prefix[0]) ? ' ' : '') + marker;
    cursor = header.lastIndex;
    types.add(bearer ? 'BEARER_TOKEN' : 'AUTH_HEADER_CREDENTIAL');
    count++;
  }
  return { text: result + text.slice(cursor), count };
}

function isCredentialKey(key) {
  const normalized = key.replaceAll('\\_', '_').replace(/[-. \t]+/g, '_');
  return !METRIC_KEY.test(normalized) && CREDENTIAL_KEY.test(normalized.replace(/(密码|密钥|令牌|口令)(?:是|为|改为|设为|设置为)$/, '$1'));
}

function redactCredentials(text, types) {
  const auth = redactAuthorizationHeaders(text, types);
  let count = auth.count;
  // Only consume a value for a credential key. Other parameters can
  // contain nested links with their own sensitive query or fragment.
  const query = /[?&#](?:amp;)?([\w.%+\u4e00-\u9fff-]+)=/g;
  const parameter = /[^\s&#"`<>，。；！？]+/y;
  let offset = 0;
  let masked = '';
  text = auth.text;
  for (let match; (match = query.exec(text));) {
    // Decode only the key. URLSearchParams tolerates malformed escapes.
    const key = new URLSearchParams(match[1] + '=').keys().next().value;
    if (!isCredentialKey(key)) continue;
    let start = query.lastIndex;
    QUOTED_VALUE.lastIndex = parameter.lastIndex = start;
    const quoted = QUOTED_VALUE.exec(text);
    const value = quoted ? quoted[2] : parameter.exec(text)?.[0].replace(/[)']+$/, '');
    if (!value || SAFE_VALUE.test(value)) continue;
    if (quoted) start++;
    masked += text.slice(offset, start) + '[REDACTED:SECRET]';
    offset = query.lastIndex = start + value.length;
    types.add('URL_PARAMETER_SECRET');
    count++;
  }
  text = masked + text.slice(offset);
  let cursor = 0;
  let result = '';
  CREDENTIAL_PREFIX.lastIndex = 0;
  for (let match; (match = CREDENTIAL_PREFIX.exec(text));) {
    const key = match[1];
    const separator = match[2];
    if (!isCredentialKey(key)) continue;
    let start = CREDENTIAL_PREFIX.lastIndex;
    // Consume closing bold marks only after recognizing the sensitive key.
    if (/\\?\*\\?\*/.test(match[0])) start += text.slice(start).match(/^(?:\\?\*\\?\*)/)?.[0].length ?? 0;
    while (text[start] === ' ' || text[start] === '\t') start++;
    QUOTED_VALUE.lastIndex = SMART_VALUE.lastIndex = BARE_VALUE.lastIndex = start;
    const quoted = QUOTED_VALUE.exec(text) ?? SMART_VALUE.exec(text);
    let value;
    if (quoted) {
      value = quoted[2] ?? quoted[1];
      if (quoted[0].length === value.length + 1) {
        CONTINUATION.lastIndex = start;
        const multiline = CONTINUATION.exec(text);
        if (multiline) value = multiline[0].slice(1, -1);
      }
      start++;
    } else {
      const bare = BARE_VALUE.exec(text);
      if (!bare) continue;
      // A literal # within a password is data, not a trailing comment.
      value = bare[0].split(/[ \t]+#/, 1)[0].trimEnd();
      // Only a key opened inside inline code has a closing backtick.
      if (match[0].split('`').length === 2 && match[0].indexOf('`') < match[0].indexOf(match[1])) {
        value = value.split(/\\?`/, 1)[0];
      }
      if (/^token$/i.test(key) && separator === ':' &&
          /^(?:keep under|estimated at|about|up to)\s+[\d,.]+\s+tokens?\b/i.test(value)) continue;
    }
    if (!value || SAFE_VALUE.test(value.trim())) continue;
    result += text.slice(cursor, start) + '[REDACTED:SECRET]';
    cursor = start + value.length;
    CREDENTIAL_PREFIX.lastIndex = cursor;
    types.add(quoted ? 'QUOTED_SECRET' : separator === '=' ? 'ENV_ASSIGN_SECRET' : 'COLON_CREDENTIAL_SECRET');
    count++;
  }
  return { text: result + text.slice(cursor), count };
}

/**
 * Redacts API keys, tokens, PEM blocks, URI passwords, and .env secrets
 * deterministically before anything is written to disk or copied to clipboard.
 */
export function redactSecrets(input) {
  let text = String(input ?? '');
  let count = 0;
  const types = new Set();

  for (const rule of SECRET_RULES) {
    rule.re.lastIndex = 0;
    let ruleHits = 0;
    if (typeof rule.replace === 'function') {
      text = text.replace(rule.re, (...args) => {
        const fullMatch = args[0];
        const next = rule.replace(...args);
        if (next !== fullMatch) ruleHits++;
        return next;
      });
    } else {
      text = text.replace(rule.re, (...args) => {
        const fullMatch = args[0];
        // Emulate standard replacement template ($1, $2, $3) accurately
        const next = rule.replace.replace(/\$(\d+)/g, (_, idx) => args[Number(idx)] ?? '');
        if (next !== fullMatch) ruleHits++;
        return next;
      });
    }
    if (ruleHits > 0) {
      count += ruleHits;
      types.add(rule.name);
    }
  }

  // Match container boundaries and HAR-style header pairs in one pass.
  // Name and value can appear in either order, but must be siblings.
  function indexJson(source) {
    const ends = new Map(), headers = new Map(), stack = [];
    const tokens = /("(?:[^"\\\r\n]|\\.)*")(\s*:\s*)?|[{}[\]]/g;
    const literal = /"(?:[^"\\\r\n]|\\.)*"/y;
    for (let token; (token = tokens.exec(source));) {
      if (token[1]) {
        const parent = stack.at(-1);
        if (!token[2] || !parent) continue;
        let key;
        try { key = JSON.parse(token[1]); } catch { continue; }
        if (/^value$/i.test(key)) parent.values.push(tokens.lastIndex);
        if (!/^(name|key)$/i.test(key)) continue;
        literal.lastIndex = tokens.lastIndex;
        const raw = literal.exec(source);
        if (!raw) continue;
        let name;
        try { name = JSON.parse(raw[0]); } catch { continue; }
        if (AUTHORIZATION.test(name) || isCredentialKey(name)) parent.name = name;
      } else if (token[0] === '{' || token[0] === '[') {
        stack.push({ start: token.index, values: [] });
      } else if (stack.length) {
        const parent = stack.pop();
        ends.set(parent.start, tokens.lastIndex);
        if (parent.name) for (const pos of parent.values) headers.set(pos, parent.name);
      }
    }
    return { ends, headers };
  }

  // Scan JSON log fields separately, then scan the enclosing text with each
  // field represented by one opaque marker. An outer .env secret can contain
  // a whole JSON object, in which case its fields must disappear with it.
  function scanFields(input) {
    // Ignore Markdown quote prefixes for parsing only. Keep offsets identical
    // so every unchanged slice, including indentation and CRLF, stays intact.
    const source = input.replace(/^[ \t]*(?:>[ \t]*)+/gm, s => ' '.repeat(s.length));
    const { ends, headers } = indexJson(source);
    const field = /([{[,]\s*)(?:("(?:[^"\\\r\n]|\\.)*")\s*:\s*)?("(?:[^"\\\r\n]|\\.)*"|null|true|false|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?=\s*[,}\]])|(?:^|[\s{,])("(?:[^"\\\r\n]|\\.)*"|[\w.\u4e00-\u9fff-]+)\s*[:=：]\s*(?=[{[])/g;
    const fields = [];
    let marker = '\0@';
    while (input.includes(marker)) marker += marker.slice(1);
    let cursor = 0, outer = '';
    for (let match; (match = field.exec(source));) {
      const [, lead, name, raw, containerKey] = match;
      const start = field.lastIndex - (raw?.length ?? 0);
      let key = headers.get(start) ?? containerKey ?? name ?? '';
      if (key.startsWith('"')) {
        try { key = JSON.parse(key); } catch { continue; }
      }
      const auth = AUTHORIZATION.test(key);
      const sensitive = auth || isCredentialKey(key);
      if (containerKey) {
        if (!sensitive || source.startsWith('[REDACTED:', start)) continue;
        const end = ends.get(start);
        if (!end) continue;
        try { JSON.parse(source.slice(start, end)); } catch { continue; }
        outer += input.slice(cursor, start) + '"[REDACTED:SECRET]"';
        cursor = field.lastIndex = end;
        types.add('QUOTED_SECRET');
        count++;
        continue;
      }

      let decoded;
      try { decoded = JSON.parse(raw); } catch { continue; }
      let value = raw;
      if (sensitive) {
        // A JSON string has a known end. Mask the complete authorization
        // value, including short tokens, custom schemes and trailing words.
        const content = String(decoded ?? '').trim();
        const scheme = auth && AUTH_SCHEME.exec(content);
        const credential = scheme ? content.slice(scheme[0].length) : content;
        if (credential && !SAFE_VALUE.test(credential) && !(auth && AUTH_PLACEHOLDER.test(credential))) {
          const bearer = scheme && /^bearer$/i.test(scheme[1]);
          const label = bearer ? 'BEARER_TOKEN' : auth ? 'AUTH_CREDENTIAL' : 'SECRET';
          value = JSON.stringify((scheme ? scheme[1] + ' ' : '') + '[REDACTED:' + label + ']');
          types.add(bearer ? 'BEARER_TOKEN' : auth ? 'AUTH_HEADER_CREDENTIAL' : 'QUOTED_SECRET');
          count++;
        }
      } else if (typeof decoded === 'string') {
        // Decode each layer of an escaped log message independently.
        const before = count;
        const result = scanFields(decoded);
        if (count !== before) value = JSON.stringify(result);
      }
      const keyStart = match.index + lead.length;
      const index = fields.push(input.slice(keyStart, start) + value) - 1;
      outer += input.slice(cursor, keyStart) + marker + index + '\0';
      cursor = field.lastIndex;
    }
    const result = redactCredentials(outer + input.slice(cursor), types);
    count += result.count;
    if (!fields.length) return result.text;
    return result.text.replace(new RegExp(marker + '(\\d+)\\0', 'g'), (_, i) => fields[i]);
  }

  // The title is a JSON-quoted scalar. Scan its decoded value so embedded
  // quotes don't change how much of the header the credential matcher eats.
  const parts = text.split(/^(title:[ \t]*"[^\r\n]*"[ \t]*)$/m);
  for (let i = 0; i < parts.length; i++) {
    let decoded;
    if (i % 2) {
      try { decoded = JSON.parse(parts[i].slice(6)); } catch { /* scan malformed input as ordinary text */ }
    }
    const before = count;
    const result = scanFields(decoded ?? parts[i]);
    if (count !== before) parts[i] = decoded === undefined ? result : 'title: ' + JSON.stringify(result);
  }
  return { text: parts.join(''), count, types: [...types] };
}

// Some chat editors serialize pasted text as escaped Markdown. Only unwrap
// a complete, recognizable handoff, never arbitrary paths or code samples.
function unwrapChatPaste(text) {
  if (!/^\\---\\\r?\nslot: [^\r\n]+\\\r?\n/.test(text) ||
      !/^\\---\\\r?\n(?:\\\r?\n)*\\# Handoff: /m.test(text)) return text;
  return text
    .replace(/\\\r?\n/g, '\n')
    .replace(/^(?:&#x20;[ \t]*)+/gm, '  ')
    .replace(/^([ \t]*)\\([#>-])/gm, '$1$2')
    .replace(/^(\d+)\\\./gm, '$1.')
    // Preserve separators in inline Windows paths such as C:\_src\*.js.
    .replace(/\\`((?:[a-z]:\\|\\\\)[^\r\n]*?)\\`|\\([`*_:<>])/gi,
      (_, windowsPath, mark) => windowsPath ? '`' + windowsPath + '`' : mark);
}

// Render the handoff template for chat without modifying the Markdown file.
// Match inline code first so glob patterns and literal Windows paths survive.
function plainHandoff(markdown) {
  const lines = markdown.split(/\r?\n/);
  const headerEnd = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
  const output = [];
  for (const [index, line] of lines.entries()) {
    if (headerEnd > 0 && index <= headerEnd) {
      if (index > 0 && index < headerEnd) output.push(line);
      continue;
    }
    const trimmed = line.trimStart();
    if (/^<!-- (?:Fill in|Confirmed|Approaches|Ordered).*-->$/.test(trimmed)) continue;
    const text = trimmed
      .replace(/^#{1,6}\s+/, '')
      .replace(/^(\d+)\.\s+/, '$1 · ')
      .replace(/^[-*+]\s+/, line === trimmed ? '• ' : '◦ ')
      .replace(/^>\s?/, '│ ')
      .replace(/`([^`]+)`|\*\*((?:[^*`]|`[^`]+`)+)\*\*/g,
        (_, code, bold) => code ?? bold.replace(/`([^`]+)`/g, '$1'));
    output.push(text);
  }
  return output.join('\n');
}

export function readErrorLogFile(errorFile) {
  if (!errorFile) return '';
  let stat;
  try {
    stat = fs.statSync(errorFile);
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`Error file not found: ${errorFile}`);
    throw new Error(`Cannot access error file: ${errorFile} (${err.code || err.message})`);
  }
  if (!stat.isFile()) {
    throw new Error(`Error file is not a regular file: ${errorFile}`);
  }
  return fs.readFileSync(errorFile, 'utf8');
}

export function readHandoffContent(mdPath, plain = false) {
  const raw = fs.readFileSync(mdPath, 'utf8');
  const safe = redactSecrets(plain ? unwrapChatPaste(raw) : raw);
  if (!plain) return safe;
  // Removing markup can expose credential names split by formatting.
  const rendered = redactSecrets(plainHandoff(safe.text));
  return { text: rendered.text, ...redactionSummary(safe, rendered) };
}

/**
 * Estimates LLM token count (calibrated for mixed English & CJK text).
 */
export function estimateTokens(text) {
  const s = String(text ?? '');
  if (!s) return 0;
  const cjk = (s.match(/[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/g) || []).length;
  const other = s.length - cjk;
  return Math.ceil(cjk * 0.7 + other / 3.8);
}

/**
 * Sanitizes a user or branch slot name into a safe cross-platform filename stem.
 */
export function sanitizeSlot(raw, fallback = 'default') {
  const cleaned = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\\/]+/g, '-')
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

function runGit(cwd, args) {
  try {
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { ok: true, stdout: args.includes('-z') ? out : out.replace(/\r\n/g, '\n') };
  } catch {
    return { ok: false, stdout: '' };
  }
}

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_DIR_DEPTH = 6;
const MAX_FILES = 500;
const MAX_DIRTY = 200;

// Inventory completeness and fingerprint coverage are independent. For
// example, a large file has a known path, but no comparable fingerprint.
function markIncomplete(coverage, reason, missingPaths = false) {
  if (missingPaths) coverage.listComplete = false;
  if (!coverage.reasons.includes(reason)) coverage.reasons.push(reason);
}

export function hashFile(absPath, coverage = { reasons: [] }) {
  try {
    const stat = fs.lstatSync(absPath);
    if (!stat.isFile()) {
      markIncomplete(coverage, 'Non-regular file or symbolic link skipped.');
    } else if (stat.size > MAX_FILE_BYTES) {
      markIncomplete(coverage, 'File exceeds the 2 MiB hash limit.');
    } else {
      const buf = fs.readFileSync(absPath);
      return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    }
  } catch {
    markIncomplete(coverage, 'Could not read a file for hashing.');
  }
  return null;
}

function scanWorkspaceFiles(rootDir, coverage) {
  const found = [];
  function walk(dir, depth) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      markIncomplete(coverage, 'Could not list a directory.', true);
      return;
    }
    // Pick the same window across filesystems, independent of modification time.
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const ent of entries) {
      if (IGNORED_DIRS.has(ent.name) || (ent.isDirectory() && ent.name.startsWith(STAGE_PREFIX))) continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (depth >= MAX_DIR_DEPTH) {
          markIncomplete(coverage, `Directory depth exceeds ${MAX_DIR_DEPTH}.`, true);
        } else if (walk(abs, depth + 1)) {
          return true;
        }
      } else if (ent.isFile()) {
        if (found.length === MAX_FILES) {
          markIncomplete(coverage, `Workspace exceeds ${MAX_FILES} files.`, true);
          return true;
        }
        const rel = path.relative(rootDir, abs).split(path.sep).join('/');
        let mtimeMs = 0;
        try {
          mtimeMs = fs.lstatSync(abs).mtimeMs;
        } catch {
          markIncomplete(coverage, 'Could not inspect a workspace file.');
        }
        found.push({ rel, abs, mtimeMs });
      } else {
        markIncomplete(coverage, 'Non-regular file or symbolic link skipped.', true);
      }
    }
  }
  walk(rootDir, 0);
  return found;
}

export function findGitRoot(cwd) {
  const top = runGit(cwd, ['rev-parse', '--show-toplevel']);
  return top.ok && top.stdout ? path.resolve(top.stdout.replace(/\n$/, '')) : null;
}

function isGitDeletion(xy) {
  return (xy[1] === 'D' && xy[0] !== 'U') || xy === 'D ';
}

// Porcelain v2 reports the index modes and object IDs in the same scan as
// the status. Only the fixed prefix is space-delimited, never the path.
function gitStatusEntry(record, original) {
  if (record.startsWith('? ')) return { xy: '??', rel: record.slice(2) };
  const fields = record.split(' ');
  const [kind, status] = fields;
  if (!/^[12u]$/.test(kind) || !/^[.MADRCUT]{2}$/.test(status)) return null;
  if (kind === '2' && !original) return null;
  const xy = status.replaceAll('.', ' ');
  const unmerged = kind === 'u';
  const rel = fields.slice(unmerged ? 10 : kind === '2' ? 9 : 8).join(' ');
  if (xy[0] === ' ') return { xy, rel };
  // Unmerged entries have three stages (base, ours, theirs).
  const modes = unmerged ? fields.slice(3, 6) : [fields[4]];
  const ids = unmerged ? fields.slice(7, 10) : [fields[7]];
  if (!modes.every(m => /^\d{6}$/.test(m)) || !ids.every(id => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id))) return null;
  const index = [...modes, ...ids];
  if (original) index.push(original);
  return { xy, rel, index: index.join(' ') };
}

/**
 * Collects a deterministic, read-only workspace snapshot (Git or non-Git).
 */
export function collectWorkspaceSnapshot(cwd = process.cwd()) {
  const root = path.resolve(cwd);
  const repoRoot = findGitRoot(root);
  const coverage = { listComplete: true, reasons: [] };
  const fileHashes = Object.create(null);
  const isGit = Boolean(repoRoot);
  if (!isGit) {
    if (fs.existsSync(path.join(root, '.git'))) {
      markIncomplete(coverage, 'Could not resolve Git repository.', true);
    }
    const entries = scanWorkspaceFiles(root, coverage);
    const allFiles = entries.map(f => f.rel);
    for (const f of entries) {
      const h = hashFile(f.abs, coverage);
      if (h) fileHashes[f.rel] = h;
    }
    const recent = entries.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 20);
    return {
      vcs: 'none',
      root,
      branch: null,
      headSha: null,
      headSubject: null,
      staged: [],
      modified: [],
      untracked: [],
      recentFiles: recent.map((f) => f.rel),
      knownFiles: allFiles,
      coverage,
      diffStat: '',
      recentCommits: [],
      fileHashes,
    };
  }

  const branchRes = runGit(repoRoot, ['symbolic-ref', '--short', 'HEAD']);
  const branch = branchRes.ok ? branchRes.stdout.trim() : 'HEAD';
  const headRes = runGit(repoRoot, ['rev-parse', '--short=12', 'HEAD']);
  const headSha = headRes.ok ? headRes.stdout.trim() : null;
  const subjRes = runGit(repoRoot, ['log', '-1', '--pretty=%s']);
  const headSubject = subjRes.ok ? subjRes.stdout.trim() : null;
  const logRes = runGit(repoRoot, ['log', '-n', '3', '--pretty=%h %s']);
  const recentCommits = logRes.ok
    ? logRes.stdout
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
    : [];

  const statusRes = runGit(repoRoot, ['status', '--porcelain=v2', '-z', '-uall', '--', ...GIT_EXCLUSIONS]);
  const staged = [];
  const modified = [];
  const untracked = [];
  const gitStatus = Object.create(null);
  const gitIndex = Object.create(null);

  if (!statusRes.ok) {
    markIncomplete(coverage, 'Git status unavailable.', true);
  } else {
    // Porcelain -z emits raw paths. A rename/copy is destination NUL source NUL.
    const records = statusRes.stdout.split('\0');
    if (records.at(-1)) markIncomplete(coverage, 'Truncated Git status.', true);
    for (let i = 0; i < records.length - 1; i++) {
      const record = records[i];
      const original = record.startsWith('2 ') ? records[++i] : undefined;
      const entry = gitStatusEntry(record, original);
      if (!entry?.rel) {
        markIncomplete(coverage, 'Unrecognized Git status record.', true);
        continue;
      }
      const { xy, rel, index } = entry;
      if (rel === HANDOFF_DIR) continue;
      gitStatus[rel] = xy;
      if (index) gitIndex[rel] = index;
      if (xy === '??') {
        untracked.push(rel);
      } else {
        if (xy[0] !== ' ') staged.push(rel);
        if (xy[1] !== ' ') modified.push(rel);
      }
    }
  }

  const diffStatRes = runGit(repoRoot, ['diff', '--stat', 'HEAD', '--', ...GIT_EXCLUSIONS]);
  const diffStatFallback = !diffStatRes.ok ? runGit(repoRoot, ['diff', '--stat', '--', ...GIT_EXCLUSIONS]) : diffStatRes;
  const diffStatLines = (diffStatFallback.stdout || '')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter(Boolean);
  const diffStat =
    diffStatLines.length > 25
      ? [...diffStatLines.slice(0, 24), `... (${diffStatLines.length - 24} more lines omitted)`].join('\n')
      : diffStatLines.join('\n');

  const knownFiles = Object.keys(gitStatus);
  const toHash = knownFiles.filter(rel => !isGitDeletion(gitStatus[rel]));
  if (toHash.length > MAX_DIRTY) {
    markIncomplete(coverage, `More than ${MAX_DIRTY} dirty Git files to hash.`);
  }
  for (const rel of toHash.slice(0, MAX_DIRTY)) {
    const h = hashFile(path.join(repoRoot, rel), coverage);
    if (h) fileHashes[rel] = h;
  }

  return {
    vcs: 'git',
    root: repoRoot,
    branch,
    headSha,
    headSubject,
    staged,
    modified,
    untracked,
    knownFiles,
    gitStatus,
    gitIndex,
    coverage,
    recentFiles: [],
    diffStat,
    recentCommits,
    fileHashes,
  };
}

/**
 * Excludes notes, installer backups and staging via `.git/info/exclude` without
 * touching the repository's tracked `.gitignore`.
 */
export function ensureGitExclude(repoRoot) {
  try {
    const gitDirRes = runGit(repoRoot, ['rev-parse', '--git-common-dir']);
    if (!gitDirRes.ok || !gitDirRes.stdout.trim()) return false;
    const rawGitDir = gitDirRes.stdout.trim();
    const gitDir = path.isAbsolute(rawGitDir) ? rawGitDir : path.resolve(repoRoot, rawGitDir);
    const infoDir = path.join(gitDir, 'info');
    const excludeFile = path.join(infoDir, 'exclude');
    fs.mkdirSync(infoDir, { recursive: true });
    const existing = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, 'utf8') : '';
    const lines = existing.split(/\r?\n/).map((l) => l.trim());
    const missing = LOCAL_DIRS.filter(dir => !lines.includes(dir + '/') && !lines.includes(dir));
    if (!missing.length) return false;
    const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
    fs.appendFileSync(excludeFile, prefix + '# handoff-skills local files\n' +
      missing.map(dir => dir + '/\n').join(''), 'utf8');
    return true;
  } catch {
    return false;
  }
}

export function getHandoffPaths(cwd, slot) {
  const root = path.resolve(cwd);
  const dir = path.join(root, HANDOFF_DIR);
  const metaDir = path.join(dir, META_DIR);
  const historyDir = path.join(dir, HISTORY_DIR);
  const safeSlot = sanitizeSlot(slot);
  return {
    root,
    dir,
    metaDir,
    historyDir,
    slot: safeSlot,
    mdPath: path.join(dir, `${safeSlot}.md`),
    metaPath: path.join(metaDir, `${safeSlot}.json`),
  };
}

export function atomicWriteFile(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`
  );
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

// Recovery must never replace an existing slot (even an orphaned sidecar).
// Publish the Markdown last, so a reader cannot see a note without metadata.
function createExclusiveSlot(paths, markdown, metadata) {
  for (const dir of [paths.dir, paths.metaDir]) {
    try { fs.mkdirSync(dir, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe handoff directory.');
  }
  const created = [];
  try {
    for (const [file, data] of [[paths.metaPath, metadata], [paths.mdPath, markdown]]) {
      const fd = fs.openSync(file, 'wx', 0o600);
      try {
        created.push([file, fs.fstatSync(fd, { bigint: true })]);
        fs.writeFileSync(fd, data, 'utf8');
      } finally { fs.closeSync(fd); }
    }
  } catch (error) {
    for (const [file, before] of created.reverse()) {
      const after = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (after?.ino === before.ino && after.dev === before.dev) fs.unlinkSync(file);
    }
    throw error;
  }
}

function formatArchiveStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function archiveExistingSlot(paths, now = new Date()) {
  if (!fs.existsSync(paths.mdPath)) return null;
  fs.mkdirSync(paths.historyDir, { recursive: true });
  const stem = path.join(paths.historyDir, `${paths.slot}_${formatArchiveStamp(now)}`);
  // Reserve the destination during the copy, even across concurrent writers.
  for (let i = 0; ; i++) {
    const dest = i === 0 ? `${stem}.md` : `${stem}_${i}.md`;
    try {
      fs.copyFileSync(paths.mdPath, dest, fs.constants.COPYFILE_EXCL);
      return dest;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

export function formatFactSnapshotBlock(snap, extraErrorLog = '') {
  const lines = [];
  if (snap.vcs === 'git') {
    lines.push(`- **Repo**: \`${path.basename(snap.root)}\` | **Branch**: \`${snap.branch}\` | **HEAD**: \`${snap.headSha || 'none'}\`${snap.headSubject ? ` (${snap.headSubject})` : ''}`);
    const dirtyAll = [
      ...snap.staged.map((f) => `staged: \`${f}\``),
      ...snap.modified.map((f) => `modified: \`${f}\``),
      ...snap.untracked.map((f) => `untracked: \`${f}\``),
    ];
    if (snap.coverage?.listComplete === false) {
      lines.push('- **Working Tree**: status unavailable');
    } else if (dirtyAll.length === 0) {
      lines.push('- **Working Tree**: clean');
    } else {
      const shown = dirtyAll.slice(0, 25);
      lines.push(`- **Working Tree (${dirtyAll.length} change${dirtyAll.length === 1 ? '' : 's'})**:`);
      for (const item of shown) lines.push(`  - ${item}`);
      if (dirtyAll.length > shown.length) {
        lines.push(`  - ... (+${dirtyAll.length - shown.length} more)`);
      }
    }
    if (snap.diffStat) {
      lines.push('- **Diff Summary**:');
      for (const dl of snap.diffStat.split('\n')) {
        lines.push(`  - \`${dl.trim()}\``);
      }
    }
  } else {
    lines.push(`- **Directory**: \`${path.basename(snap.root)}\` (non-Git workspace)`);
    if (snap.recentFiles.length > 0) {
      lines.push('- **Recently Modified Files**:');
      for (const f of snap.recentFiles.slice(0, 15)) {
        lines.push(`  - \`${f}\``);
      }
    }
  }

  if (snap.coverage?.reasons.length) {
    lines.push('- **Partial verification** — ' + snap.coverage.reasons.join(' '));
  }

  if (extraErrorLog.trim()) {
    const tailLines = extraErrorLog.replace(/\r\n/g, '\n').split('\n').slice(-20);
    lines.push('', '### Last Command / Error Output (Tail)');
    for (const tl of tailLines) {
      lines.push(`> ${tl}`);
    }
  }

  return lines.join('\n');
}

export function resolveDefaultSlot(snap, explicitSlot) {
  if (explicitSlot && String(explicitSlot).trim()) {
    return sanitizeSlot(explicitSlot);
  }
  if (snap.vcs === 'git' && snap.branch && !['main', 'master', 'HEAD', 'detached'].includes(snap.branch)) {
    return sanitizeSlot(snap.branch);
  }
  return 'default';
}

export function buildHandoffDocument({
  slot,
  title,
  agent = 'unknown',
  snap,
  goal = '',
  userInstructions = '',
  verified = '',
  pitfalls = '',
  deadEnds = '',
  nextSteps = '',
  errorLog = '',
  now = new Date(),
}) {
  const iso = now.toISOString();
  // A tail can lose the opening line of a key, quoted value or folded header.
  const log = redactSecrets(errorLog);
  const facts = formatFactSnapshotBlock(snap, log.text);
  const rawDoc = [
    '---',
    `slot: ${slot}`,
    `title: ${JSON.stringify(title || slot)}`,
    `updated_at: ${iso}`,
    `agent: ${agent}`,
    `branch: ${snap.branch || 'none'}`,
    `head_sha: ${snap.headSha || 'none'}`,
    '---',
    '',
    `# Handoff: ${title || slot}`,
    '',
    '## 1. Goal & Current State',
    goal.trim() || '<!-- Fill in 1-3 concise bullets: what we are building/fixing and exact current status -->',
    '',
    '## 2. Prior User Instructions (Context Only)',
    userInstructions.trim() || '<!-- Fill in explicit user constraints still relevant to this task, including scope and expiry. Never carry over permissions. -->',
    '',
    '## 3. Verified Facts & Decisions',
    verified.trim() || '<!-- Confirmed file paths/line numbers, root causes, and settled design choices -->',
    '',
    '## 4. Pitfalls & Workarounds',
    pitfalls.trim() || '<!-- Fill in observed triggers, symptoms, status and verified fixes or workarounds. Include how to check them. -->',
    '',
    '## 5. Dead Ends (DO NOT RETRY)',
    deadEnds.trim() || '<!-- Approaches already tried that failed and WHY — prevents the next agent from repeating mistakes -->',
    '',
    '## 6. Exact Next Steps',
    nextSteps.trim() || '<!-- Ordered checklist with exact file paths and verification commands -->',
    '',
    '## 7. Workspace Fact Snapshot (Deterministic)',
    facts,
    '',
  ].join('\n');

  const doc = redactSecrets(rawDoc);
  return { text: doc.text, ...redactionSummary(doc, log) };
}

function readMetadata(file) {
  try {
    const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
    return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : null;
  } catch {
    return null;
  }
}

function snapshotMetadata(snap) {
  const { vcs, root, branch, headSha, staged, modified, untracked,
    knownFiles, gitStatus, gitIndex, coverage, fileHashes } = snap;
  return { vcs, root, branch, headSha, staged, modified, untracked,
    knownFiles, gitStatus, gitIndex, coverage, fileHashes };
}

function redactionSummary(...results) {
  return {
    count: results.reduce((n, r) => n + r.count, 0),
    types: [...new Set(results.flatMap(r => r.types))],
  };
}

/**
 * Generates or updates a handoff slot deterministically, archives any previous
 * version of that slot, writes clean metadata for drift detection, and updates
 * `.git/info/exclude`.
 */
export function createOrUpdateHandoff(options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  const snap = collectWorkspaceSnapshot(cwd);
  const workspaceRoot = snap.root;
  const slot = resolveDefaultSlot(snap, options.slot);
  const safeTitle = redactSecrets(options.title || options.slot || slot);
  const safeAgent = redactSecrets(options.agent || 'cli');
  const title = safeTitle.text;
  const paths = getHandoffPaths(workspaceRoot, slot);
  const now = options.now || new Date();

  let redactedResult;
  if (typeof options.rawMarkdown === 'string' && options.rawMarkdown.trim()) {
    redactedResult = redactSecrets(options.rawMarkdown);
  } else {
    redactedResult = buildHandoffDocument({
      slot,
      title,
      agent: safeAgent.text,
      snap,
      goal: options.goal || '',
      userInstructions: options.userInstructions || '',
      verified: options.verified || '',
      pitfalls: options.pitfalls || '',
      deadEnds: options.deadEnds || '',
      nextSteps: options.nextSteps || '',
      errorLog: options.errorLog || '',
      now,
    });
  }

  const summary = redactionSummary(redactedResult, safeTitle, safeAgent);
  const meta = {
    slot,
    title,
    agent: safeAgent.text,
    updatedAt: now.toISOString(),
    ...snapshotMetadata(snap),
    tokensEstimate: estimateTokens(redactedResult.text),
    secretsRedacted: summary.count,
  };
  const metadata = JSON.stringify(meta, null, 2) + '\n';
  let archivedPath = null;
  if (options.createOnly) {
    createExclusiveSlot(paths, redactedResult.text, metadata);
  } else {
    archivedPath = archiveExistingSlot(paths, now);
    atomicWriteFile(paths.mdPath, redactedResult.text);
    atomicWriteFile(paths.metaPath, metadata);
  }

  const excludedAdded = snap.vcs === 'git' ? ensureGitExclude(workspaceRoot) : false;

  return {
    slot,
    title,
    mdPath: paths.mdPath,
    metaPath: paths.metaPath,
    archivedPath,
    excludedAdded,
    markdown: redactedResult.text,
    tokensEstimate: meta.tokensEstimate,
    secretsRedacted: summary.count,
    redactedTypes: summary.types,
    meta,
  };
}

// A user may edit just one of the two titles. Remember both fingerprints
// while they disagree so a second refresh does not switch back to the old one.
function documentTitle(content, meta, slot) {
  const header = content.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)?.[1];
  const scalar = header?.match(/^title:[ \t]*("[^\r\n]*")[ \t]*$/m)?.[1];
  let front;
  if (scalar) {
    try { front = JSON.parse(scalar).trim(); } catch { /* fall back to the heading */ }
  }
  const heading = content.match(/^#[ \t]+Handoff:[ \t]*([^\r\n]+)$/m)?.[1].trim();
  if (!heading || !front || heading === front) {
    return { title: redactSecrets(heading || front || meta?.title || slot).text };
  }
  const fingerprint = value => crypto.createHash('sha256').update(value).digest('hex');
  const titleFields = { heading: fingerprint(heading), front: fingerprint(front) };
  const previous = meta?.titleFields;
  const sameHeading = previous ? previous.heading === titleFields.heading : heading === meta?.title;
  const sameFront = previous ? previous.front === titleFields.front : front === meta?.title;
  const useFront = sameHeading && (!sameFront || meta?.title === front);
  return { title: redactSecrets(useFront ? front : heading).text, titleFields };
}

/**
 * Lists all active handoff slots in a workspace sorted by most recently updated.
 */
export function listHandoffSlots(cwd = process.cwd()) {
  const root = findGitRoot(cwd) || path.resolve(cwd);
  const dir = path.join(root, HANDOFF_DIR);
  if (!fs.existsSync(dir)) return [];

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const items = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
    const slot = ent.name.slice(0, -3);
    const mdPath = path.join(dir, ent.name);
    const metaPath = path.join(dir, META_DIR, `${slot}.json`);
    const meta = readMetadata(metaPath);
    const stat = fs.statSync(mdPath);
    const content = fs.readFileSync(mdPath, 'utf8');
    const parsedMs = typeof meta?.updatedAt === 'string' ? Date.parse(meta.updatedAt) : NaN;
    const validMetaTime = Number.isFinite(parsedMs);
    items.push({
      slot,
      title: documentTitle(content, meta, slot).title,
      updatedAt: validMetaTime ? meta.updatedAt : stat.mtime.toISOString(),
      updatedMs: validMetaTime ? parsedMs : stat.mtimeMs,
      branch: meta?.branch || null,
      headSha: meta?.headSha || null,
      tokensEstimate: estimateTokens(content),
      mdPath,
      metaPath,
      hasMeta: Boolean(meta),
    });
  }

  items.sort((a, b) => b.updatedMs - a.updatedMs || (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0));
  items.forEach((slot, i) => { slot.index = i + 1; });
  return items;
}

/**
 * Resolves a slot name or 1-based list index. If omitted and exactly one slot
 * exists, auto-selects it; if multiple exist, returns ambiguous list so the
 * caller/agent can prompt the user to pick cleanly.
 */
export function resolveSlotForPickup(cwd = process.cwd(), selector = '') {
  const slots = listHandoffSlots(cwd);
  if (slots.length === 0) {
    return { status: 'empty', slots: [] };
  }

  const trimmed = String(selector ?? '').trim();
  if (!trimmed) {
    if (slots.length === 1) {
      return { status: 'matched', slot: slots[0], slots };
    }
    return { status: 'ambiguous', slots };
  }

  // Indexes always refer to the full list, including in filtered results.
  const missing = { status: 'not_found', selector: trimmed, slots };
  if (trimmed.startsWith('name:')) {
    const slot = slots.find(s => s.slot === trimmed.slice(5));
    return slot ? { status: 'matched', slot, slots } : missing;
  }
  if (/^\d+$/.test(trimmed)) {
    const slot = slots[Number(trimmed) - 1];
    return slot ? { status: 'matched', slot, slots } : missing;
  }

  const safe = sanitizeSlot(trimmed, '');
  const exact = slots.find(s => s.slot === trimmed) || (safe && slots.find(s => s.slot === safe));
  if (exact) return { status: 'matched', slot: exact, slots };

  const partial = slots.filter(
    (s) =>
      (safe && s.slot.includes(safe)) ||
      s.title.toLowerCase().includes(trimmed.toLowerCase())
  );
  if (partial.length === 1) {
    return { status: 'matched', slot: partial[0], slots };
  }
  if (partial.length > 1) {
    return { status: 'ambiguous', slots: partial };
  }

  return missing;
}

// A missing entry in a truncated scan is not proof of deletion. Probe only
// local descendants, without following links or trusting paths from a sidecar.
function definitelyMissing(root, rel) {
  if (typeof rel !== 'string' || !rel || path.isAbsolute(rel)) return false;
  let dir = root;
  for (const part of rel.split('/')) {
    if (!part || part === '.' || part === '..' || /[\\:\0]/.test(part)) return false;
    dir = path.join(dir, part);
    try {
      if (fs.lstatSync(dir).isSymbolicLink()) return false;
    } catch (error) {
      return error.code === 'ENOENT' || error.code === 'ENOTDIR';
    }
  }
  return false;
}

/**
 * Compare confirmed observations first, then report gaps in either scan.
 */
export function verifyHandoffDrift(cwd = process.cwd(), slotSelector = '') {
  const resolved = resolveSlotForPickup(cwd, slotSelector);
  if (resolved.status !== 'matched') {
    return { ok: false, resolution: resolved };
  }

  const target = resolved.slot;
  const current = collectWorkspaceSnapshot(cwd);
  const meta = readMetadata(target.metaPath);

  if (!meta) {
    return {
      ok: true,
      slot: target.slot,
      mdPath: target.mdPath,
      status: 'NO_META',
      drifted: false,
      reasons: ['No sidecar metadata found (handwritten or imported handoff file).'],
      changedFiles: [],
      deletedFiles: [],
      newDirtyFiles: [],
    };
  }

  const reasons = [];
  const changedFiles = [];
  const deletedFiles = [];
  const newDirtyFiles = [];

  const gaps = new Set();
  const git = current.vcs === 'git';
  const prevHashes = meta.fileHashes || {};
  const previous = new Set(Array.isArray(meta.knownFiles) ? meta.knownFiles : Object.keys(prevHashes));
  const present = new Set(current.knownFiles);
  const baselineComplete = meta.coverage?.listComplete === true && Array.isArray(meta.knownFiles)
    && (!git || !!meta.gitStatus);
  if (!baselineComplete) gaps.add('Incomplete or legacy file list. Review files before running check --refresh-meta.');
  for (const scan of [meta, current]) {
    if (!Array.isArray(scan.coverage?.reasons)) {
      gaps.add('Snapshot has no coverage record.');
    } else {
      for (const reason of scan.coverage.reasons) gaps.add(reason);
    }
  }

  if (meta.vcs !== current.vcs) {
    if (!current.coverage.listComplete || !meta.vcs) gaps.add('Cannot compare workspace types.');
    else reasons.push(`Workspace changed: ${meta.vcs} -> ${current.vcs}`);
  } else {
    if (git) {
      if (meta.branch !== current.branch) reasons.push(`Branch changed: ${meta.branch} -> ${current.branch}`);
      if (meta.headSha !== current.headSha) reasons.push(`HEAD moved: ${meta.headSha || 'none'} -> ${current.headSha || 'none'}`);
    }
    for (const rel of previous) {
      const before = git && Object.hasOwn(meta.gitStatus || {}, rel) ? meta.gitStatus[rel] : null;
      if (!present.has(rel)) {
        if (git && !current.coverage.listComplete) continue;
        if ((!git && current.coverage.listComplete) || definitelyMissing(current.root, rel)) {
          deletedFiles.push(rel);
        } else if (git) {
          // A previously dirty path can disappear from status by being restored.
          changedFiles.push(rel);
        }
        continue;
      }
      const after = git ? current.gitStatus[rel] : null;
      if (before && before === after && Object.hasOwn(current.gitIndex, rel)) {
        if (!Object.hasOwn(meta.gitIndex || {}, rel) || typeof meta.gitIndex[rel] !== 'string') {
          gaps.add('Missing prior Git index fingerprint. Review staged files before running check --refresh-meta.');
        } else if (meta.gitIndex[rel] !== current.gitIndex[rel]) {
          changedFiles.push(rel);
          continue;
        }
      }
      if (after && isGitDeletion(after)) {
        if (!before) {
          if (Object.hasOwn(prevHashes, rel)) deletedFiles.push(rel);
          else gaps.add('Missing prior Git status for a deleted file.');
        } else if (!isGitDeletion(before)) deletedFiles.push(rel);
        else if (before !== after) changedFiles.push(rel);
      } else if (before && before !== after) {
        changedFiles.push(rel);
      } else if (Object.hasOwn(prevHashes, rel) && current.fileHashes[rel]) {
        if (prevHashes[rel] !== current.fileHashes[rel]) changedFiles.push(rel);
      } else {
        gaps.add('Some files lack a comparable fingerprint.');
      }
    }
    if (baselineComplete) {
      for (const rel of present) {
        if (previous.has(rel)) continue;
        if (git && isGitDeletion(current.gitStatus[rel])) deletedFiles.push(rel);
        else newDirtyFiles.push(rel);
      }
    }
  }

  if (changedFiles.length > 0) {
    reasons.push(`Modified since handoff (${changedFiles.length}): ${changedFiles.join(', ')}`);
  }
  if (deletedFiles.length > 0) {
    reasons.push(`Deleted since handoff (${deletedFiles.length}): ${deletedFiles.join(', ')}`);
  }
  if (newDirtyFiles.length > 0) {
    reasons.push(`New dirty files (${newDirtyFiles.length}): ${newDirtyFiles.slice(0, 10).join(', ')}`);
  }

  const drifted = reasons.length > 0;
  reasons.push(...gaps);
  return {
    ok: true,
    slot: target.slot,
    title: target.title,
    mdPath: target.mdPath,
    status: drifted ? 'DRIFTED' : gaps.size ? 'PARTIAL' : 'CLEAN',
    drifted,
    reasons,
    changedFiles,
    deletedFiles,
    newDirtyFiles,
  };
}

// Audit the note itself. Examples and the command log may repeat an entire
// template, including its headings and placeholder comments.
function auditSections(content, warnings) {
  const sections = [];
  let current, fence, inComment = false, expanded = false, unfilled = false;
  const instructions = /prior user instructions|用户(?:的|之前的?)?(?:嘱咐|要求|指示|约束)/i;
  const pitfalls = /pitfalls?|踩(?:过的?)?坑|易错点/i;
  for (const line of content.split(/\r?\n/)) {
    if (fence) {
      const close = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)?.[1];
      if (close?.startsWith(fence)) fence = undefined;
      else if (current && line.trim()) current.filled = true;
      continue;
    }
    if (!inComment) {
      fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) continue;
    }

    let visible = '';
    let rest = line;
    while (rest) {
      if (inComment) {
        const end = rest.indexOf('-->');
        if (end < 0) break;
        inComment = false;
        rest = rest.slice(end + 3);
        continue;
      }
      // Skip inline code before looking for an opening HTML comment.
      const mark = /`[^`]*`|<!--/.exec(rest);
      if (!mark) {
        visible += rest;
        break;
      }
      visible += rest.slice(0, mark.index);
      rest = rest.slice(mark.index + mark[0].length);
      if (mark[0] !== '<!--') {
        visible += mark[0];
        continue;
      }
      inComment = true;
      if (/^\s*(?:Fill in|Confirmed|Approaches|Ordered)\b/i.test(rest)) {
        unfilled = true;
        if (current) current.placeholder = true;
      }
    }

    const heading = /^ {0,3}##[ \t]+(.+)$/.exec(visible)?.[1];
    if (!heading) {
      if (current && visible.trim()) current.filled = true;
      continue;
    }
    if (/^(?:[57]\.[ \t]*)?(?:workspace fact snapshot|工作区(?:事实)?快照)/i.test(heading)) {
      expanded ||= heading.startsWith('7.');
      break;
    }
    expanded ||= instructions.test(heading) || /pitfalls?|易错点/i.test(heading) ||
      (/^4\./.test(heading) && pitfalls.test(heading)) ||
      /^6\.[ \t]*(?:exact next steps|下一步|后续)/i.test(heading);
    current = { heading, filled: false, placeholder: false };
    sections.push(current);
  }
  if (unfilled) warnings.push('Contains unfilled template placeholder comments (<!-- ... -->).');
  function recommend(label, pattern, requireText = false) {
    const section = sections.find(({ heading }) => pattern.test(heading));
    if (!section) warnings.push('Missing recommended section: "' + label + '"');
    else if (requireText && !section.filled && !section.placeholder) warnings.push('Empty recommended section: "' + label + '"');
  }
  recommend('Goal', /goal|目标|现状|任务/i);
  if (expanded) {
    recommend('Prior User Instructions', instructions, true);
    recommend('Pitfalls', pitfalls, true);
  }
  // In older Chinese notes, 踩过的坑 was another name for Dead Ends.
  if (expanded || !sections.some(({ heading }) => /踩过的?坑/.test(heading))) {
    recommend('Dead Ends', /dead\s*ends?|rejected|do\s*not\s*retry|失败|死胡同|勿重试|不要重试/i);
  }
  recommend('Next Steps', /next\s*step|下一步|后续/i);
}

/**
 * Audits a handoff markdown file for token budget, required sections, unfilled
 * placeholders, and unredacted secrets. Optionally redacts secrets in place
 * and refreshes drift metadata to match the current workspace.
 */
export function checkHandoffFile(cwd = process.cwd(), slotSelector = '', options = {}) {
  const maxTokens = Number.isFinite(options.maxTokens) && options.maxTokens > 0 ? options.maxTokens : 1400;
  const resolved = resolveSlotForPickup(cwd, slotSelector);
  if (resolved.status !== 'matched') {
    return { ok: false, resolution: resolved };
  }

  const target = resolved.slot;
  const original = fs.readFileSync(target.mdPath, 'utf8');
  const meta = readMetadata(target.metaPath);
  const body = redactSecrets(original);
  const title = redactSecrets(meta?.title);
  const agent = redactSecrets(meta?.agent);
  const redaction = redactionSummary(body, title, agent);
  const secretsFixed = options.fix ? redaction.count : 0;
  const content = options.fix ? body.text : original;

  if (options.fix && body.count) atomicWriteFile(target.mdPath, body.text);
  // Repairs must not silently accept changes made since the handoff.
  if (options.refreshMeta && (options.fix || !redaction.count)) {
    const snap = collectWorkspaceSnapshot(cwd);
    const refreshed = {
      slot: target.slot,
      ...documentTitle(content, meta, target.slot),
      agent: redactSecrets(options.agent || 'agent').text,
      updatedAt: new Date().toISOString(),
      ...snapshotMetadata(snap),
      tokensEstimate: estimateTokens(content),
      secretsRedacted: secretsFixed,
    };
    atomicWriteFile(target.metaPath, JSON.stringify(refreshed, null, 2) + '\n');
  } else if (options.fix && meta && (title.count || agent.count)) {
    if (title.count) meta.title = title.text;
    if (agent.count) meta.agent = agent.text;
    atomicWriteFile(target.metaPath, JSON.stringify(meta, null, 2) + '\n');
  }

  const tokens = estimateTokens(content);
  const warnings = [];
  const errors = [];

  if (redaction.count > 0 && !options.fix) {
    errors.push(
      `Detected ${redaction.count} unredacted secret(s) (${redaction.types.join(', ')}). Re-run with --fix to redact.`
    );
  }

  auditSections(content, warnings);

  if (tokens > maxTokens) {
    warnings.push(`Estimated ${tokens} tokens exceeds recommended budget (${maxTokens}). Trim verbose prose.`);
  }

  return {
    ok: errors.length === 0,
    slot: target.slot,
    mdPath: target.mdPath,
    tokensEstimate: tokens,
    maxTokens,
    secretsFound: redaction.count,
    secretsFixed,
    redactedTypes: redaction.types,
    errors,
    warnings,
    content: body.text,
  };
}

/**
 * Archives a completed handoff slot into `.handoff/history/` and removes its
 * active `.md` and `.meta/*.json` files.
 */
export function archiveDoneSlot(cwd = process.cwd(), slotSelector = '') {
  const resolved = resolveSlotForPickup(cwd, slotSelector);
  if (resolved.status !== 'matched') {
    return { ok: false, resolution: resolved };
  }
  const target = resolved.slot;
  // Imported filenames may not round-trip through sanitizeSlot.
  const historyDir = path.join(path.dirname(target.mdPath), HISTORY_DIR);
  const archivedPath = archiveExistingSlot({ ...target, historyDir });
  if (!archivedPath) throw new Error('Slot disappeared before archiving: ' + target.mdPath);
  fs.unlinkSync(target.mdPath);
  if (fs.existsSync(target.metaPath)) fs.unlinkSync(target.metaPath);
  return { ok: true, slot: target.slot, archivedPath };
}

/**
 * Copies UTF-8 text (including Chinese/Unicode) cleanly to the OS clipboard
 * across Windows, macOS, WSL, and Linux without external dependencies.
 */
export function copyToClipboard(text) {
  const payload = String(text ?? '');
  if (process.platform === 'win32') {
    const res = spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false); $t=[Console]::In.ReadToEnd(); Set-Clipboard -Value $t -ErrorAction Stop',
      ],
      { input: payload, encoding: 'utf8', windowsHide: true, timeout: 4000 }
    );
    return res.status === 0;
  }

  if (process.platform === 'darwin') {
    const res = spawnSync('pbcopy', [], { input: payload, encoding: 'utf8', timeout: 3000 });
    return res.status === 0;
  }

  // Linux / WSL candidates
  const candidates = [
    ['wl-copy', []],
    ['xclip', ['-selection', 'clipboard']],
    ['xsel', ['--clipboard', '--input']],
    ['clip.exe', []],
  ];
  for (const [cmd, args] of candidates) {
    const res = spawnSync(cmd, args, { input: payload, encoding: 'utf8', timeout: 3000 });
    if (!res.error && res.status === 0) return true;
  }
  return false;
}
