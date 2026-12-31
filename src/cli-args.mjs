const BOOLEAN_FLAGS = new Set(['plain', 'json', 'copy', 'fix', 'refresh-meta', 'global', 'dry-run', 'no-overwrite', 'no-backup']);
const BOOLEAN_VALUES = new Set(['true', 'false', '0', '1']);

export function parseArgs(argv) {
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
        const boolean = BOOLEAN_FLAGS.has(key);
        // A quoted Markdown list starts with "- " and belongs to this option.
        const negativeLimit = key === 'max-tokens' && /^-(?:\d|\.\d)/.test(next);
        // A leading numeric argument is a slot selector (read --json 1).
        const hasValue = boolean
          ? next === 'false' || next === 'true' || (positional.length > 0 && (next === '0' || next === '1'))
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
    } else {
      positional.push(tok);
    }
  }
  let error;
  if (flagNames.filter(k => k === 'dir').length > 1) error = 'Repeated option: --dir';
  else if (Object.hasOwn(flags, 'dir') && (typeof flags.dir !== 'string' || !flags.dir.trim())) {
    error = 'Missing value for --dir';
  } else if (positional.length > 1) error = 'Unexpected extra positional argument.';
  else {
    const invalid = flagNames.find(k => BOOLEAN_FLAGS.has(k) && flags[k] !== true && !BOOLEAN_VALUES.has(flags[k]));
    if (invalid) error = 'Invalid value for --' + invalid;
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
