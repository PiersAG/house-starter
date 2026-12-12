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
| Regional prices | `regionalPricing` | A country in `pricingConfig.regions` pays `priceIds["<base>.<region>"]`, read from Vercel's `x-vercel-ip-country` header; a missing regional price falls back to the standard one. | Regional prices on the Stripe product, their ids in `priceIds`. **Local currency (#522):** a region's price is its own Stripe price, so it may be in that region's currency (a `us` region's price in US dollars): the checkout then charges in that currency, proven on real Stripe test mode by `tests/integration/pricing-checkout.test.ts`. Choosing which regions get which currency and amount is the CEO's, per app. Vercel hosting: Vercel sets that header itself; elsewhere a visitor could send it. |
| Metered usage | `meteredUsage` | Each action listed in `pricingConfig.meters` is reported to a Stripe meter through the background queue, once per event, and the subscription carries a usage price beside the plan's (`priceIds["metered"]`, and `"metered.year"` with yearly on). Stripe charges for what was used at the end of each period. | A meter per action in the app's Stripe dashboard (Billing → Meters), made with Stripe's default payload keys (`stripe_customer_id`, `value`); a metered price on that meter; the background queue on (`config/jobs.ts`); the restricted key's Meter Events permission (`docs/per-app-stripe-account.md`). |
| Credit top-ups | `creditTopUps` (needs `credits`) | A customer buys a pack of credits (`pricingConfig.creditPacks`) with a one-off payment (`POST /api/billing/credits`, body `{"pack":"<key>"}`); the webhook adds the credits once Stripe says it is paid, with a receipt. Bought credits are kept until spent: an action first spends the period's included credits, then bought ones. | A one-off price per pack (`priceIds["credits.<pack>"]`); the webhook endpoint's `checkout.session.async_payment_succeeded` event. |

Switched off, an option is not there: a checkout naming a tier or the yearly price answers
404, the change-plan page answers 404, buying credits answers 404, no limit or credit is
counted and nothing is reported to Stripe.

With tiers on, an account with no live subscription (none at all, or one that is cancelled,
unpaid or expired) counts as `defaultTier`, or the lowest tier: it keeps no paid tier's
capabilities. Whether it may use the app at all is the paid gate's decision
(`gatedRoutePrefixes` in `config/billing.ts`), so routes a tier limits should also be gated.

## Price ids

All price ids stay in `config/billing.ts` `priceIds` (the money path), keyed
`default`, `default.year`, `<tier>`, `<tier>.year`, and any of these with `.<region>` after
it; `metered` and `metered.year` (metered usage); `credits.<pack>` (credit top-ups). `tests/unit/pricing-config.test.ts` fails an app whose switched-on options lack a price
(`missingPrices()`), and `pricingProblems()` names every inconsistency in `config/pricing.ts`.
The browser never sends a price id: the checkout picks it (`lib/pricing/options.ts`
`choosePrice`).

## Upgrade and downgrade

"Change plan" opens Stripe's own change-plan page for the account's subscription (the
customer portal's `subscription_update` flow). Stripe works out the part-month difference;
the webhook stores the new price, and the account's tier follows it at once. A first
subscription's tier applies at once too: the checkout writes the price it sold on the
session, and the webhook stores it when the checkout completes (or when Stripe reports the
subscription created, whichever comes first). In the app's
Stripe dashboard: Settings → Billing → Customer portal → Subscriptions → "Customers can
switch plans", and add each tier's prices. An account with a live grant (owner, tester,
comp) counts as the top tier.

## Using it in an app's code

```ts
import { tierRefusal, usageRefusal } from "@/lib/pricing/entitlements";
import { recordUsage } from "@/lib/pricing/usage";

const refused =
  (await tierRefusal(catalogDb, userId, "payments")) ??
  (await usageRefusal(catalogDb, userId, "report.generated"));
if (refused) return refused;
// ... do the action ...
await recordUsage(catalogDb, { userId, action: "report.generated", eventId: requestKey });
```

`recordUsage` records the billable event, spends bought credits for any cost past the
period's included credits, and reports the action to Stripe's meter when metered usage is
on, each once per `eventId`. App code never calls `recordBillableEvent` directly
(`tests/unit/pricing-topups.test.ts` refuses it), so no action is counted without being
charged for.

A "Buy credits" button: `creditPackOffers()` (`lib/pricing/options.ts`) lists the packs on
sale; the button posts `{"pack":"<key>"}` to `/api/billing/credits` with the session's
request token (`x-csrf-token`) and a request key made once per button (`idempotency-key`,
as `app/reactivate/ReactivateActions.tsx` does), then sends the browser to the `url` it
answers with. `creditBalance()` gives the included, bought and left credits to show.
