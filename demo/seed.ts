import type { DemoSeed } from "../src/core/define.ts";

/**
 * The demo's configuration, rebuilt at every boot (DEMO_SEED=./demo/seed.ts).
 *
 * Everything here is fake and public on purpose:
 *
 * - The credentials point at Slack, Telegram and Discord, and the runner's
 *   sandbox (src/integrations/sandbox.ts) answers those three instead of
 *   calling them, so a workflow "sends" for real as far as its code and its
 *   run page know, and nothing reaches anybody's chat. The values are not
 *   tokens for anything; they only have to pass each platform's format check.
 * - The variables are the knobs the demo workflows read with process.env.
 * - The MCP tokens are printed on the MCP tab so a visitor can connect their
 *   own Claude. One reads the runner; the other is the mission-control agent.
 */
const seed: DemoSeed = {
  variables: [
    { key: "QUAKE_ALERT_MAGNITUDE", value: "5.5", note: "quake-watch announces quakes this strong or stronger" },
    { key: "CRYPTO_SWING_PERCENT", value: "1.5", note: "crypto-pulse alerts when a coin moves this much inside an hour" },
    { key: "AURORA_ALERT_KP", value: "5", note: "aurora-watch alerts at this planetary K-index (5 = minor storm)" },
    { key: "SLACK_CHANNEL", value: "#mission-control", note: "Where crew alerts and the daily briefing go" },
    { key: "UPLINK_PACKET_LOSS", value: "0.35", note: "deep-space-uplink: chance that one downlink attempt drops" },
    { key: "GITHUB_RISING_DAYS", value: "7", note: "github-rising: how new a repository must be to count" },
    { key: "LAUNCH_SITE", value: "Cape Canaveral SFS", note: "Where the pretend launch pad is, and whose weather it reads" },
  ],

  credentials: [
    {
      provider: "slack",
      id: "crew",
      folder: "Demo sandbox",
      primary: true,
      values: { token: "xoxb-demo-not-a-real-token" },
    },
    {
      provider: "telegram",
      id: "mission-ops",
      folder: "Demo sandbox",
      primary: true,
      values: { token: "000000000:demo-not-a-real-bot-token", chat_id: "-1000000000000" },
    },
    {
      provider: "discord",
      id: "launch-chat",
      folder: "Demo sandbox",
      primary: true,
      values: { webhook_url: "https://discord.com/api/webhooks/000000000000000000/demo-not-a-real-webhook" },
    },
  ],

  tokens: [
    {
      id: "de300a01",
      name: "Public demo — read the runner",
      token: "amcp_public_demo_read_the_runner",
      scope: "read",
      grants: [
        { connector: "ops", access: "read", limits: {} },
        { connector: "tables", access: "read", limits: { tables: null } },
      ],
      pitch: "Ask: what failed today and why? · which step is slowest? · what has quake-watch recorded in the last hour?",
    },
    {
      id: "de300a02",
      name: "Public demo — Mission control agent",
      token: "amcp_public_demo_mission_control",
      scope: "full",
      agent: "mission-control",
      pitch: "Ask: what is happening on Earth and in orbit right now? · sign the guestbook for me · launch the rocket on the pad.",
    },
  ],
};

export default seed;
