import type { HomepageSectionType } from "./types";

/**
 * The vetted section orders (app-business-core issue 1564). A homepage's sections may
 * only follow one of these: validate.ts refuses any other order, so the order is
 * always a choice from a checked set, never an arrangement made up per app.
 *
 * Copied from the factory's design-library/templates.json, which says what each
 * order is for and when to use it; the factory's contract tests fail when the two
 * differ. Add an order there first, then here.
 */
export const HOMEPAGE_ORDERS = {
  classic: ["hero", "features", "cta", "footer"],
  conversion: ["heroSplit", "features", "pricing", "faq", "cta", "footer"],
  "price-led": ["heroSplit", "pricing", "features", "faq", "cta", "footer"],
  trust: ["heroSplit", "testimonials", "features", "faq", "cta", "footer"],
} as const satisfies Record<string, readonly HomepageSectionType[]>;

export type HomepageOrderId = keyof typeof HOMEPAGE_ORDERS;

/**
 * Sections that need words only the owner can supply: a real customer's quote, a
 * real price, a real answer. A page may leave them out until it has them, and its
 * other sections keep their order.
 */
export const OPTIONAL_SECTIONS: readonly HomepageSectionType[] = [
  "testimonials",
  "pricing",
  "faq",
];

/** Both hero blocks open a page, so either may stand where an order says hero. */
const asOrdered = (type: string): string =>
  type === "heroSplit" ? "hero" : type;

export function isHomepageOrderId(value: unknown): value is HomepageOrderId {
  return typeof value === "string" && Object.hasOwn(HOMEPAGE_ORDERS, value);
}

/** True when `types` is the order `id`, with any optional sections left out. */
export function followsOrder(
  types: readonly string[],
  id: HomepageOrderId,
): boolean {
  const order = HOMEPAGE_ORDERS[id].map(asOrdered);
  const page = types.map(asOrdered);
  const expected = order.filter(
    (type) =>
      page.includes(type) ||
      !(OPTIONAL_SECTIONS as readonly string[]).includes(type),
  );
  return (
    expected.length === page.length &&
    expected.every((type, i) => type === page[i])
  );
}

/** Every vetted order these sections follow; empty means the order is not vetted. */
export function ordersFollowed(types: readonly string[]): HomepageOrderId[] {
  return (Object.keys(HOMEPAGE_ORDERS) as HomepageOrderId[]).filter((id) =>
    followsOrder(types, id),
  );
}
