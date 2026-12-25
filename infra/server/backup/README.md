# Database copies on the server

**Створено:** 2026-12-20 · **Оновлено:** 2026-12-22

Release cloud C6a, part 1 (CICD-07@cloud FR 2, NFR-16@cloud FR 1, FR 2, ARC-06 FR 5). Nothing here runs by itself: the
owner runs `setup-backup.sh` on the server, and only with the switch on.

| What | How | Where |
| --- | --- | --- |
| WAL | `archive_command` → pgBackRest, a segment closed at least every 5 min (`archive_timeout = 300`) | local repository, then the copy bucket |
| Full copy | `willowsum-backup-full.timer`, daily 02:15 UTC; two latest stay on the server (`repo1-retention-full=2`) | local repository, then the copy bucket |
| Upload | `willowsum-backup-upload.timer`, every 5 min, and after each full copy; `rclone` with the instance principal | `willowsum-production-backups`, Madrid (Q-065 «а») |
| Encryption | pgBackRest `aes-256-cbc` on the server, before upload; the passphrase in `/etc/pgbackrest/conf.d/willowsum-cipher.conf` (root:postgres 0640), never in the bucket | — |
| Retention | bucket: retention rule and lifecycle (`infra/start/storage.tf`), 34 days, so a copy is gone within 35 days (ARC-06 FR 5); server: two latest full copies and the WAL since the older one | — |

