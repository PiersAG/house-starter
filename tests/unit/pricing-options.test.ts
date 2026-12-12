// Pricing options, the pure half (app-business-core issue 379): each option on and off
// on its own. Requirements traced word for word in app-business-core
// wiki/specs/pricing-options-spec.md.

import { describe, expect, it } from "vitest";
import type { PricingConfig, PricingSwitches } from "@/config/pricing";
import {
  checkoutPricingParams,
  choosePrice,
  missingPrices,
  planChange,
  priceKey,
  pricingProblems,
  regionFor,
  tierForPriceId,
  topTier,
  type PricingContext,
} from "@/lib/pricing/options";
import { checkoutPlans } from "@/lib/pricing/plans";
import { describePlan, withChangePlan } from "@/lib/plan-status";

const OFF: PricingSwitches = { tiers: false, yearly: false, promotionCodes: false, credits: false, regionalPricing: false, meteredUsage: false, creditTopUps: false };

const CONFIG: PricingConfig = {
  tiers: {
    solo: { label: "Solo", rank: 1, capabilities: ["comms"], limits: { "report.generated": { max: 100, per: "day" } }, includedCredits: 50 },
    team: { label: "Team", rank: 2, capabilities: ["comms", "payments"], limits: { "report.generated": { max: 500, per: "day" } }, includedCredits: 200 },
  },
  defaultTier: null,
  creditCosts: { "report.generated": 2 },
  creditPeriod: "month",
  regions: { lower: ["IN", "BR"] },
  meters: {},
  creditPacks: {},
};

const PRICES = {
  default: "price_default",
  "default.year": "price_default_year",
  solo: "price_solo",
  "solo.year": "price_solo_year",
  "solo.lower": "price_solo_lower",
  team: "price_team",
  "team.year": "price_team_year",
};

function ctx(on: Partial<PricingSwitches> = {}, config: PricingConfig = CONFIG, priceIds: Record<string, string> = PRICES): PricingContext {
  return { switches: { ...OFF, ...on }, config, priceIds };
}

describe("every option off: the checkout is exactly as before issue 379", () => {
  it("no body buys priceIds.default, with no promotion box", () => {
    expect(choosePrice({}, "GB", ctx())).toMatchObject({ ok: true, priceId: "price_default", key: "default" });
    expect(checkoutPricingParams(ctx())).toEqual({});
    expect(checkoutPlans(ctx())).toEqual([{ label: "Subscribe", body: null }]);
  });

  it("asking for a tier or the yearly price is refused with 404 (OFF is enforced at the API)", () => {
    expect(choosePrice({ tier: "solo" }, null, ctx())).toMatchObject({ ok: false, status: 404 });
    expect(choosePrice({ interval: "year" }, null, ctx())).toMatchObject({ ok: false, status: 404 });
    expect(choosePrice({ interval: "monthly" }, null, ctx())).toMatchObject({ ok: false, status: 400 });
  });

  it("no tier applies and no region is read", () => {
    expect(tierForPriceId("price_team", ctx())).toBeNull();
    expect(topTier(ctx())).toBeNull();
    expect(regionFor("IN", ctx())).toBeNull();
  });
});

describe("yearly", () => {
  it("ON: the yearly price of the one price, and a second button", () => {
    const c = ctx({ yearly: true });
    expect(choosePrice({ interval: "year" }, null, c)).toMatchObject({ ok: true, priceId: "price_default_year", interval: "year" });
    expect(choosePrice({ interval: "month" }, null, c)).toMatchObject({ ok: true, priceId: "price_default" });
    expect(checkoutPlans(c).map((p) => p.label)).toEqual(["Subscribe", "Subscribe yearly"]);
  });

  it("ON but the app has no yearly price: refused, never another price", () => {
    const c = ctx({ yearly: true }, CONFIG, { default: "price_default" });
    expect(choosePrice({ interval: "year" }, null, c)).toMatchObject({ ok: false, status: 404 });
    expect(missingPrices(c)).toEqual(["default.year"]);
  });
});

describe("promotion codes", () => {
  it("ON: Stripe's code box; OFF: nothing", () => {
    expect(checkoutPricingParams(ctx({ promotionCodes: true }))).toEqual({ allow_promotion_codes: true });
    expect(checkoutPricingParams(ctx({ promotionCodes: false }))).toEqual({});
  });
});

