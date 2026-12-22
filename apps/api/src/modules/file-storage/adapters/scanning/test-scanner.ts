import { ScanFailure, type VirusScanner } from "../../application/index.ts";

/**
 * The checkers that run without clamd. `testVirusScanner` is for tests and for a local run with synthetic files that
 * asks for it by name (`WS_FILE_SCANNER=test`): it finds the EICAR test string and nothing else. `missingVirusScanner`
 * is what a process without a checker gets: every check fails, so no file is stored (closed by default).
 */
export function eicarTestString(): string {
  // Put together at run time: the whole string in a file would set off the checker of a developer's machine.
  return ["X5O!P%@AP[4\\PZX54(P^)7CC)7}$", "EICAR", "-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"].join("");
}

export function testVirusScanner(): VirusScanner {
  const signature = Buffer.from(eicarTestString(), "latin1");
  return {
    scan: async (bytes) =>
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).includes(signature) ? "infected" : "clean",
  };
}

export function missingVirusScanner(): VirusScanner {
  return { scan: () => Promise.reject(new ScanFailure("NoChecker", "no virus checker is configured")) };
}
