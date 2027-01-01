import type { FileReading } from "./ReadRows.tsx";

const UNREAD = ["unrecognised", "operation", "unplaced"];

/**
 * What keeps the step from saying that the files read by the new engine were read without a doubt; null: nothing.
 * `unread`: rows that may be operations and could not be read, less those typed by hand.
 */
export function doubtOf(
  files: readonly { readonly reading: FileReading; readonly typed: number; readonly told?: boolean }[],
) {
  const doubt = { loading: false, failed: false, mismatch: false, unverified: false, unread: 0 };
  for (const { reading, typed, told } of files) {
    if (reading === "loading") doubt.loading = true;
    else if (reading === "error") doubt.failed = true;
    else if (reading) {
      const { status, counts } = reading;
      const wrong = [status, ...status.groups].some((s) => s.status === "mismatch");
      // IMP-17@engine: missing operations are told on the file's card and put nothing in doubt.
      doubt.mismatch ||= wrong && !told;
      doubt.unverified ||= !wrong && !status.status.startsWith("verified");
      const rows = counts.skipped.reduce((n, x) => n + (UNREAD.includes(x.class) ? x.count : 0), 0);
      doubt.unread += Math.max(0, rows - typed);
    }
  }
  return Object.values(doubt).some(Boolean) ? doubt : null;
}