describe("tiers", () => {
  const c = ctx({ tiers: true, yearly: true });

  it("ON: a checkout names its tier, and gets that tier's price", () => {
    expect(choosePrice({ tier: "team" }, null, c)).toMatchObject({ ok: true, priceId: "price_team", tier: "team" });
    expect(choosePrice({ tier: "team", interval: "year" }, null, c)).toMatchObject({ ok: true, priceId: "price_team_year" });
    expect(choosePrice({}, null, c)).toMatchObject({ ok: false, status: 400 });
    expect(choosePrice({ tier: "gold" }, null, c)).toMatchObject({ ok: false, status: 404 });
    expect(choosePrice({ tier: "constructor" }, null, c)).toMatchObject({ ok: false, status: 404 });
  });

  it("a subscription's price gives its tier; an unknown price the lowest tier (or defaultTier)", () => {
    expect(tierForPriceId("price_team_year", c)).toBe("team");
    expect(tierForPriceId("price_solo_lower", c)).toBe("solo");
    expect(tierForPriceId("price_default", c)).toBe("solo");
    expect(tierForPriceId(null, ctx({ tiers: true }, { ...CONFIG, defaultTier: "team" }))).toBe("team");
    expect(topTier(c)).toBe("team");
  });

  it("upgrade and downgrade are read from the ranks", () => {
    expect(planChange("solo", "team", c)).toBe("upgrade");
    expect(planChange("team", "solo", c)).toBe("downgrade");
    expect(planChange("team", "team", c)).toBe("same");
  });

  it("one button per tier and interval, cheapest first", () => {
    expect(checkoutPlans(c)).toEqual([
      { label: "Subscribe: Solo", body: { tier: "solo", interval: "month" } },
      { label: "Subscribe yearly: Solo", body: { tier: "solo", interval: "year" } },
      { label: "Subscribe: Team", body: { tier: "team", interval: "month" } },
      { label: "Subscribe yearly: Team", body: { tier: "team", interval: "year" } },
    ]);
  });

  it("every tier needs its prices", () => {
    expect(missingPrices(c)).toEqual([]);
    expect(missingPrices(ctx({ tiers: true, yearly: true }, CONFIG, { default: "x", solo: "y" }))).toEqual([
      "solo.year",
      "team",
      "team.year",
    ]);
  });
});

describe("regional (purchasing-power) prices", () => {
  const c = ctx({ tiers: true, regionalPricing: true });

  it("ON: a country in a region pays the region's price; a missing regional price falls back", () => {
    expect(regionFor("in", c)).toBe("lower");
    expect(choosePrice({ tier: "solo" }, "IN", c)).toMatchObject({ ok: true, priceId: "price_solo_lower", region: "lower" });
    expect(choosePrice({ tier: "team" }, "IN", c)).toMatchObject({ ok: true, priceId: "price_team", region: null });
    expect(choosePrice({ tier: "solo" }, "GB", c)).toMatchObject({ ok: true, priceId: "price_solo", region: null });
    expect(choosePrice({ tier: "solo" }, null, c)).toMatchObject({ ok: true, priceId: "price_solo" });
  });

  it("OFF: the country is never read", () => {
    expect(choosePrice({ tier: "solo" }, "IN", ctx({ tiers: true }))).toMatchObject({ priceId: "price_solo" });
  });
});

describe("pricingProblems", () => {
  it("a consistent config has none", () => {
    expect(pricingProblems(ctx(), ["report.generated"])).toEqual([]);
  });

  it("names each mistake", () => {
    const bad: PricingConfig = {
      tiers: {
        default: { label: "D", rank: 1, capabilities: ["teleport" as never], limits: { "x.y": { max: -1, per: "week" as never } }, includedCredits: 1.5 },
        b: { label: "B", rank: 1, capabilities: [], limits: {}, includedCredits: 0 },
      },
      defaultTier: "gold",
      creditCosts: { "report.generated": 0 },
      creditPeriod: "month",
      regions: { lower: ["IN", "india"], other: ["IN"] },
      meters: {},
      creditPacks: {},
    };
    const problems = pricingProblems(ctx({}, bad), ["report.generated"]);
    for (const part of ['tier "default"', '"teleport" is not a capability', '"x.y" is not a billable action', "whole number from 0", "per day or per month", "includedCredits", "another tier has rank 1", 'defaultTier "gold"', "whole number of credits", '"india"', "country IN is in two regions"]) {
      expect(problems.join("\n")).toContain(part);
    }
  });

  it("priceKey names the priceIds entries", () => {
    expect(priceKey("default", "month", null)).toBe("default");
    expect(priceKey("solo", "year", "lower")).toBe("solo.year.lower");
  });
});


describe("the plan card's change-plan button (upgrade and downgrade)", () => {
  const subscribed = describePlan({ status: "active", trialEndsAt: null, stripeCustomerId: "cus_1" });

  it("tiers ON: a subscribed account gets Change plan beside Manage billing", () => {
    expect(withChangePlan(subscribed, true).actions).toEqual(["portal", "change_plan"]);
  });

  it("tiers OFF, or not yet subscribed: unchanged", () => {
    expect(withChangePlan(subscribed, false)).toEqual(subscribed);
    const trial = describePlan(null);
    expect(withChangePlan(trial, true)).toEqual(trial);
  });
});
