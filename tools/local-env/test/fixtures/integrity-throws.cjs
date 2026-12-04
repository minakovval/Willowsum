// Test preload: in local-env itself, starting the check process throws (an unexpected error of the command).
if ((process.argv[1] ?? '').endsWith('local-env/index.mjs')) {
  const cp = require('node:child_process');
  cp.spawnSync = () => {
    throw new Error('synthetic failure');
  };
  require('node:module').syncBuiltinESMExports();
}
