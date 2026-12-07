// Test preload: the check process (scripts/ledger-integrity.ts) dies by SIGKILL before it prints anything.
if ((process.argv[1] ?? '').endsWith('ledger-integrity.ts')) process.kill(process.pid, 'SIGKILL');
