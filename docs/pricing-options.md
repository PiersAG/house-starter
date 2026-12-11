# Pricing options (app-business-core issue 379)

Every app can offer these options. Each is a switch in `config/pricing.ts`, **off in the
template**, tested on and off (CI `pricing-matrix`, `tests/unit/pricing-*.test.ts`). The
template sets no price, tier, offer or package: those are chosen per app with the CEO in
Iterate (CEO ruling, 11 Dec 2026). The expected first choice for a service-business app is
the 8 Nov 2026 structure: one price plus a yearly option at 10 times the monthly price,
promotion codes on, tiers only once the app has 20 or more paying customers
(app-business-core `wiki/reports/2026-11-pricing-and-packaging-research.md`).

| Option | Switch | What it does when on | What it needs |
|---|---|---|---|
| Yearly price | `yearly` | A "Subscribe yearly" button; checkout body `{"interval":"year"}` buys `priceIds["default.year"]` (or `"<tier>.year"`). | A yearly price on the app's Stripe product, its id in `config/billing.ts` `priceIds`. |
| Promotion codes | `promotionCodes` | Stripe's own code box on its payment page (`allow_promotion_codes`). | Codes made in the app's Stripe dashboard (Product catalogue → Coupons). |
| Tiers | `tiers` | Named plans. A tier is a set of capability flags with its own usage limits; one subscribe button per tier; checkout body `{"tier":"<key>"}`; "Change plan" for subscribers. | `pricingConfig.tiers`; a price per tier (`priceIds["<tier>"]`); the app's Stripe customer portal set to allow switching between those prices (below). |
| Usage limits per tier | part of `tiers` | At most N of a billable action per day or month per tier (`tiers.<key>.limits`), counted from the billable-event table; over the limit, the action's route answers 429 with a plain message. | The action listed in `config/billable-actions.ts`; the route calls `usageRefusal()` first and `recordBillableEvent()` on success. |
| Credits | `credits` | Each tier includes credits a period (`includedCredits`); each action costs `creditCosts[action]`; the balance is the allowance less the period's events at their cost. | The same two calls as usage limits. |
| Regional prices | `regionalPricing` | A country in `pricingConfig.regions` pays `priceIds["<base>.<region>"]`, read from Vercel's `x-vercel-ip-country` header; a missing regional price falls back to the standard one. | Regional prices on the Stripe product, their ids in `priceIds`. |

Switched off, an option is not there: a checkout naming a tier or the yearly price answers
404, the change-plan page answers 404, and no limit or credit is counted.

## Price ids

All price ids stay in `config/billing.ts` `priceIds` (the money path), keyed
`default`, `default.year`, `<tier>`, `<tier>.year`, and any of these with `.<region>` after
it. `tests/unit/pricing-config.test.ts` fails an app whose switched-on options lack a price
(`missingPrices()`), and `pricingProblems()` names every inconsistency in `config/pricing.ts`.
The browser never sends a price id: the checkout picks it (`lib/pricing/options.ts`
`choosePrice`).

## Upgrade and downgrade

"Change plan" opens Stripe's own change-plan page for the account's subscription (the
customer portal's `subscription_update` flow). Stripe works out the part-month difference;
the webhook stores the new price, and the account's tier follows it at once. In the app's
Stripe dashboard: Settings → Billing → Customer portal → Subscriptions → "Customers can
switch plans", and add each tier's prices. An account with a live grant (owner, tester,
comp) counts as the top tier.

## Using it in an app's code

```ts
import { tierRefusal, usageRefusal } from "@/lib/pricing/entitlements";
import { recordBillableEvent } from "@/lib/usage/billable-events";

const refused =
  (await tierRefusal(catalogDb, userId, "payments")) ??
  (await usageRefusal(catalogDb, userId, "report.generated"));
if (refused) return refused;
// ... do the action ...
await recordBillableEvent(catalogDb, { userId, action: "report.generated", eventId: requestKey });
```

## Not in this template yet

Reporting usage to Stripe's metered billing (Stripe meters) and buying credit top-ups need
new Stripe permissions and webhook handling in `lib/billing/`, which the factory's safety
gate locks; they come in their own change (app-business-core issue 379).
