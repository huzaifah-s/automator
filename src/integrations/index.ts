import type { Sql } from "postgres";
import { createHttp, type HttpClient } from "./http.ts";
import { store } from "../core/db.ts";
import { capture, captureEnabled } from "../core/capture.ts";
import { registerSecret } from "../core/redact.ts";
import { holdBack, isPractice } from "../core/practice.ts";
import {
  createSlack,
  createTelegram,
  createDiscord,
  type SlackClient,
  type TelegramClient,
  type DiscordClient,
} from "./messaging.ts";
import { createAi, type AiClient } from "./ai.ts";
import { createEmail, type EmailClient } from "./email.ts";
import { createSql } from "./sql.ts";
import { createSheets, type SheetsClient } from "./sheets.ts";
import { createDrive, type DriveClient } from "./drive.ts";
import { createS3, type S3Client } from "./s3.ts";
import { createScrape, type ScrapeClient } from "./scrape.ts";
import { createMonday, type MondayClient } from "./monday.ts";
import { createWhatsApp, type WhatsAppClient } from "./whatsapp.ts";
import { createEvolution, type EvolutionClient } from "./evolution.ts";
import { createTelegramUser, type TelegramUserClient } from "./telegram-user.ts";

/** Everything hanging off `ctx` besides the run metadata. */
export interface Integrations {
  http: HttpClient;
  slack: SlackClient;
  telegram: TelegramClient;
  discord: DiscordClient;
  ai: AiClient;
  email: EmailClient;
  sql: Sql;
  sheets: SheetsClient;
  drive: DriveClient;
  s3: S3Client;
  scrape: ScrapeClient;
  monday: MondayClient;
  whatsapp: WhatsAppClient;
  evolution: EvolutionClient;
  telegramUser: TelegramUserClient;
}

/**
 * Every client but `http` is a lazy getter, so a workflow that only makes an
 * HTTP call never opens a Postgres pool or reads an unrelated env var. The
 * clients that hold connections cache globally; the rest are cheap.
 */
export function buildIntegrations(signal: AbortSignal, runId?: string): Integrations {
  // Every ctx.http call lands in the run's request/response log unless capture
  // is switched off. Recording must never break the call it is observing.
  const record =
    runId && captureEnabled
      ? (call: Parameters<NonNullable<Parameters<typeof createHttp>[1]>>[0]) => {
          try {
            store.recordCall({
              runId,
              method: call.method,
              url: call.url,
              status: call.status,
              durationMs: call.durationMs,
              request: capture(call.request).json,
              response: capture(call.response).json,
            });
          } catch {
            /* observability is never worth failing a run over */
          }
        }
      : undefined;

  const http = createHttp(signal, record);

  let slack: SlackClient | undefined;
  let telegram: TelegramClient | undefined;
  let discord: DiscordClient | undefined;
  let ai: AiClient | undefined;
  let email: EmailClient | undefined;
  let sheets: SheetsClient | undefined;
  let drive: DriveClient | undefined;
  let s3: S3Client | undefined;
  let scrape: ScrapeClient | undefined;
  let monday: MondayClient | undefined;
  let whatsapp: WhatsAppClient | undefined;
  let evolution: EvolutionClient | undefined;
  let telegramUser: TelegramUserClient | undefined;

  return {
    http,
    get slack() {
      return (slack ??= createSlack(http));
    },
    get telegram() {
      return (telegram ??= createTelegram(http));
    },
    get discord() {
      return (discord ??= createDiscord(http));
    },
    get ai() {
      return (ai ??= createAi(signal));
    },
    // SMTP and Postgres are the two ways out that are not fetch, so the
    // practice gate in core/practice.ts cannot see them. Email is held like
    // any other write. SQL is refused outright: a tagged template does not
    // say whether it reads or writes, and guessing wrong is the one failure a
    // practice run exists to prevent.
    get email() {
      return (email ??= isPractice() ? practiceEmail() : createEmail());
    },
    get sql() {
      if (isPractice()) {
        throw new Error(
          "ctx.sql is not available in a practice run — it cannot tell a read from a write. " +
            "Use `bun run try -- <workflow> --live` to run it for real.",
        );
      }
      return createSql();
    },
    get sheets() {
      return (sheets ??= createSheets(http));
    },
    get drive() {
      return (drive ??= createDrive());
    },
    get s3() {
      return (s3 ??= createS3(signal));
    },
    get scrape() {
      return (scrape ??= createScrape(http));
    },
    get monday() {
      return (monday ??= createMonday(http));
    },
    get whatsapp() {
      return (whatsapp ??= createWhatsApp(http));
    },
    // Plain HTTP to a self-hosted server, so the practice gate on fetch holds
    // its sends already — POSTs to a host it has never heard of are writes.
    get evolution() {
      return (evolution ??= createEvolution(http));
    },
    // MTProto is not fetch, so like SMTP it is gated here: reads go out for
    // real, sends are held.
    get telegramUser() {
      const client = (telegramUser ??= createTelegramUser(signal, record));
      return isPractice() ? practiceTelegramUser(client) : client;
    },
  };
}

