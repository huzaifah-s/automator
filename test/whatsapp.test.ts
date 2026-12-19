/**
 * Who a WhatsApp send is addressed to. Worth a test because getting it wrong is
 * quiet: a user id reduced to its digits is a valid-looking phone number, and
 * the message would go to whoever owns it.
 */
import { expect, test } from "bun:test";
import type { HttpClient } from "../src/integrations/http.ts";
import { createWhatsApp } from "../src/integrations/whatsapp.ts";

process.env.WHATSAPP_ACCESS_TOKEN = "test-placeholder";
process.env.WHATSAPP_PHONE_NUMBER_ID = "100000000000002";

/** A client whose sends are recorded instead of made. */
function client() {
  const sent: Record<string, unknown>[] = [];
  const http = {
    post: async (_url: string, body: Record<string, unknown>) => {
      sent.push(body);
      return { messages: [{ id: "wamid.TEST" }] };
    },
  } as unknown as HttpClient;
  return { whatsapp: createWhatsApp(http), sent };
}

test("a phone number goes in `to`, as digits", async () => {
  const { whatsapp, sent } = client();
  await whatsapp.text("+60 12-000 0000", "hi");
  expect(sent[0]).toMatchObject({ to: "60120000000" });
  expect(sent[0]).not.toHaveProperty("recipient");
});

test("a user id goes in `recipient`, untouched, with no `to`", async () => {
  const { whatsapp, sent } = client();
  const to = { userId: "MY.13491208655302741918" };
  await whatsapp.text(to, "hi");
  await whatsapp.template({ to, name: "some_template" });
  for (const body of sent) {
    expect(body).toMatchObject({ recipient: "MY.13491208655302741918" });
    expect(body).not.toHaveProperty("to");
  }
  expect(sent).toHaveLength(2);
});

test("a malformed user id is refused before anything is sent", async () => {
  const { whatsapp, sent } = client();
  for (const userId of ["", "13491208655302741918", "MY.", "my.123"]) {
    expect(async () => whatsapp.text({ userId }, "hi")).toThrow("not a usable WhatsApp user id");
  }
  expect(sent).toHaveLength(0);
});
