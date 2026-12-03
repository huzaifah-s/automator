/**
 * Shared vocabulary for the baby tables.
 *
 * Every list here is a closed set for the same reason the finance categories
 * are: left open, "Formula", "formula" and "susu formula" are three answers to
 * one question, and every total on the baby view quietly counts a third of
 * them. Adding a value is a one-line change here and a restart.
 *
 * The values are what a parent sees on the phone page (underscores read as
 * spaces), so they are words rather than codes.
 */

/**
 * What was in the bottle: expressed breast milk, or one of the formulas by
 * brand. Direct breastfeeding is not on the list: it has no ml. A new formula
 * is a new value here, and a matching label and series in views/baby/baby.ts.
 */
export const MILKS = ["breast_milk", "nestle_nan", "dutch_baby", "enfalac"] as const;

/**
 * How each milk reads on the phone form and in the view. The formulas carry
 * the age range of the tin in use, so a step-up formula later (1-3y) is a new
 * value beside it rather than a quiet change of what an old row meant.
 */
export const MILK_LABELS: Record<(typeof MILKS)[number], string> = {
  breast_milk: "Breast milk",
  nestle_nan: "Nestlé NAN (0-12m)",
  dutch_baby: "Dutch Baby (0-12m)",
  enfalac: "Enfalac (0-12m)",
};

export const BABY_EXPENSE_CATEGORIES = [
  "milk",
  "diapers",
  "health",
  "clothes",
  "gear",
  "toiletries",
  "other",
] as const;

/**
 * Whose money it was, by name. Not "me": both parents log through their own
 * link, and "me" would mean a different person depending on who typed it.
 */
export const PAYERS = ["huzaifah", "zahidah"] as const;