/**
 * ctx.telegramUser during a practice run: the reads are real, the sends are
 * recorded and not made. A held send answers id 0 — code that stores the id
 * to match a later reply sees that it is not a real one.
 */
function practiceTelegramUser(real: TelegramUserClient): TelegramUserClient {
  const hold = (call: string, peer: unknown, body: Record<string, unknown>) => {
    holdBack({
      method: "MTPROTO",
      url: `mtproto://telegram/${call} → ${String(peer)}`,
      body,
      why: "sends a Telegram message as your account",
    });
    return { id: 0, chatId: 0 };
  };
  return {
    me: (opts) => real.me(opts),
    resolve: (peer, opts) => real.resolve(peer, opts),
    history: (peer, opts) => real.history(peer, opts),
    chats: (opts) => real.chats(opts),
    search: (peer, query, opts) => real.search(peer, query, opts),
    download: (peer, messageId, opts) => real.download(peer, messageId, opts),
    folders: (opts) => real.folders(opts),
    async send(peer, text, opts = {}) {
      return hold("sendText", peer, { text, format: opts.format ?? "plain", replyTo: opts.replyTo });
    },
    async sendMedia(peer, media, opts = {}) {
      return hold("sendMedia", peer, { ...media, replyTo: opts.replyTo });
    },
  };
}

/** ctx.email during a practice run: records the message, sends nothing. */
function practiceEmail(): EmailClient {
  return {
    async send(msg) {
      const to = Array.isArray(msg.to) ? msg.to.join(", ") : msg.to;
      holdBack({
        method: "SMTP",
        url: `mailto:${to}`,
        body: { subject: msg.subject, text: msg.text, html: msg.html, cc: msg.cc },
        why: "sends an email",
      });
      return { messageId: "practice-run" };
    },
  };
}

export { closeSql } from "./sql.ts";
export { closeTelegramUsers } from "./telegram-user.ts";
export { HttpError } from "./http.ts";

/**
 * Environment variables the built-in integrations read for themselves. A
 * workflow never declares these through defineSecrets, so without this they
 * would be the only credentials the logger doesn't know to scrub.
 */
const INTEGRATION_SECRET_ENV = [
  "SLACK_BOT_TOKEN",
  "TELEGRAM_BOT_TOKEN",
  "DISCORD_WEBHOOK_URL",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "SMTP_PASS",
  "POSTGRES_URL",
  "DATABASE_URL",
  "WEBHOOK_SECRET",
  "DASHBOARD_PASS",
  "ALERT_WEBHOOK_URL",
  // ctx.s3. The endpoint, bucket, region and public URL are configuration and
  // stay readable; only the two that authenticate are here.
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  // ctx.monday and ctx.whatsapp. The phone number id and the API versions are
  // configuration and stay readable; only the two that authenticate are here.
  "MONDAY_API_TOKEN",
  "WHATSAPP_ACCESS_TOKEN",
  // ctx.evolution and ctx.telegramUser. The Evolution URL and instance name,
  // and the Telegram api_id, are configuration and stay readable. The
  // session is the account itself.
  "EVOLUTION_API_KEY",
  "TELEGRAM_API_HASH",
  "TELEGRAM_SESSION",
  // Declared through defineSecrets by every defineOAuth() call, so this only
  // covers the case where the key is set before any credential uses it.
  "OAUTH_ENCRYPTION_KEY",
] as const;

/**
 * Teaches the log redactor about every credential this process holds, so the
 * guarantee is the same whether a secret was declared by a workflow or read
 * straight from the environment by an integration. Called once at boot.
 */
export function registerIntegrationSecrets(): number {
  let count = 0;

  for (const key of INTEGRATION_SECRET_ENV) {
    const value = process.env[key];
    if (!value) continue;
    registerSecret(value);
    count++;

    // A connection URL is usually logged whole, but the password inside it can
    // also surface on its own in a driver error — register both forms.
    if (key === "POSTGRES_URL" || key === "DATABASE_URL") {
      try {
        const password = new URL(value).password;
        if (password) registerSecret(decodeURIComponent(password));
      } catch {
        /* not a parseable URL; the whole string is already registered */
      }
    }
  }

  // The service-account blob is too large to ever appear verbatim in a log —
  // the private key inside it is the part worth scrubbing.
  const google = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (google) {
    try {
      const { private_key } = JSON.parse(google) as { private_key?: string };
      if (private_key) {
        registerSecret(private_key);
        count++;
      }
    } catch {
      /* validated properly when sheets is first used */
    }
  }

  return count;
}
