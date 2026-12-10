import type { TableClient } from "../../../src/core/define.ts";

/**
 * Writes one slot of a fixed-size ring: the row for `slot_key` is updated if
 * it exists, inserted if not. A time series kept this way holds the last N
 * slots and never grows — which is what a demo that runs unattended for
 * months needs. (A table's `remove` is a soft delete, so trimming an
 * ever-growing log would only hide rows, not reclaim them.)
 */
export function ringWrite(table: TableClient, slotKey: string, values: Record<string, unknown>): void {
  const [existing] = table.query({ where: [{ column: "slot_key", op: "=", value: slotKey }], limit: 1 });
  if (existing) table.update(String(existing.id), values);
  else table.insert({ ...values, slot_key: slotKey });
}

/** The slot a moment falls in, for a ring of `slots` slots each `everyMs` long. */
export function slotOf(at: number, everyMs: number, slots: number): number {
  return Math.floor(at / everyMs) % slots;
}
