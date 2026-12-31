const BOOLEAN_FLAGS = new Set(['plain', 'json', 'copy', 'no-copy', 'fix', 'refresh-meta', 'global', 'dry-run', 'no-overwrite', 'no-backup']);
const BOOLEAN_VALUES = new Set(['true', 'false', '0', '1']);

// These commands can change a note or the clipboard. Never ignore a typo
// (especially an unsupported preview flag) and proceed with the operation.
const WRITE_OPTIONS = new Map([
  ['snap', ['slot', 's', 'title', 'agent', 'goal', 'user-instructions', 'verified', 'pitfalls', 'dead-ends',
    'next', 'error-file', 'copy', 'no-copy']],
  ['check', ['fix', 'refresh-meta', 'max-tokens', 'agent', 'copy', 'no-copy']],
  ['copy', ['plain']],
  ['done', []],
  ['archive', []],
]);

function writeOptionError(allowed, positional, flagNames, flags) {
  if (positional.length && !positional[0].trim()) return 'Empty slot argument.';
  const seen = new Set();
  for (const key of flagNames) {
    if (key !== 'dir' && key !== 'json' && !allowed.includes(key)) return 'Unsupported option: --' + key;
    if (seen.has(key)) return 'Repeated option: --' + key;
    seen.add(key);
    // --max-tokens has its own numeric validation and error message.
    if (!BOOLEAN_FLAGS.has(key) && key !== 'max-tokens' && flags[key] === true) {
      return 'Missing value for --' + key;
    }
  }
  if (seen.has('copy') && seen.has('no-copy')) return 'Conflicting options: --copy and --no-copy';
}

export function parseArgs(argv, command) {
  const allowed = WRITE_OPTIONS.get(command);
  let malformed;
  const positional = [];
  const flags = Object.create(null);
  const flagNames = [];
  // A named slot can follow the switches it disambiguates. Ignore literal
  // arguments after "--", even if one looks like a slot option.
  const stop = argv.indexOf('--');
  const namedSlot = command === 'snap' && argv.slice(0, stop < 0 ? argv.length : stop)
    .some(tok => tok === '-s' || /^--(?:slot|s)(?:=|$)/.test(tok));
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
        const boolean = BOOLEAN_FLAGS.has(key);
        // A quoted Markdown list starts with "- " and belongs to this option.
        const negativeLimit = key === 'max-tokens' && /^-(?:\d|\.\d)/.test(next);
        // Keep "read --json 1" as an index and "snap --json 1" as a slot.
        // "snap --copy 0" must never opt into a clipboard write.
        // check indexes start at 1, so 0 can only disable an action.
        const disableCheck = command === 'check' && next === '0' && ['copy', 'fix', 'refresh-meta'].includes(key);
        const numericSwitch = positional.length > 0 || namedSlot || (command === 'snap' && key === 'copy') || disableCheck;
        const hasValue = boolean
          ? next === 'false' || next === 'true' || (numericSwitch && (next === '0' || next === '1'))
          : next && (negativeLimit || !/^-(?!\s)/.test(next));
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
    } else if (allowed && tok.startsWith('-')) {
      malformed = tok;
    } else {
      positional.push(tok);
    }
  }
  let error;
  const slots = flagNames.filter(k => k === 'slot' || k === 's');
  if (flagNames.filter(k => k === 'dir').length > 1) error = 'Repeated option: --dir';
  else if (Object.hasOwn(flags, 'dir') && (typeof flags.dir !== 'string' || !flags.dir.trim())) {
    error = 'Missing value for --dir';
  } else if (slots.length && command !== 'snap') {
    error = 'Only snap accepts --slot or -s. Pass the slot as a positional argument.';
  } else if (slots.length > 1) error = 'Repeated option: --slot';
  else if (slots.length && !strFlag(flags, 'slot', 's')?.trim()) error = 'Missing value for --slot';
  else if (slots.length && positional.length) {
    error = 'Specify a slot once, either by name or with --slot.';
  } else if (malformed) error = 'Unsupported option: ' + malformed;
  else if (positional.length > 1) error = 'Unexpected extra positional argument.';
  else {
    const invalid = flagNames.find(k => BOOLEAN_FLAGS.has(k) && flags[k] !== true && !BOOLEAN_VALUES.has(flags[k]));
    if (invalid) error = 'Invalid value for --' + invalid;
    else if (allowed) error = writeOptionError(allowed, positional, flagNames, flags);
  }
  if (error) {
    if (boolFlag(flags, 'json')) console.log(JSON.stringify({ ok: false, error }));
    else console.error(error);
    process.exitCode = 1;
    return null;
  }
  return { positional, flags, flagNames };
}

export function strFlag(flags, ...keys) {
  for (const k of keys) {
    if (typeof flags[k] === 'string') return flags[k];
  }
  return undefined;
}

export function boolFlag(flags, ...keys) {
  return keys.some((k) => flags[k] === true || flags[k] === 'true' || flags[k] === '1');
}