The bucket keeps every object for the retention period (34 days, lead's decision «а») and the server may
only add and read objects (`infra/start-owner/access.tf`), so `backup-upload` never overwrites: files that never change go to `pgbackrest/<path>`; the info files pgBackRest
rewrites go as a new snapshot to `pgbackrest-info/<UTC time>/<path>` only when they changed, after the files they name
(the info files are copied before the repository is listed, so a copy finished during an upload waits for the next
snapshot).
A full copy is sent only after its `backup.manifest` exists, and the manifest last.

## Turning it on (owner, once, after PostgreSQL 16 runs on the server)

1. Copy the whole folder `infra/server` to the server and run `sudo bash willowsum-server/backup/setup-backup.sh` (it also installs
   `../registry-login.sh`). The first run writes
   `/etc/willowsum/backup.env` with the copies off and stops.
2. In that file set `WS_BACKUP_NAMESPACE` (Object Storage namespace from the console; it stays on the server) and
   `WS_BACKUP_ENABLED=1`; run the script again. It installs pgBackRest and rclone (checked by sha256), the
   configuration, and generates the passphrase.
3. Copy the passphrase into the password manager in the same session (`sudo cat
   /etc/pgbackrest/conf.d/willowsum-cipher.conf`), never into chat or a file elsewhere. Without it no copy can be read;
   it moves into the secrets package when that exists (NFR-16 FR 4, a later part).
4. Restart PostgreSQL at a quiet moment (`systemctl restart postgresql@16-main`, `archive_mode` needs it) and run the
   script a third time: it checks that a WAL segment reaches the repository, starts both timers and takes the first
   full copy. That check (`pgbackrest check`) switches and archives the first WAL segment, which the delivery needs:
   until one segment is archived, `/opt/willowsum/deploy` refuses the release (no restore point, C5d).
5. Check: `systemctl list-timers 'willowsum-backup-*'`, `cat /var/lib/willowsum/backup/upload/last-success`.

Off again: `WS_BACKUP_ENABLED=0` and run the script; it stops the timers and changes nothing else. WAL archiving stays
on: PostgreSQL keeps pushing segments into the local repository, and nothing expires them without a full copy, so the
repository grows until the disk is full. To stop archiving too, remove
`/etc/postgresql/16/main/conf.d/willowsum-archive.conf` and restart PostgreSQL (`systemctl restart
postgresql@16-main`); a reload alone is not enough, because with `archive_mode` on and no `archive_command` PostgreSQL
keeps the segments in `pg_wal`. Doing this in the script is a follow-up.

A failed upload after the full copy (`ExecStartPost`) marks `willowsum-backup-full.service` failed even when the copy
itself succeeded. Judge the copies by `/var/lib/willowsum/backup/upload/last-success` and `pgbackrest info`, not by the
unit state (the copy-age alarm, NFR-16 FR 5, a later part, reads the same).

**Перевірити на першому запуску:** that rclone 1.76 `oracleobjectstorage` uploads with `instance_principal_auth`
under the server policy (`OBJECT_CREATE`, `OBJECT_INSPECT`, `OBJECT_READ`, no overwrite), that `--immutable` skips an
identical object without an overwrite request, and that the Ubuntu pgBackRest reads `/etc/pgbackrest/conf.d`. Also
that a failed large (multipart) upload does not retry forever and leaves no orphan parts that nothing cleans up: the
server cannot abort a multipart upload (no `OBJECT_DELETE`), so the bucket lifecycle has to remove uncommitted
multipart uploads.

## Restore (outline; the full procedure is the owner's runbook [docs/ops/restore-runbook.md](../../../docs/ops/restore-runbook.md))

1. Download `pgbackrest/` of the bucket into an empty repository folder.
2. Take the info snapshot `pgbackrest-info/<time>/` just after the target moment (for the latest state, the newest)
   and copy its files over the same paths. Choose it by the object's `timeCreated`, which the bucket sets, not by the
   name in the path, and from before a suspected compromise of the server: a compromised server can add forged
   snapshots, though it cannot change or delete existing objects.
3. Put the passphrase into `conf.d` and run `pgbackrest --stanza=willowsum restore` (with `--type=time --target=…` for
   a moment in UTC).

## Switch to another region

`WS_BACKUP_REGION` and `WS_BACKUP_BUCKET` name the bucket; only `eu-*` regions are accepted. The Frankfurt bucket and its
access rules are part 2 of C6a (infra code behind a switch that stays off); moving there is required before users
outside the family (CICD-07 FR 2, Q-065 «а»).

## Files and the secrets package (C6b; NFR-16@cloud FR 1–4)

| What | How | Where |
| --- | --- | --- |
| Document and export files | `willowsum-backup-files.timer`, every 5 min: `files-sync` copies bucket to bucket, from `spaces/` of the files bucket `WS_FILES_BUCKET` to `files/<UTC time>-<pid>/spaces/<path>` of the copy bucket: new or changed objects (`rclone lsf --format pst`) and, again, those whose last copy is 20–24 days old; a deleted file gets one last copy inside the copy bucket («Copies of files stay alive», below); never overwrites or deletes | copy bucket |
| Secrets package | `willowsum-secrets-package.timer` daily 02:45 UTC and the `.path` unit after a change of `backup.env` or the copy passphrase: `/etc/willowsum` and `/etc/pgbackrest/conf.d` as a tar, encrypted by `age` with the owner's public key in `/etc/willowsum/secrets-recipient.pub`, sent as `secrets-package/<UTC time>-<pid>.tar.age`; only when the content or the day changed | secrets bucket `WS_SECRETS_BUCKET` |

The private key is never on the server: the script refuses a recipient file that holds one. The owner makes the key on their
own computer and keeps it in the password manager and on sealed paper (OW7); the template of the recovery kit is
[docs/ops/recovery-kit.md](../../../docs/ops/recovery-kit.md). Without `secrets-recipient.pub` only the secrets timers wait
(setup says so); the rest runs.

### Copies of files stay alive

The copy bucket removes a copy 34 days after it was sent, so `files-sync` sends an unchanged file again while it exists:
when its last copy is 20 to 24 days old (the day by a hash of the path, so that not everything goes on one day). Failed
sends for up to 10 days leave every file with a copy. A run sends every new or changed file and at most 500 resends, or a 96th
of all files if more (oldest first), so the queue of resends cannot fall behind. The time of a send is written to
`upload/files-sent.list` only after it succeeded; a line without it (the older format) counts as no copy.
`files-last-success` is written only when every existing file has a copy younger than 27 days, so the `files` letter also
means «a file may soon be left without a copy» (a week ahead).

**Deleted files.** A deleted file is not listed, so it is never sent again from the files bucket. The run that first misses
it makes one last copy, inside the copy bucket from its newest copy there (queued in `upload/files-gone.list`), so the
document stays restorable for about 34 days after the deletion and is then gone (ARC-06 FR 5: 35 days). The usual worst
case is about 36 days: up to an hour before the last copy, 34 days, up to a day for OCI rounding the time up to the next
UTC day, up to a day for the daily lifecycle run. The last copy is made
only while the last listing that held the file (`upload/files-last-listing`) is at most an hour old. Without it the file
keeps only the copies it already had, 10 to 34 days: after a stop of the runs or a lost state; when the files bucket lists
empty (never read as «everything was deleted», so the last file of the bucket gets none unless another appears within the
hour); when the copying fails for an hour (the run fails, no success stamp) or more files were deleted than the cap lets
through in an hour. Last copies come after the sends and have the same cap per run.

**Space (Always Free).** Each existing file has 1.4–1.7 copies in the bucket on average and 2 at most (the older one lives
on for 10–14 days after the resend): with the original, about 2.6 GB of Object Storage per GB of documents, plus the files
bucket's old versions, the database copies and the last copies of deleted files (34 days; if 5 % of the documents are
deleted in a month, about 0.05 GB more per GB). Check the free Object Storage limit and the usage in the console; the
budget alarm (1 EUR) is the backstop.

