// The payments-due board (app-business-core #401; billing-gap-fill-spec WP4): each
// unpaid request is GREEN while it is within terms, AMBER as it approaches the overdue
// line and RED once it is overdue. Pure, so the board and its tests share one rule.
//
// The two lines come from the settings registry, never from a literal here (W5.2):
//   billing.overdue_display_days  — days after a request is raised before it is RED;
//   billing.due_soon_days         — how many days before that line it turns AMBER.
// Changing either in Settings re-bands the board on the next page load, with no deploy.
// Strictly display (W4.3): nothing here sends, chases or reminds.

export type Band = "green" | "amber" | "red" | "paid";

export interface BoardThresholds {
  /** billing.overdue_display_days */
  overdueDays: number;
  /** billing.due_soon_days */
  dueSoonDays: number;
}

export interface BoardItem {
  status: "due" | "paid";
  createdAt: Date;
}

const DAY_MS = 86_400_000;

/** Whole days since the request was raised (never negative). */
export function ageDays(createdAt: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - createdAt.getTime()) / DAY_MS));
}

/** The band of one item at `now`. */
export function band(item: BoardItem, now: Date, t: BoardThresholds): Band {
  if (item.status === "paid") return "paid";
  const age = ageDays(item.createdAt, now);
  if (age > t.overdueDays) return "red";
  if (age > t.overdueDays - t.dueSoonDays) return "amber";
  return "green";
}

const ORDER: Record<Band, number> = { red: 0, amber: 1, green: 2, paid: 3 };

/** Most urgent first: overdue, then approaching, then within terms, then paid; oldest first within each. */
export function sortForBoard<T extends BoardItem>(items: T[], now: Date, t: BoardThresholds): T[] {
  return [...items].sort((a, b) => {
    const d = ORDER[band(a, now, t)] - ORDER[band(b, now, t)];
    return d !== 0 ? d : a.createdAt.getTime() - b.createdAt.getTime();
  });
}

/** The plain words for each band, shown beside its colour so colour is never the only signal. */
export const BAND_LABEL: Record<Band, string> = {
  green: "Within terms",
  amber: "Due soon",
  red: "Overdue",
  paid: "Paid",
};
