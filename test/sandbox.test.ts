/**
 * The public demo's sandbox for Slack, Telegram and Discord (src/integrations/sandbox.ts).
 *
 * Two things matter: off the demo it answers nothing, so a real runner always
 * calls the real API; on the demo every answer has the shape the platform's
 * client code expects, so the workflows run unchanged. The Discord 204 case is
 * here because a non-ASCII header once made every broadcast throw.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { sandboxAnswer } from "../src/integrations/sandbox.ts";

const was = process.env.DEMO;
afterEach(() => {
  if (was === undefined) delete process.env.DEMO;
  else process.env.DEMO = was;
});

const post = JSON.stringify({ channel: "#somewhere", chat_id: "1", text: "hello", content: "hello" });

describe("sandboxAnswer", () => {
  test("answers nothing unless DEMO=1", () => {
    delete process.env.DEMO;
    expect(sandboxAnswer("https://slack.com/api/chat.postMessage", post)).toBeNull();
    process.env.DEMO = "0";
    expect(sandboxAnswer("https://api.telegram.org/bot0:x/sendMessage", post)).toBeNull();
  });

  test("lets every other host through", () => {
    process.env.DEMO = "1";
    expect(sandboxAnswer("https://api.open-meteo.com/v1/forecast", undefined)).toBeNull();
    expect(sandboxAnswer("not a url", post)).toBeNull();
  });

  test("Slack: a posted message and the credential test", async () => {
    process.env.DEMO = "1";
    const sent = await sandboxAnswer("https://slack.com/api/chat.postMessage", post)!.json();
    expect(sent).toMatchObject({ ok: true, channel: "#somewhere", message: { text: "hello" } });
    expect(sent.sandbox).toContain("Not sent");
    const me = await sandboxAnswer("https://slack.com/api/auth.test", undefined)!.json();
    expect(me).toMatchObject({ ok: true, user: expect.any(String), team: expect.any(String) });
  });

  test("Telegram: a sent message and getMe", async () => {
    process.env.DEMO = "1";
    const sent = await sandboxAnswer("https://api.telegram.org/bot0:x/sendMessage", post)!.json();
    expect(sent).toMatchObject({ ok: true, result: { chat: { id: "1" }, text: "hello" } });
    const me = await sandboxAnswer("https://api.telegram.org/bot0:x/getMe", undefined)!.json();
    expect(me).toMatchObject({ ok: true, result: { is_bot: true } });
  });

  test("Discord: 204 for a post, JSON with ?wait=true, metadata for a GET", async () => {
    process.env.DEMO = "1";
    const hook = "https://discord.com/api/webhooks/0/x";
    expect(sandboxAnswer(hook, post)!.status).toBe(204);
    expect(await sandboxAnswer(`${hook}?wait=true`, post)!.json()).toMatchObject({ content: "hello" });
    expect(await sandboxAnswer(hook, undefined)!.json()).toMatchObject({ name: expect.any(String) });
  });
});
