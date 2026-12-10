import { connect } from "node:tls";
import { cron, defineCredential, defineWorkflow } from "../../src/core/define.ts";

/**
 * Ops — origin certificate expiry alert.
 *
 * On 2026-12-03 run.aidi.vision and books.aidi.vision went down with a
 * Cloudflare 502 because the Let's Encrypt certificate on the origin had
 * expired. Traefik had been failing to renew it for weeks: the sites sit behind
 * a Cloudflare Tunnel, and the HTTP-01 check never reached it. The only record
 * of that was a line in the proxy's log. This turns the same fact into a
 * Telegram message while there is still time to fix it.
 *
 * Every morning it opens a TLS connection to the origin for each site, the way
 * Cloudflare and the tunnel do, and reads the certificate the proxy serves.
 * Traefik renews at 30 days left, so a certificate under `WARN_DAYS` means
 * renewal has been failing for a fortnight. It also flags a certificate that
 * does not cover the name (the proxy falling back to its default one) and a
 * site it cannot reach. Nothing is sent when everything is fine.
 *
 * It checks the origin, not the public name: through Cloudflare you always see
 * Cloudflare's own edge certificate, which is valid even while the origin's is
 * dead.
 *
 * `SITES` is a list by hand, so a new site on the server has to be added here.
 */

const telegram = defineCredential("telegram", "ai-division");

/** Where the proxy listens. Overridable for a move to another server. */
const ORIGIN = process.env.CERT_CHECK_ORIGIN ?? "217.15.165.167";

/** Days left at which a certificate is worth a message. Traefik renews at 30. */
const WARN_DAYS = 14;

const SITES = [
  "run.aidi.vision",
  "books.aidi.vision",
  "demo.aidi.vision",
  "stats.aidi.vision",
  "wa.aidi.vision",
  "app.themantra.co",
  "go.themantra.co",
  "pblsh.world",
  "go.usedivision.com",
  "links.usedivision.com",
  "server.usedivision.com",
];

const DAY = 86_400_000;

interface Seen {
  site: string;
  /** Epoch ms the certificate stops being valid, or null when none was read. */
  expiresAt: number | null;
  /** The certificate names this site, rather than being the proxy's fallback. */
  covers: boolean;
  error: string | null;
}

/** The certificate the origin serves for `site`, read without trusting it. */
function inspect(site: string): Promise<Seen> {
  return new Promise((resolve) => {
    const socket = connect({
      host: ORIGIN,
      port: 443,
      servername: site,
      // An expired or mismatched certificate is exactly what this looks for,
      // so it must still be read rather than refused.
      rejectUnauthorized: false,
      timeout: 10_000,
    });
    const done = (seen: Seen) => {
      socket.destroy();
      resolve(seen);
    };
    socket.once("secureConnect", () => {
      const cert = socket.getPeerCertificate();
      if (!cert || !cert.valid_to) return done({ site, expiresAt: null, covers: false, error: "no certificate served" });
      const names = [
        ...(cert.subjectaltname ?? "").split(",").map((s) => s.trim().replace(/^DNS:/, "")),
        String(cert.subject?.CN ?? ""),
      ].filter(Boolean);
      // A wildcard covers exactly one label: *.aidi.vision covers run.aidi.vision.
      const parent = site.split(".").slice(1).join(".");
      const covers = names.some((n) => n === site || n === `*.${parent}`);
      done({ site, expiresAt: Date.parse(cert.valid_to), covers, error: null });
    });
    socket.once("timeout", () => done({ site, expiresAt: null, covers: false, error: "timed out" }));
    socket.once("error", (err) => done({ site, expiresAt: null, covers: false, error: err.message }));
  });
}

export default defineWorkflow({
  name: "cert-expiry-alert",
  description: "Telegram warning before a site's certificate on the server expires",
  trigger: cron("17 9 * * *", { tz: "Asia/Kuala_Lumpur" }),
  retries: 1,
  timeoutMs: 120_000,

  async run(ctx) {
    const seen = await ctx.step("read certificates", () => Promise.all(SITES.map(inspect)), {
      input: { origin: ORIGIN, sites: SITES.length },
    });

    const now = Date.now();
    const days = (s: Seen) => (s.expiresAt === null ? null : Math.floor((s.expiresAt - now) / DAY));
    const problems = seen
      .map((s) => {
        const left = days(s);
        if (s.error) return `• <b>${s.site}</b>: could not read the certificate (${s.error})`;
        if (!s.covers) return `• <b>${s.site}</b>: the server is serving a certificate for another name`;
        if (left !== null && left < 0) return `• <b>${s.site}</b>: certificate <b>expired</b> ${-left} day(s) ago`;
        if (left !== null && left <= WARN_DAYS) return `• <b>${s.site}</b>: certificate expires in ${left} day(s)`;
        return null;
      })
      .filter((p): p is string => p !== null);

    const soonest = seen
      .filter((s) => s.expiresAt !== null)
      .sort((a, b) => a.expiresAt! - b.expiresAt!)
      .slice(0, 3)
      .map((s) => ({ site: s.site, daysLeft: days(s) }));

    if (problems.length === 0) return { checked: seen.length, problems: 0, soonest };

    await ctx.step("warn", () =>
      ctx.telegram.send(
        [
          "\u{1F512} <b>Certificate trouble on the server</b>",
          "",
          ...problems,
          "",
          "The proxy renews at 30 days left, so this means renewal is failing.",
          "Check: <code>docker logs coolify-proxy | grep -i acme</code> on " + ORIGIN + ".",
          "A site behind the Cloudflare Tunnel needs an <code>^/\\.well-known/acme-challenge/</code> route to http://localhost:80 above its main route.",
        ].join("\n"),
        { token: telegram.token, chatId: telegram.chat_id, parseMode: "HTML" },
      ),
    );

    return { checked: seen.length, problems: problems.length, soonest };
  },
});