**Перевірити на першому запуску:** that a bucket-to-bucket copy gives the new object its own creation time, so the
34 days count from the resend and not from the source object.

### Restore of files

`files-restore <keys file> [--before YYYYMMDDTHHMMSSZ]` (installed in `/opt/willowsum`, run by root) copies back into the
files bucket only the keys in the file (those the restored database references) that are missing there. Several folders
hold the same key; it takes the newest by the folder's time, or with `--before` the newest sent up to it, else the first
after it. It never restores a whole folder, so a deleted or erased document that the database does not name does not come
back. The steps, the stop condition and the window for a moment in the past are in the runbook, «Повернути файли». The
folder names are set by the server: after a suspected compromise check the copies' `timeCreated` in the console.

## Age of the copies and the alarm (C6c; NFR-16@cloud FR 5, CICD-07@cloud FR 2, FR 6)

`willowsum-backup-health.timer` runs `/opt/willowsum/backup-health` every 10 minutes (installed with the other timers
behind the same switch). Four ages, each stale past its limit or when it cannot be read:

| Kind | Age of | Limit |
| --- | --- | --- |
| `wal` | the last WAL segment PostgreSQL archived (`pg_stat_archiver`); the check first writes one tiny WAL record, so `archive_timeout` closes a segment on an idle database too | 15 min |
| `upload` | the last successful send to the copy bucket (`upload/last-success`): the newest WAL off the machine | 15 min |
| `files` | the last run of `files-sync` after which every existing file had a copy younger than 27 days (`upload/files-last-success`) | 15 min |
| `base` | the last pgBackRest base backup (daily 02:15 UTC) | 26 h (author's choice: the daily copy plus a day's slack for a late run) |

