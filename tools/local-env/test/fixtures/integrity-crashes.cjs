// Test preload: the check process crashes before its report (as a missing package does): Node exits 1.
if ((process.argv[1] ?? '').endsWith('ledger-integrity.ts')) throw new Error('synthetic load failure');
