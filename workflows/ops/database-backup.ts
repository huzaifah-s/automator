import {
  backupDatabase,
  cron,
  defineCredential,
  defineWorkflow,
  pruneBackups,
} from "../../src/core/define.ts";

/**
 * Ops — nightly copy of automator's own database.
 *
 * Every row in the Tables tab, every stored credential and everything a
 * workflow remembers is one file on one server, and until 2026-12-25 nothing
 * copied it anywhere. Each night this encrypts a copy, puts it in a private
 * bucket, downloads it again and opens it — so a green run means a backup that
 * restores, not one that was sent. A failed night is an alert, like any run.
 *
 * Chat messages, run logs and waiting deliveries are left out on purpose; see
 * `LEFT_OUT` in src/cli/backup.ts.
 *
 * **The bucket is its own, and private.** `r2:the-mantra` is readable by
 * anybody with a link, because Meta fetches media from it. The credential here
 * has no public URL, and a run refuses if somebody gives it one.
 *
 * Restoring is in README, "Backups". It needs SECRETS_ENCRYPTION_KEY, which is
 * not in the backup and must be kept somewhere that is not this server.
 */

const storage = defineCredential("r2", "backups");

const PREFIX = "automator";
/** One a night, so about a month to notice that something went missing. */
const KEEP = 30;

export default defineWorkflow({
  name: "database-backup",
  description: "Copies automator's database, encrypted, to a private bucket every night and checks it restores",
  trigger: cron("20 4 * * *", { tz: "Asia/Kuala_Lumpur" }),
  retries: 2,
  retryDelayMs: 60_000,
  timeoutMs: 600_000,

  async run(ctx) {
    if (storage.public_url) {
      throw new Error(
        "The r2:backups credential has a public URL. Backups belong in a private bucket — " +
          "use one with public access off, and leave that field empty.",
      );
    }
    const to = ctx.s3.bucket(storage);

    const backup = await ctx.step("copy, encrypt, upload and check", () =>
      backupDatabase({ to, prefix: PREFIX, signal: ctx.signal }),
    );
    const old = await ctx.step("delete copies past the newest 30", () =>
      pruneBackups({ to, prefix: PREFIX, keep: KEEP }),
    );

    return { key: backup.key, bytes: backup.bytes, readBack: backup.readBack, kept: old.kept, deleted: old.deleted.length };
  },
});
