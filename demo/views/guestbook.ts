import { bars, defineView, form, rows, stats } from "../../src/core/define.ts";

/**
 * The guestbook: a form that starts a workflow, and the wall it writes to.
 *
 * The form is a `form` panel aimed at the guestbook webhook. Submitting it is
 * a real delivery — through the hook's schema and filter, into a run — and the
 * demo then shows you that run. Try a link in the message to see the filter
 * turn it away, or a 41-character name to see the schema refuse it.
 */

const ago = (ms: number, now: number) => {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86_400)}d ago`;
};

export default defineView({
  name: "guestbook",
  title: "Guestbook",
  description: "Sign it: the form calls a webhook, the webhook runs a workflow, and you land on the run.",
  refresh: 30,

  async load(ctx) {
    const now = ctx.now;
    const book = ctx.table("guestbook");
    const wall = book.query({ order: { column: "signed_at", direction: "desc" }, limit: 30 });
    const moods = book.aggregate({
      select: [{ fn: "count", as: "n" }],
      groupBy: ["mood"],
      order: { column: "n", direction: "desc" },
    });
    const today = book.count({ where: [{ column: "signed_at", op: ">=", value: now - 86_400_000 }] });

    return [
      form({
        title: "Sign the book",
        note:
          "This sends GET /hooks/guestbook. The webhook checks the shape (the schema), turns away links (the " +
          "filter), then runs the guestbook workflow — and you will land on its run page to watch it.",
        action: "/hooks/guestbook",
        fields: [
          { name: "name", label: "Name", placeholder: "Ada", max: 40, required: true },
          { name: "from", label: "From", placeholder: "Kuala Lumpur", max: 40 },
          { name: "message", label: "Message", placeholder: "Say hello — or try to break it", max: 240, required: true },
        ],
        submit: "Sign",
      }),
      stats([
        { label: "Signatures", value: String(book.count()) },
        { label: "Today", value: String(today) },
        { label: "Top mood", value: String(moods[0]?.mood ?? "—"), sub: "read by the workflow, not by you" },
      ]),
      rows({
        title: "The wall",
        columns: [
          { key: "when", label: "When", mono: true },
          { key: "who", label: "Who" },
          { key: "message", label: "Message" },
          { key: "reply", label: "The runner replied" },
        ],
        data: wall.map((g) => ({
          when: ago(Number(g.signed_at), now),
          who: `${g.mood} ${g.name}${g.from_place ? ` · ${g.from_place}` : ""}`,
          message: String(g.message),
          reply: (g.reply as string | null) ?? "",
        })),
        empty: "Nobody yet. Be the first.",
      }),
      bars({
        title: "Moods",
        rows: moods.map((m) => ({ label: String(m.mood), value: Number(m.n) })),
        empty: "No moods to count yet.",
      }),
    ];
  },
});
