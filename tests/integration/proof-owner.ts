// The test owner the client payments proof takes a payment on (app-business-core #401,
// AUTO-401-FIX7). Made by the proof itself, through the API, on the Stripe account the
// template's test key belongs to, in test mode only — never by hand.
//
// Why: the owner's account the app makes (lib/payments/account-params.ts) has Stripe's
// full dashboard, so only the owner can fill in its sign-up, on Stripe's own pages; the
// platform cannot, and Stripe's dashboard offers the platform no way to finish it
// (land AUTO-401-FIX6 stopped at owner_ready: …iau5CU still listed every sign-up item as
// "from user", house-starter run 48765646084). So the proof's owner is an account the
// platform runs (no Stripe dashboard), whose details the platform may enter: filled here
// with Stripe's test values, it is ready at once. The app's own account request is still
// made, read back, given its sign-up link and deleted on every run (client-payments.test.ts),
// and the payment path the proof then walks — price and payment page on the owner's
// account, a direct card payment there, the app's handler settling it from Stripe's
// balance entry — is the same for either kind of account. One difference: Stripe lets
// the platform run an account only if the platform pays its processing fees (PR #190's
// runs: "When losses_collector is application, the Connect application must also control
// fees"; platform pricing, "application_custom", refuses direct charges for a new
// platform), so this owner's balance entry shows a fee of 0. A real owner's non-zero fee
// is seen at the K9Coach rebuild (app-business-core #846), where a real owner signs up.
//
// One owner is kept and reused (found by its metadata); a new one is made only when none
// is ready, and a new one that does not become ready is deleted again after its reasons
// are printed, so failed runs leave nothing behind.

import Stripe from "stripe";

export const PROOF_OWNER_MARK = "house_starter_proof_owner";
// The mark's value: platform-run, the platform paying its fees (the first one, …9Crz4Q,
// made by PR #190's first run).
const PROOF_OWNER_KIND = "1";

// Stripe's check of the test values took under 3s once and over 60s once (PR #190's runs).
const READY_WAIT_MS = 180_000;
const POLL_MS = 3_000;

const ready = (a: Stripe.Account) => a.charges_enabled && a.payouts_enabled;

/**
 * Stripe's fee record for a payment, read with `read` until it is there (Stripe may write
 * a connected account's balance entry a moment after the payment), for at most 30s.
 */
export async function waitForBreakdown<T>(read: () => Promise<T | null>): Promise<{ breakdown: T | null; waitedMs: number }> {
  const start = Date.now();
  for (;;) {
    const breakdown = await read();
    const waitedMs = Date.now() - start;
    if (breakdown || waitedMs > 30_000) return { breakdown, waitedMs };
    await new Promise((r) => setTimeout(r, 1_000));
  }
}

/** What Stripe still asks for on one account, in its own words, for a failure message. */
export async function stillDue(raw: Stripe, id: string): Promise<string> {
  const v2 = await raw.v2.core.accounts.retrieve(id, { include: ["requirements"] });
  const items = (v2.requirements?.entries ?? []).map((e) => `${e.description} (from ${e.awaiting_action_from})`);
  return items.length ? items.join("; ") : "nothing listed";
}

/**
 * The proof's test owner, ready to take payments: the kept one when it is ready, else a
 * new one made with Stripe's test values. Throws, naming what Stripe still asks for, when
 * a new one is not ready within three minutes.
 */
export async function ensureProofOwner(raw: Stripe, log: (line: string) => void): Promise<Stripe.Account> {
  const kept = (await raw.accounts.list({ limit: 100 })).data.find(
    (a) => a.metadata?.[PROOF_OWNER_MARK] === PROOF_OWNER_KIND && ready(a),
  );
  if (kept) {
    log(`test owner for the proof ready (…${kept.id.slice(-6)}, kept from an earlier run)`);
    return kept;
  }

  const made = await raw.v2.core.accounts.create({
    display_name: "House-starter proof owner",
    contact_email: "proof-owner@example.com",
    dashboard: "none",
    identity: {
      country: "GB",
      entity_type: "individual",
      individual: {
        given_name: "Proof",
        surname: "Owner",
        email: "proof-owner@example.com",
        phone: "+440000000000",
        // Stripe's test values: this birth date and address line verify at once.
        date_of_birth: { day: 1, month: 1, year: 1901 },
        address: { line1: "address_full_match", city: "London", postal_code: "EC1A 1AA", country: "GB" },
      },
      attestations: { terms_of_service: { account: { date: new Date().toISOString(), ip: "8.8.8.8" } } },
    },
    configuration: {
      merchant: {
        capabilities: { card_payments: { requested: true } },
        mcc: "7299",
        support: { phone: "+440000000000" },
      },
    },
    defaults: {
      currency: "gbp",
      profile: { business_url: "https://accessible.stripe.com", product_description: "Test owner for the client payments proof" },
      // The only kind of platform-run account Stripe accepts direct charges on (see above).
      responsibilities: { fees_collector: "application", losses_collector: "application" },
    },
    metadata: { [PROOF_OWNER_MARK]: PROOF_OWNER_KIND },
  });

  let ok = false;
  try {
    // Stripe's test bank account for the UK (sort code 108800, account 00012345).
    await raw.accounts.createExternalAccount(made.id, {
      external_account: {
        object: "bank_account",
        country: "GB",
        currency: "gbp",
        routing_number: "108800",
        account_number: "00012345",
        account_holder_name: "Proof Owner",
        account_holder_type: "individual",
      },
    });
    const until = Date.now() + READY_WAIT_MS;
    for (;;) {
      const a = await raw.accounts.retrieve(made.id);
      if (ready(a)) {
        ok = true;
        log(`test owner for the proof ready (…${a.id.slice(-6)}, made now with Stripe's test values)`);
        return a;
      }
      if (Date.now() > until) {
        throw new Error(
          `The proof's test owner …${made.id.slice(-6)} was made with Stripe's test values but is not ready after ` +
            `${READY_WAIT_MS / 1000}s (charges ${a.charges_enabled ? "on" : "off"}, payouts ${a.payouts_enabled ? "on" : "off"}, ` +
            `Stripe's reason: ${a.requirements?.disabled_reason ?? "none"}). Stripe still asks for: ${await stillDue(raw, made.id)}`,
        );
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  } finally {
    if (!ok) await raw.accounts.del(made.id);
  }
}
