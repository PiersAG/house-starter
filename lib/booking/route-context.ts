// What booking's routes pass to its services (app-business-core issue 371): the real databases,
// client payments' Stripe calls, booking's own refund call, the app's mail path and the error
// log. The owner's routes find the owner with client payments' ownerContext (the capability,
// the session and the workspace from the session — the same check, not a second copy).

import "server-only";

import { NextResponse } from "next/server";
import { catalogDb } from "@/lib/catalog";
import { getSetting } from "@/lib/settings/resolver";
import { isCapabilityEnabled } from "@/lib/capabilities/flags";
import { billingConfig } from "@/config/billing";
import { getAppName } from "@/lib/branding";
import { stripeCalls } from "@/lib/payments/stripe-calls";
import { checkoutMethods } from "@/lib/payments/methods";
import { bookingStripeCalls } from "@/lib/booking/stripe-calls";
import { appBookingMail } from "@/lib/booking/notify";
import { BookingRefusal, type BookingDeps } from "@/lib/booking/types";
import { recordError } from "@/lib/observability/error-log";
import { serviceFailure } from "@/lib/observability/service-failure";
import type { AppDatabase } from "@/lib/users";

export { ownerContext } from "@/lib/payments/route-context";

/** A booking id in an address: the database's own UUIDs. */
export const BOOKING_ID = /^[0-9a-f-]{36}$/;

export async function bookingDeps(tenantId: string, tenant: AppDatabase, origin: string, route: string, method: string): Promise<BookingDeps> {
  return {
    catalog: catalogDb,
    tenant,
    tenantId,
    origin,
    appName: await getAppName(),
    appId: billingConfig.appId,
    payments: stripeCalls,
    stripe: bookingStripeCalls,
    mail: appBookingMail,
    paymentMethods: async () =>
      isCapabilityEnabled("payments") ? checkoutMethods(await getSetting({ tenant, catalog: catalogDb }, "billing.payment_methods")) : ["card"],
    report: async (message, context) => {
      await recordError({ message, route, method, context });
    },
  };
}

/** A plain refusal, or anything else logged under a support reference (never its text). */
export async function bookingFailure(err: unknown, route: string, message: string): Promise<Response> {
  if (err instanceof BookingRefusal) return NextResponse.json({ error: err.message }, { status: err.status });
  return serviceFailure(err, { route, message });
}

/** A JSON body as a plain object (an empty object for anything else). */
export async function jsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await request.json();
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return null;
  }
}
