/**
 * The public demo's chat platforms: answered here, never sent.
 *
 * With `DEMO=1`, a request the HTTP client would make to Slack, Telegram or
 * Discord is answered by this file instead of leaving the machine. The
 * answer has the shape the real API gives — `{ ok: true, ts }` from Slack, a
 * `message_id` from Telegram, 204 from a Discord webhook — so `ctx.slack`,
 * `ctx.telegram` and `ctx.discord` work unchanged, the run page records the
 * call like any other, and a workflow reads exactly as it would on a real
 * runner. Every answer says, in a `sandbox` field, that nothing was sent.
 *
 * Why at the HTTP client and not in each integration: it is the one place
 * every call passes, so a new integration, or a workflow calling the API with
 * `ctx.http` by hand, is caught too. Why only these hosts: they are where a
 * stranger's words would end up in somebody's chat. Everything else the demo
 * calls — the public APIs it reads — goes out for real.
 */

const NOT_SENT = "Not sent — the public demo answers for this platform instead of calling it.";

type Answer = (url: URL, body: Record<string, unknown>, method: "GET" | "POST") => Response;

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

let counter = 1000;

const slack: Answer = (url, body) => {
  if (url.hostname === "hooks.slack.com") return new Response("ok", { status: 200 });
  // The Credentials tab's Test button.
  if (url.pathname === "/api/auth.test") return json({ ok: true, user: "mission-control", team: "the public demo", sandbox: NOT_SENT });
  const ts = `${Math.floor(Date.now() / 1000)}.${String(++counter).padStart(6, "0")}`;
  return json({ ok: true, channel: body.channel ?? null, ts, message: { text: body.text ?? null, ts }, sandbox: NOT_SENT });
};

const telegram: Answer = (url, body) =>
  url.pathname.endsWith("/getMe")
    ? json({ ok: true, result: { id: 0, is_bot: true, first_name: "Mission ops", username: "public_demo_bot" }, sandbox: NOT_SENT })
    : json({
        ok: true,
        result: {
          message_id: ++counter,
          date: Math.floor(Date.now() / 1000),
          chat: { id: body.chat_id ?? null },
          text: body.text ?? body.caption ?? null,
        },
        sandbox: NOT_SENT,
      });

const discord: Answer = (url, body, method) =>
  method === "GET"
    ? json({ id: "0", name: "launch-chat (public demo)", sandbox: NOT_SENT })
    : url.searchParams.get("wait") === "true"
    ? json({ id: String(++counter), content: body.content ?? null, sandbox: NOT_SENT })
    : // A header value must be plain ASCII, so not NOT_SENT with its dash.
      new Response(null, { status: 204, headers: { "x-sandbox": "not sent - answered by the public demo" } });

const HOSTS: Record<string, Answer> = {
  "slack.com": slack,
  "hooks.slack.com": slack,
  "api.telegram.org": telegram,
  "discord.com": discord,
  "discordapp.com": discord,
};

/**
 * The sandbox's answer to a request, or null when it should go out for real.
 * `payload` is the request body; none (null or undefined) means a GET.
 */
export function sandboxAnswer(url: string, payload: unknown): Response | null {
  if (process.env.DEMO !== "1") return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const answer = HOSTS[parsed.hostname];
  if (!answer) return null;
  let body: Record<string, unknown> = {};
  if (typeof payload === "string") {
    try {
      body = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      body = { text: payload };
    }
  }
  return answer(parsed, body, payload == null ? "GET" : "POST");
}
