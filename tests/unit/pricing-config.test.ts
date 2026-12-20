// The app's own config/pricing.ts (app-business-core issue 379). Read in whatever
// posture the CI pricing-matrix job leaves it, and in every app built from the template.

import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { billingConfig } from "@/config/billing";
import { pricingConfig, pricingSwitches } from "@/config/pricing";
import { missingPrices, pricingProblems } from "@/lib/pricing/options";

const TEMPLATE = billingConfig.priceIds.default === "price_stub_replace_me";

describe("config/pricing.ts", () => {
  it("is consistent (every tier, limit, credit cost and region names something real)", () => {
    expect(pricingProblems()).toEqual([]);
  });

  it("the template sets no price, tier, offer or package (CEO ruling, 11 Dec 2026)", () => {
    if (TEMPLATE) {
      expect(pricingConfig.tiers).toEqual({});
      expect(pricingConfig.creditCosts).toEqual({});
      expect(pricingConfig.regions).toEqual({});
      expect(pricingConfig.defaultTier).toBeNull();
      expect(Object.keys(billingConfig.priceIds)).toEqual(["default"]);
    }
  });

  it("in a built app, every switched-on option has its prices in config/billing.ts", () => {
    // Asked of the app's own switches. The pricing-matrix job flips them in a checkout it
    // throws away, where a price the app never chose is rightly missing (K9Coach, 20 Dec 2026).
    const asCommitted = spawnSync("git", ["diff", "--quiet", "HEAD", "--", "config/pricing.ts"]).status === 0;
    if (!TEMPLATE && asCommitted) expect(missingPrices()).toEqual([]);
  });

  it("every switch is a plain true or false in the file, so the matrix can flip it", () => {
    const src = readFileSync("config/pricing.ts", "utf8");
    for (const key of Object.keys(pricingSwitches)) {
      expect(src).toMatch(new RegExp(`\\n\\s*${key}\\s*:\\s*(true|false)\\s*,`));
    }
    expect(Object.keys(pricingSwitches).sort()).toEqual(["creditTopUps", "credits", "meteredUsage", "promotionCodes", "regionalPricing", "tiers", "yearly"]);
  });

  it("the checkout never takes a price id from the browser", () => {
    const src = readFileSync("app/api/billing/checkout/route.ts", "utf8");
    expect(src).toContain("choosePrice(choice, request.headers.get(\"x-vercel-ip-country\"))");
    expect(src).toContain("...checkoutPricingParams(),");
    expect(src).not.toMatch(/priceId\s*=\s*choice/);
  });
});