A stale copy sends one letter to the owner through the app's mail adapter: `/opt/willowsum/alert-send` runs the one-off
`alert` service of the app's compose project in the live image with `api.env`
(`apps/api/scripts/backup-alert.ts`: `WS_MAIL_API_KEY`, `WS_MAIL_FROM`, `WS_ALERT_EMAIL`, Resend). The host holds no mail
key of its own. The text holds only the kinds of copies and minutes, never a sum, an account name or personal data, and the
script accepts nothing but `kind=minutes` arguments. One letter per set of stale kinds, again every 24 hours while it
lasts (author's choice); a run that could not send fails `willowsum-backup-health.service` and tries again in 10 minutes.
The check keeps its own lock and last letter in `/var/lib/willowsum-backup-health` (root only, `StateDirectory=`), never
in the `upload` folder, which postgres owns and so could plant a link there for this root unit to write through.
Before the first delivery there is no live image, so there is no letter either: the failure is in the journal
(`journalctl -u willowsum-backup-health`), as is every run's line with the four ages.

**Перевірити на першому запуску:** that `pg_logical_emit_message` runs under the `postgres` role with `wal_level = replica`
and makes `archive_timeout` close a segment on an idle database; that the root service can start `docker compose run`
(the `alert` service reads `api.env` as root); that the 26-hour limit does not fire in the first day before the first
full copy ends (the first run of the setup takes it).

The optional alert hook of the deliveries (`/opt/willowsum/app/alert`, called by `deploy` and `watch` as
`timeout -k 5 30 alert "<one line>"`) is `infra/server/alert-hook` since C8b (CICD-09@cloud FR 1): it receives free text (release tag,
counters) and sends none of it. `deploy` and `watch` name the event in `WS_ALERT_KIND` and the tag in `WS_ALERT_TAG`; the hook
passes `event=<kind> tag=<tag>` to `alert-send`, which runs `apps/api/scripts/ops-alert.ts` in the image, and the text is
fixed in `apps/api/scripts/lib/ops-alert.ts` (CICD-07 FR 6). `setup.sh` installs it over an older hook of the owner.


## Weekly restore drill (C7a, parts 1 and 2; CICD-07@cloud FR 3, NFR-16@cloud FR 6, FR 8)

`/opt/willowsum/restore-drill` (installed by `setup-backup.sh`, which also lets the Run Command user run it with no
arguments) restores the latest copy into a throwaway environment **on this same server**: there is no staging (Q-068 «а»),
the environment counts as production (same cloud, region, encrypted disks, no access for a person or an outside system).

1. A folder `drill-*` left by an earlier run is destroyed; if it was older than 6 hours the owner gets the letter through
   `alert-send` with the kind `drill=<minutes>`. This is the only place the age is checked: **the alarm for an environment
   older than 6 hours comes when the next drill run finds the leftover** (up to a week later; a run killed or rebooted leaves
   the decrypted copy until then). Between the weekly runs `backup-health` (every 10 minutes, once `WS_DRILL_IMAGE` is set) looks at the same folders and sends
   the letter `drill=<minutes>` of the oldest one when it is older than 6 hours, at most once in 24 hours; it only looks, the next drill destroys it. A leftover that cannot be destroyed
   sends the letter first, then fails the run with `step=leftover destroyed=no`; no new drill starts next to it.
2. `pgbackrest/` and the newest `pgbackrest-info/` snapshot (by the time the bucket set) are downloaded with the server's
   instance principal (read only; the script has no write call), the copy passphrase is copied into the throwaway folder.
3. The image, when the server does not hold it, is pulled by digest («Drill image», below). One container of the image `WS_DRILL_IMAGE` (pinned by digest: PostgreSQL 16 and pgBackRest) runs with `--network none`,
   no capabilities, a read-only root and the folder as its only volume: so «outbound network only to the copy bucket and KMS»
   holds because the container has none and the download is done by the host. It restores the latest state, writes the
   three configuration files the copy does not hold (on Ubuntu they are in `/etc/postgresql`; socket only, local `postgres`
   only, the recovery parameters of the primary from the copy's control file), starts
   PostgreSQL on a socket, waits for the end of the replay, fails if it stopped before the newest WAL segment of the copy (one is missing or damaged), and checks `ledger`: no posting without its entry, no entry without postings, and the balance cache of
   every cached account equals the sums of its postings (a per-currency sum of the journal is zero by construction).
4. The restored `entries`, `postings` and `accounts` counts must not be below the live counts up to the restored moment
   (the journal is append-only; the live query is `start transaction read only; select …; commit`, so a write is refused by the server).
5. **RPO** = drill start minus the restored moment; **RTO** = drill start to the end of the checks. The last line
   (`== restore drill: <UTC time> result=ok|failed step=… rpo_seconds=… rto_seconds=… entries=… postings=… accounts=…`) is in the
   Run Command output and in `/var/lib/willowsum-restore-drill/last-result`. Numbers only, no names or amounts.
6. The container and the folder are destroyed on every exit, a failure included; one that cannot be destroyed fails the run.

The drill reads no application secret and never writes to the live database or the buckets.

### Who starts it, who reads (part 2)

- **The server reads** the copies and the passphrase (instance principal of the server, the policy `server` in `infra/start-owner`
  adds and reads, never deletes; the passphrase is the local `willowsum-cipher.conf`). Owner decision 2026-12-20 «Читає сам сервер».
- **The workflow only starts it:** `.github/workflows/restore-drill.yml` (Sunday 03:30 UTC and by hand, **off** until the repository
  variable `OCI_DRILL_ENABLED` is `true`) takes a short-lived session in the environment `restore-drill` and creates one Run Command,
  `sudo -n /opt/willowsum/restore-drill`. The policy of that session (`oci_identity_policy.drill`, off until `drill_group` is set)
  names the Run Command permissions for the one server and no object, key or secret. Steps for the owner: `docs/ops/browser-tasks/15-oci-restore-drill.md`.
  Limit: a Run Command policy cannot name the command text; what may run is the sudoers rule of `ocarun` (this script, and the delivery script with checked arguments).
- **Letters** (`alert-send`, kind `drill`, closed vocabulary of `apps/api/scripts/lib/drill-alert.ts`): `drill=<minutes>` an environment older than 6 hours was found;
  `drillfail=<step>` the run failed (`leftover`, `image`, `download`, `restore`, `verify`); `nodrill=<hours|?>` no successful drill for more than 8 days
  (`backup-health`, every 10 minutes, once `WS_DRILL_IMAGE` is set; the age counts from `/var/lib/willowsum-restore-drill/last-success`, or from the first
  time the check saw the drill switched on; one letter per 24 hours while it lasts). A drill that never starts (workflow off, OIDC failure) is caught by the last one.

### Drill image

`drill-image/Dockerfile` builds PostgreSQL 16 + pgBackRest from a base image pinned by digest (`--build-arg PG_IMAGE=…`; no default); the build fails
unless the base is PostgreSQL 16 and `pgbackrest version` answers, and the container checks both again before any restore.

**Build and publication by the pipeline (off by default):** `.github/workflows/drill-image.yml`, a manual run on `main` (owner decision 2026-12-21,
[log](../../../docs/decisions/log/2026-12-21-drill-image-publish.md)). The job `build` has no cloud trust, secret or environment: it builds the arm64 image, keeps it as the
artifact `drill-image` (7 days) and prints its digest. The job `drill-push` (environment `registry`, the same token exchange as the application image, no new secret) pushes it by
digest to the API repository `<registry>/<path>/api` under the tag `drill-<run id>-<run attempt>`, which is never a release tag; the run summary shows the line
`WS_DRILL_IMAGE=…@sha256:…`. What the owner does, once, before the first drill:

1. Repository variables: `WS_DRILL_BASE_IMAGE` = the PostgreSQL 16 image pinned by digest (`postgres:16@sha256:…`, an index digest that has arm64), `DRILL_IMAGE_BUILD_ENABLED` = `true`. The push also needs what the application image push uses: the repository variables `OCI_REGISTRY_HOST` and `OCI_REGISTRY_PATH` and the environment `registry`; without `OCI_REGISTRY_HOST` the job is skipped and the image is only built.
2. Actions → drill-image → Run workflow, branch `main` (a run dispatched on another branch uses that branch's copy of the workflow; the environment `registry` admits `main` only). If only the job `drill-push` failed and a re-run is refused because the tag exists, start a new run.
3. Copy the line `WS_DRILL_IMAGE=<registry>/<path>/api@sha256:<digest>` from the summary of your run into `/etc/willowsum/backup.env` on the server (the drill refuses a tag).
4. Nothing to pull by hand: `restore-drill` pulls the image itself when the server does not hold it (next paragraph). `/opt/willowsum/app/release.conf` of the delivery must be there, with the repository of step 3.
5. Only then the repository variable `OCI_DRILL_ENABLED` = `true`; the first run is by hand (Actions → restore-drill → Run workflow, `main`), the result line is read on the server (`/var/lib/willowsum-restore-drill/last-result`).
6. Afterwards delete `DRILL_IMAGE_BUILD_ENABLED`, unless the image is to be rebuilt.

**How the server gets the image** (`/opt/willowsum/drill-image-pull`, installed by `setup-backup.sh`, step `image` of the drill). `WS_DRILL_IMAGE` must be
`<WS_API_REPOSITORY of release.conf>@sha256:…`; any other reference is refused before a login. An image already on the server is used as it is: no login, no pull. Else
the login of the delivery (`/opt/willowsum/registry-login.sh`, shared with `deploy`: the server's instance principal, the policy that reads that one repository; no stored credential), one pull by digest and a logout,
in a temporary `DOCKER_CONFIG` removed on every exit; `restore-drill` gives the whole step 20 minutes. The token goes by stdin only. A refused reference or a failed login or pull is a failed drill
(`step=image`, letter `drillfail=image`); the reason is in the Run Command output. The letter `image` needs a live app release that knows the word: an older one refuses
it, and then only `nodrill` comes after 8 days. After changing this folder, run `setup-backup.sh` again. **Not checked on a real server.**

Until `WS_DRILL_IMAGE` is set the drill does nothing useful and `backup-health` does not ask for it. **Not done (after part 2b):** the first real run on the server (owner).
