/** What a file of a batch confirmed of one account format; fields by name only. */
export interface FormatUse {
  readonly batchId: string;
  readonly fileId: string;
  readonly accountId: string;
  readonly formatId: string;
  readonly formatVersion: number;
  readonly fields: readonly string[];
  readonly corrected: readonly string[];
}
