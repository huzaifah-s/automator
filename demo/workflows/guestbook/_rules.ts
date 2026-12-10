import { z } from "zod";

/**
 * What the guestbook accepts, shared by its webhook and by the
 * mission-control agent's sign_guestbook tool — so a signature through
 * Claude meets exactly the rules a signature through the form does.
 */

export const query = z.object({
  name: z.string().trim().min(1, "say who you are").max(40),
  message: z.string().trim().min(2, "say something").max(240),
  from: z
    .string()
    .trim()
    .max(40)
    .optional()
    .transform((v) => v || undefined),
});
export type Signature = z.infer<typeof query>;

export const LINK = /https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|xyz|ru|cn|top|link|ly|gg)\b/i;
// Short on purpose: the point is to show that a filter can turn a delivery
// away with a reason, not to moderate the internet.
export const UNWELCOME = /\b(fuck|shit|cunt|nigg|fag|retard|kys)\w*/i;

/** Why a signature is turned away, or null when it may sign. */
export function turnAway(s: Signature): string | null {
  const all = `${s.name} ${s.message} ${s.from ?? ""}`;
  if (LINK.test(all)) return "links are not allowed in the guestbook";
  if (UNWELCOME.test(all)) return "that language is not welcome in the guestbook";
  return null;
}
