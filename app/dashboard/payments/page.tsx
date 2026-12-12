// The owner's payments page (app-business-core issue 401; billing-gap-fill-spec W2.2, WP4):
// the payout account's state with the one thing to do next, the form that raises a
// payment request (switched off until the account is active), and the payments-due
// board — each unpaid request GREEN, AMBER or RED by the two registry lines
// (billing.overdue_display_days, billing.due_soon_days), each paid one with Stripe's fee.
//
// Behind the `payments` capability: with it off the edge middleware answers 404 here
// (lib/capabilities/routes.ts), and the page repeats the check.

import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { csrfTokenFor } from "@/lib/csrf";
import { isCapabilityEnabled } from "@/lib/capabilities/flags";
import { getTenantDb, requireTenantId } from "@/lib/tenant-context";
import { getSetting } from "@/lib/settings/resolver";
import { accountState } from "@/lib/payments/service";
import { listRequests } from "@/lib/payments/requests";
import { STATE_COPY } from "@/lib/payments/account-state";
import { ageDays, band, BAND_LABEL, sortForBoard, type Band } from "@/lib/payments/board";
import { formatMoney } from "@/lib/locale/format";
import { requestLocaleContext } from "@/lib/locale/resolve";
import { PaymentsControls } from "./PaymentsControls";
import { BoardDto } from "./dto";

export const metadata = { title: "Payments" };

// The template's theme tokens only (no fixed colours): red is the destructive colour,
// amber the primary accent, green the plain text colour. The words beside each
// (BAND_LABEL) carry the meaning, so colour is never the only signal (WCAG 1.4.1).
const BAND_STYLE: Record<Band, string> = {
  green: "border-border text-text-primary",
  amber: "border-primary text-primary",
  red: "border-destructive text-destructive",
  paid: "border-border text-text-secondary",
};

export default async function PaymentsPage() {
  if (!isCapabilityEnabled("payments")) notFound();
  const session = await auth();
  if (!session?.user) redirect("/login");
  const csrfToken = csrfTokenFor(session) ?? "";
  const tenantId = await requireTenantId();
  const tenant = await getTenantDb();
  const stores = { tenant, catalog: catalogDb };

  const state = await accountState(catalogDb, tenantId);
  const thresholds = {
    overdueDays: await getSetting<number>(stores, "billing.overdue_display_days"),
    dueSoonDays: await getSetting<number>(stores, "billing.due_soon_days"),
  };
  const linksOn = (await getSetting<boolean>(stores, "billing.payment_requests_enabled")) === true;
  const currency = await getSetting<string>(stores, "billing.currency");
  const now = new Date();
  // Amounts in the owner's own region's way of writing money (issue 522).
  const reader = await requestLocaleContext(catalogDb, session.user.id);

  const board = sortForBoard(await listRequests(tenant), now, thresholds).map((r) => {
    const b = band({ status: r.status, createdAt: r.createdAt }, now, thresholds);
    return {
      id: r.id,
      client: r.clientName,
      description: r.description,
      amount: formatMoney(r.amount, r.currency, reader),
      repeats: r.recurringInterval,
      age: ageDays(r.createdAt, now),
      band: b,
      bandLabel: BAND_LABEL[b],
      bandStyle: BAND_STYLE[b],
      fee: r.fee != null ? formatMoney(r.fee, r.currency, reader) : null,
      net: r.net != null ? formatMoney(r.net, r.currency, reader) : null,
      linkable: r.status === "due" && r.stripePriceId != null && linksOn,
    };
  });
  const copy = STATE_COPY[state];

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col p-4 sm:p-6">
      <header className="border-b border-border pb-4">
        <h1 className="text-xl font-semibold text-text-primary">Payments</h1>
        <p className="mt-1 text-sm text-text-secondary">
          Ask your clients for payment and see who has paid. Clients pay you directly through Stripe;
          nothing is sent or chased automatically.
        </p>
      </header>

      <section aria-labelledby="payout-account" className="mt-6 rounded-md border border-border p-4">
        <h2 id="payout-account" className="text-base font-semibold text-text-primary">
          {copy.title}
        </h2>
        <p className="mt-1 text-sm text-text-secondary">{copy.body}</p>
      </section>

      <PaymentsControls
        csrfToken={csrfToken}
        state={state}
        action={copy.action}
        currency={currency}
        board={BoardDto.from({ rows: board })}
        thresholds={thresholds}
      />
    </main>
  );
}
