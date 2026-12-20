# Logs of the server (release cloud C8a; CICD-07@cloud FR 7, FR 8; ARC-09@cloud FR 4)

## Rotation (FR 8)

Both compose projects (`compose.yaml` proxy, `compose.app.yaml` application) use the Docker `journald` log driver with a
tag (`willowsum-proxy`, `willowsum-app`). `journald-willowsum.conf` is installed by `setup.sh` into
`/etc/systemd/journald.conf.d/willowsum.conf`: `Storage=persistent`, `MaxRetentionSec=30day`, `SystemMaxUse=1G`,
`SystemMaxFileSize=128M`, `MaxFileSec=1day` (retention deletes whole journal files; with the default of one month
per file the 30 days would not hold: the lines of a whole month would go at once, before the weekly scan reads them). `setup.sh` restarts journald only when the file changed and then reads the effective setting back
(`systemd-analyze cat-config systemd/journald.conf`): a drop-in that does not apply fails the run (the check «під час
розгортання» of the requirement). The `json-file` driver cannot keep logs by age, only by size, so it is not used.
The cap wins when both apply: a very noisy week can leave less than 30 days (author's choice, see the decision log).
The journal is readable by root and the groups `adm` and `systemd-journal`; the server has the product owner as its only person.

## Weekly scan (FR 7, ARC-09 FR 4)

`willowsum-log-scan.timer` (Mondays 05:00 UTC, `Persistent=true`) runs `/opt/willowsum/log-scan`. It reads the lines of
`SYSLOG_IDENTIFIER=willowsum-app` since the end of the last scan (7 days the first time, at most 30), pipes them to the
one-off `logscan` service of the app's compose project (`scripts/log-scan.ts` in the live image), which runs the detectors
of the exporter filter (`apps/api/src/platform/telemetry/redaction.ts`, the same list) over every field of every JSON line
and prints `<field>:<detector>`, at most 20, never a value. A key that is not a plain name is printed as `_key_`. Lines that
are not JSON objects (stack traces of a crash, the container's own messages) are skipped. The exporter's own `time`,
`trace_id` and `span_id` are not judged when they have their known shape.

A finding goes to `/opt/willowsum/alert-send` as `logpii=<field>:<detector>` arguments: one letter to `WS_ALERT_EMAIL`
through the app's mail adapter (the same path as the backup alarm; the host holds no mail key). The window moves on only
after a clean scan or a sent letter; a failure fails `willowsum-log-scan.service` and the next run reads the same window.
The stream ends with a `#end` line (awk); the scanner prints `#complete skipped=<n>` only when it read up to it, so a stdin
that never reached the container fails the run instead of reading as a clean week, and the number of lines that were not
JSON objects is written to the journal of the run. A scanner line that is not `<field>:<detector>` is counted, never
printed, and fails the run after the letter; a field path longer than 128 characters is cut and ends in `._long_`.
Before the first release there is nothing to scan: the run ends well. Journal of runs: `journalctl -u willowsum-log-scan`.

**Перевірити на першому запуску:** that `docker compose run -T` passes stdin into the one-off container; that the app writes
its JSON lines to stdout so that journald holds them as plain `MESSAGE`; that no number field of a normal line (counts of
6 digits or more) trips `digit-run`.
