// Preload only in test subprocesses. No system clipboard command may run.
const cp = require('node:child_process');
const original = cp.spawnSync;
cp.spawnSync = (cmd, args, opts) => {
  if (cmd === 'git') return original(cmd, args, opts);
  if (!['powershell', 'pwsh', 'pbcopy', 'wl-copy', 'xclip', 'xsel', 'clip.exe'].includes(cmd)) {
    throw Error('Unexpected subprocess ' + cmd);
  }
  if (process.env.CLIP_FAILURE === '1') return { status: 1 };
  require('node:fs').writeFileSync(process.env.CLIP_LOG, opts.input);
  return { status: 0 };
};
require('node:module').syncBuiltinESMExports();
