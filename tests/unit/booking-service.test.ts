// @vitest-environment node
//
// Booking end to end against real local databases and a simulated Stripe (app-business-core
// issue 371; booking spec B1–B6, C1–C3, D1–D5, E2, E3, R2, R3; acceptance 1–6 in their
// simulated form — the live runs are the proof's). The owner sets up services and rules; clients
// book through their private link; payment notices go through client payments' own Connect
// handler, which confirms the booking. Booking and client payments are switched on for this file
// only (the template ships them off); the off state is held by booking-both-states.test.ts.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import type { AppDatabase } from "@/lib/users";
import { enabledCapabilities } from "@/config/capabilities";
import { jobsConfig } from "@/config/jobs";
import { tenantMeta, users } from "@/lib/schema";
import { setClientValue, setOwnerValue } from "@/lib/settings/values";
import { recordNewAccount, saveAccountFlags } from "@/lib/payments/accounts";
import { getRequest } from "@/lib/payments/requests";
import { handleConnectEvent, type ConnectEvent } from "@/lib/payments/webhook";
import { getBooking, listServices } from "@/lib/booking/store";
import { manualBooking, ownerAct, setup } from "@/lib/booking/owner";
import { SLOT_TAKEN, clientBook, clientCancel, clientPay, clientReschedule, clientView, openClientLink, publicStart } from "@/lib/booking/client";
import { bookingPaid } from "@/lib/booking/payment";
import { BookingRefusal, type BookingDeps, type BookingMail } from "@/lib/booking/types";
import { calendarFeed } from "@/lib/booking/ics";
import type { BookingEmailData } from "@/lib/email/templates/booking";
import { FakeStripe } from "./payments-fake-stripe";

// A payment that lands between a cancel's read and its write: the hook runs just before the next
// cancelling status change, once (review of PR #199, must-fix).
const race = vi.hoisted(() => ({ beforeCancel: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/booking/store", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/booking/store")>();
  return {
    ...real,
    transition: async (...args: Parameters<typeof real.transition>) => {
      const hook = args[3].status === "cancelled" ? race.beforeCancel : null;
      if (hook) {
        race.beforeCancel = null;
        await hook();
      }
      return real.transition(...args);
    },
  };
});

const ORIGIN = "https://app.example.com";
const ZONE = "Europe/London";
const H = 3_600_000;
const START = Date.parse("2027-03-15T08:00:00Z"); // a Monday
const NEXT_MONDAY_9 = Date.parse("2027-03-22T09:00:00Z");
const ACTIVE = { chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true, disabledReason: null };

let catalog: AppDatabase;
let tenant: AppDatabase;
let stripe: FakeStripe;
let refunds: { account: string; pi: string; booking: string }[];
let failRefund: boolean;
let mail: { to: string; who: "client" | "owner"; data: BookingEmailData }[];
let reminders: { bookingId: string; delaySeconds: number }[];
let reports: string[];
let now: number;
const was = { booking: enabledCapabilities.booking, payments: enabledCapabilities.payments };

async function db(role: "catalog" | "tenant"): Promise<AppDatabase> {
  const client = createMigrationDatabase(":memory:");
  await runMigrations(client, { role });
  return drizzle(client) as AppDatabase;
}

const fakeMail: BookingMail = {
  async toClient(to, data) {
    mail.push({ to, who: "client", data });
  },
  async toOwner(to, data) {
    mail.push({ to, who: "owner", data });
  },
  async reminder({ bookingId, delaySeconds }) {
    reminders.push({ bookingId, delaySeconds });
  },
};

function deps(): BookingDeps {
  return {
    catalog,
    tenant,
    tenantId: "t_a",
    origin: ORIGIN,
    appName: "Test App",
    appId: "app_test",
    payments: stripe,
    stripe: {
      async refund(account, pi, meta) {
        if (failRefund) throw new Error("simulated refund failure");
        refunds.push({ account, pi, booking: meta.booking_id });
        return { id: `re_${refunds.length}` };
      },
    },
    mail: fakeMail,
    paymentMethods: async () => ["card"],
    report: async (m) => void reports.push(m),
    now: () => now,
  };
}

let services: Record<string, string>;
let clientToken: string;

beforeAll(() => {
  enabledCapabilities.booking = true;
  enabledCapabilities.payments = true;
});
afterAll(() => {
  enabledCapabilities.booking = was.booking;
  enabledCapabilities.payments = was.payments;
});

beforeEach(async () => {
  catalog = await db("catalog");
  tenant = await db("tenant");
  stripe = new FakeStripe();
  refunds = [];
  failRefund = false;
  mail = [];
  reminders = [];
  reports = [];
  now = START;
  race.beforeCancel = null;
  await catalog.insert(users).values({ id: "u_a", email: "owner@example.com", passwordHash: "x", tenantId: "t_a" }).run();
  await tenant.insert(tenantMeta).values({ id: "m_a", tenantId: "t_a", label: "Sam's Dog Training" }).run();
  await recordNewAccount(catalog, "t_a", "acct_owner");
  await saveAccountFlags(catalog, "acct_owner", ACTIVE);
  const d = deps();
  await setup(d, "add_service", { name: "Session", duration: "60", price: "40.00" }, ZONE);
  await setup(d, "add_service", { name: "Free chat", duration: "60" }, ZONE);
  await setup(d, "add_service", { name: "Class", duration: "60", price: "10.00", capacity: "2" }, ZONE);
  services = Object.fromEntries((await listServices(tenant)).map((s) => [s.name, s.id]));
  // Monday 09:00–12:00 book straight away at the premises; Thursday 10:00–12:00 ask first, at the client's.
  await setup(d, "add_rule", { weekday: "1", start: "09:00", end: "12:00", mode: "self_serve", locationType: "fixed", locationDetail: "The barn" }, ZONE);
  await setup(d, "add_rule", { weekday: "4", start: "10:00", end: "12:00", mode: "request_only", locationType: "client_premises" }, ZONE);
  const { link } = await setup(d, "add_client", { name: "Alex O'Neill", email: "alex@example.com" }, ZONE);
  clientToken = link!.split("/api/bookings/c/")[1];
});

async function client(token = clientToken) {
  const opened = await openClientLink(catalog, async () => tenant, token);
  if (!opened) throw new Error("the client link did not open");
  return opened.client;
}

async function newClient(name: string): Promise<string> {
  const { link } = await setup(deps(), "add_client", { name, email: `${name.toLowerCase()}@example.com` }, ZONE);
  return link!.split("/api/bookings/c/")[1];
}

const book = async (token: string, service: string, starts: number, address?: string) =>
  clientBook(deps(), await client(token), { serviceId: services[service], starts: String(starts), address, timeZone: ZONE, returnPath: "/api/bookings/c/x" });

/** Stripe's notice that the booking's current payment page was paid. */
async function pay(bookingId: string, eventId = `evt_${bookingId}`) {
  const b = (await getBooking(tenant, bookingId))!;
  const req = (await getRequest(tenant, b.paymentRequestId!))!;
  const event: ConnectEvent = {
    id: eventId,
    type: "checkout.session.completed",
    account: "acct_owner",
    created: Math.floor(now / 1000),
    data: { object: { id: req.checkoutSessionId, payment_status: "paid", payment_intent: `pi_${bookingId}`, metadata: { app_id: "app_test", tenant_id: "t_a", request_id: req.id } } },
  };
  return handleConnectEvent(
    { catalog, openTenant: async () => tenant, stripe, report: async (m) => void reports.push(m), onPaid: (_t, _db, paid) => bookingPaid(deps(), paid) },
    event,
  );
}

async function onlyBooking(): Promise<string> {
  const view = await clientView(deps(), await client(), null, now);
  return view.bookings[0].id;
}

describe("self-serve booking (B1–B5, D1, D5, acceptance 1–3)", () => {
  it("B1: the client sees the owner's free times, with notice, bookings and time off already left out", async () => {
    const first = async () =>
      (await clientView(deps(), await client(), services.Session, now)).slots.map((s) => new Date(s.starts).toISOString());
    // Monday 15th's morning is inside the 12-hour notice; Thursday's ask-first window comes next.
    expect(await first()).toEqual(["2027-03-18T10:00:00.000Z", "2027-03-18T11:00:00.000Z"]);
    await manualBooking(deps(), { clientId: (await client()).id, serviceId: services.Session, date: "2027-03-18", time: "10:00" }, ZONE);
    expect(await first()).toEqual(["2027-03-18T11:00:00.000Z"]);
  });

  it("B2–B4: a paid slot is held, paid on Stripe's page (closing with the hold) and confirmed by the notice", async () => {
    const out = await book(clientToken, "Session", NEXT_MONDAY_9);
    expect(out.kind).toBe("pay");
    const id = await onlyBooking();
    const held = (await getBooking(tenant, id))!;
    expect(held.status).toBe("held");
    expect(held.holdUntil).toBe(now + H);
    const checkout = stripe.named("createCheckout")[0];
    expect(checkout.account).toBe("acct_owner");
    expect((checkout.input as { expiresAt: Date }).expiresAt.getTime()).toBe(now + H);
    expect(await pay(id)).toBe("applied");
    expect((await getBooking(tenant, id))!.status).toBe("confirmed");
    // D5: the payment is a settled item on the payments board.
    expect((await getRequest(tenant, held.paymentRequestId!))!.status).toBe("paid");
    expect(mail.filter((m) => m.data.event === "confirmed").map((m) => m.who).sort()).toEqual(["client", "owner"]);
    // A repeated notice changes nothing.
    expect(await pay(id)).toBe("duplicate");
  });

  it("acceptance 2: an unpaid hold lapses and the slot is free again", async () => {
    await book(clientToken, "Session", NEXT_MONDAY_9);
    const id = await onlyBooking();
    now += H + 1;
    await clientView(deps(), await client(), null, now);
    expect((await getBooking(tenant, id))!.status).toBe("expired");
    const other = await newClient("Robin");
    expect((await book(other, "Session", NEXT_MONDAY_9)).kind).toBe("pay");
  });

  it("acceptance 1 / B5: a second client picking the same slot gets 'slot just taken', never a double booking", async () => {
    const other = await newClient("Robin");
    await book(clientToken, "Session", NEXT_MONDAY_9);
    await expect(book(other, "Session", NEXT_MONDAY_9)).rejects.toThrow(SLOT_TAKEN);
  });

  it("R3: a payment after the hold ended confirms if the slot is still free, and is paid back if it was retaken", async () => {
    await book(clientToken, "Session", NEXT_MONDAY_9);
    const late = await onlyBooking();
    now += H + 1;
    await pay(late);
    expect((await getBooking(tenant, late))!.status).toBe("confirmed");

    await book(clientToken, "Session", NEXT_MONDAY_9 + H);
    const view = await clientView(deps(), await client(), null, now);
    const second = view.bookings.find((b) => b.starts === NEXT_MONDAY_9 + H)!.id;
    now += H + 1;
    const robin = await newClient("Robin");
    await book(robin, "Session", NEXT_MONDAY_9 + H);
    await pay(second);
    const lost = (await getBooking(tenant, second))!;
    expect(lost.status).toBe("cancelled");
    expect(lost.refund).toBe("refunded");
    expect(refunds).toEqual([{ account: "acct_owner", pi: `pi_${second}`, booking: second }]);
    expect(mail.some((m) => m.data.event === "slot_taken" && m.who === "client")).toBe(true);
  });

  it("a free service is confirmed at once, with no payment", async () => {
    expect(await book(clientToken, "Free chat", NEXT_MONDAY_9)).toEqual({ kind: "done", message: expect.stringMatching(/booked in/) });
    expect((await getBooking(tenant, await onlyBooking()))!.status).toBe("confirmed");
    expect(stripe.named("createCheckout")).toHaveLength(0);
  });

  it("each client may have only a few bookings waiting at once", async () => {
    for (let i = 0; i < 3; i += 1) await book(clientToken, "Session", NEXT_MONDAY_9 + i * H);
    await expect(book(clientToken, "Session", NEXT_MONDAY_9 + 7 * 24 * H)).rejects.toMatchObject({ status: 429 });
  });
});

describe("request-only booking (C1–C3, acceptance 4)", () => {
  const THURSDAY_10 = Date.parse("2027-03-18T10:00:00Z");

  it("request → approve → pay → confirmed; the client's address is the location", async () => {
    await expect(book(clientToken, "Session", THURSDAY_10)).rejects.toThrow(/address/);
    expect((await book(clientToken, "Session", THURSDAY_10, "1 High Street")).kind).toBe("done");
    const id = await onlyBooking();
    const requested = (await getBooking(tenant, id))!;
    expect([requested.status, requested.locationDetail, requested.holdUntil]).toEqual(["requested", "1 High Street", null]);
    await ownerAct(deps(), id, "approve");
    const approved = (await getBooking(tenant, id))!;
    expect([approved.status, approved.holdUntil]).toEqual(["held", now + 24 * H]);
    expect(mail.some((m) => m.data.event === "approved" && m.who === "client")).toBe(true);
    expect((await clientPay(deps(), await client(), id, "/x")).kind).toBe("checkout");
    await pay(id);
    expect((await getBooking(tenant, id))!.status).toBe("confirmed");
  });

  it("request → approve → 24 hours unpaid → released", async () => {
    await book(clientToken, "Session", THURSDAY_10, "1 High Street");
    const id = await onlyBooking();
    await ownerAct(deps(), id, "approve");
    now += 24 * H + 1;
    await expect(clientPay(deps(), await client(), id, "/x")).rejects.toThrow(/no longer held/);
    expect((await getBooking(tenant, id))!.status).toBe("expired");
  });

  it("a declined request tells the client and holds nothing", async () => {
    await book(clientToken, "Session", THURSDAY_10, "1 High Street");
    const id = await onlyBooking();
    await ownerAct(deps(), id, "decline");
    expect((await getBooking(tenant, id))!.status).toBe("declined");
    expect(mail.some((m) => m.data.event === "declined")).toBe(true);
  });
});

describe("cancelling and moving (D2, D3, D4, E2, acceptance 5–6)", () => {
  async function confirmedSession(starts = NEXT_MONDAY_9): Promise<string> {
    await book(clientToken, "Session", starts);
    const view = await clientView(deps(), await client(), null, now);
    const id = view.bookings.find((b) => b.starts === starts)!.id;
    await pay(id);
    return id;
  }

  it("outside the cutoff the client is paid back in full; inside it, not at all", async () => {
    const early = await confirmedSession();
    expect(await clientCancel(deps(), await client(), early)).toMatch(/paid back/);
    expect(refunds.map((r) => r.booking)).toEqual([early]);
    const late = await confirmedSession(NEXT_MONDAY_9 + H);
    now = NEXT_MONDAY_9 + H - 2 * H;
    expect(await clientCancel(deps(), await client(), late)).toMatch(/not paid back/);
    expect((await getBooking(tenant, late))!.refund).toBe("not_due");
    expect(refunds).toHaveLength(1);
  });

  it("a refund that fails stays due, is reported, and the owner can try it again", async () => {
    const id = await confirmedSession();
    failRefund = true;
    await clientCancel(deps(), await client(), id);
    expect((await getBooking(tenant, id))!.refund).toBe("due");
    expect(reports.some((r) => r.includes("refund could not be made"))).toBe(true);
    failRefund = false;
    await ownerAct(deps(), id, "refund");
    expect((await getBooking(tenant, id))!.refund).toBe("refunded");
  });

  it("D3: moving outside the cutoff keeps the payment — no new charge, no refund", async () => {
    const id = await confirmedSession();
    const checkouts = stripe.named("createCheckout").length;
    await clientReschedule(deps(), await client(), id, String(NEXT_MONDAY_9 + 2 * H));
    const moved = (await getBooking(tenant, id))!;
    expect([moved.status, moved.starts]).toEqual(["confirmed", NEXT_MONDAY_9 + 2 * H]);
    expect(stripe.named("createCheckout")).toHaveLength(checkouts);
    expect(refunds).toHaveLength(0);
  });

  it("policy 7 / D4: the owner cancelling a class refunds every paid seat and tells each client", async () => {
    const robin = await newClient("Robin");
    const ids: string[] = [];
    for (const token of [clientToken, robin]) {
      await book(token, "Class", NEXT_MONDAY_9);
      const view = await clientView(deps(), await client(token), null, now);
      ids.push(view.bookings[0].id);
      await pay(view.bookings[0].id);
    }
    // The class is full: no place is offered to a third client.
    const third = await newClient("Kim");
    await expect(book(third, "Class", NEXT_MONDAY_9)).rejects.toThrow(SLOT_TAKEN);
    await ownerAct(deps(), ids[0], "cancel_session");
    for (const id of ids) expect((await getBooking(tenant, id))!).toMatchObject({ status: "cancelled", refund: "refunded", cancelledBy: "owner" });
    expect(mail.filter((m) => m.data.event === "cancelled" && m.who === "client")).toHaveLength(2);
  });

  async function heldSession(): Promise<string> {
    await book(clientToken, "Session", NEXT_MONDAY_9);
    const id = await onlyBooking();
    expect((await getBooking(tenant, id))!.status).toBe("held");
    return id;
  }

  it("a payment landing between the client's cancel read and its write is paid back, not kept", async () => {
    const id = await heldSession();
    race.beforeCancel = () => pay(id);
    expect(await clientCancel(deps(), await client(), id)).toMatch(/paid back/);
    expect(race.beforeCancel).toBeNull();
    expect((await getBooking(tenant, id))!).toMatchObject({ status: "cancelled", cancelledBy: "client", refund: "refunded" });
    expect(refunds.map((r) => r.booking)).toEqual([id]);
  });

  it("a payment landing between the owner's cancel read and its write is paid back, not kept", async () => {
    const id = await heldSession();
    race.beforeCancel = () => pay(id);
    await ownerAct(deps(), id, "cancel");
    expect(race.beforeCancel).toBeNull();
    expect((await getBooking(tenant, id))!).toMatchObject({ status: "cancelled", cancelledBy: "owner", refund: "refunded" });
    expect(refunds.map((r) => r.booking)).toEqual([id]);
  });

  it("another client's booking reads as not there through a client's link", async () => {
    const id = await confirmedSession();
    const robin = await newClient("Robin");
    await expect(clientCancel(deps(), await client(robin), id)).rejects.toMatchObject({ status: 404 });
  });
});

describe("the owner's set-up and manual bookings (A1–A5, E3, policy 1)", () => {
  it("E3: a manual booking is confirmed and occupies its time like any other", async () => {
    const alex = (await client()).id;
    await manualBooking(deps(), { clientId: alex, serviceId: services.Session, date: "2027-03-22", time: "09:00" }, ZONE);
    await expect(manualBooking(deps(), { clientId: alex, serviceId: services.Session, date: "2027-03-22", time: "09:30" }, ZONE)).rejects.toThrow(/overlaps/);
    await expect(book(clientToken, "Session", NEXT_MONDAY_9)).rejects.toThrow(SLOT_TAKEN);
  });

  it("A5: time off removes the times it covers", async () => {
    await setup(deps(), "add_block", { startDate: "2027-03-22", startTime: "00:00", endDate: "2027-03-23", endTime: "00:00", note: "Holiday" }, ZONE);
    const view = await clientView(deps(), await client(), services.Session, Date.parse("2027-03-21T00:00:00Z"));
    expect(view.slots.some((s) => s.starts >= NEXT_MONDAY_9 && s.starts < NEXT_MONDAY_9 + 24 * H)).toBe(false);
  });

  it("a priced service needs client payments on", async () => {
    enabledCapabilities.payments = false;
    try {
      await expect(setup(deps(), "add_service", { name: "Paid", duration: "30", price: "5.00" }, ZONE)).rejects.toThrow(/client payments/);
      await setup(deps(), "add_service", { name: "Free", duration: "30" }, ZONE);
    } finally {
      enabledCapabilities.payments = true;
    }
  });

  it("policy 1: the open booking page takes bookings only once the owner opens booking to everyone", async () => {
    await expect(publicStart(deps(), { name: "Pat", email: "pat@example.com" })).rejects.toBeInstanceOf(BookingRefusal);
    await setOwnerValue(tenant, "booking.access", "public");
    const path = await publicStart(deps(), { name: "Pat", email: "pat@example.com" });
    expect(path).toMatch(/^\/api\/bookings\/c\/[A-Za-z0-9_-]{43}$/);
    expect((await openClientLink(catalog, async () => tenant, path.split("/").pop()!))!.client.name).toBe("Pat");
  });

  it("a reminder is held only when messaging is on and the client asked for reminders (off by default)", async () => {
    await book(clientToken, "Free chat", NEXT_MONDAY_9);
    expect(reminders).toEqual([]);
    const wasComms = enabledCapabilities.comms;
    enabledCapabilities.comms = true;
    try {
      const alex = (await client()).id;
      await setClientValue(tenant, "comms.reminders_enabled", alex, true);
      await book(clientToken, "Free chat", NEXT_MONDAY_9 + H);
      // Sent a day before the session, through the queue — which the jobs matrix also runs switched off.
      expect(reminders.map((r) => r.delaySeconds)).toEqual(jobsConfig.enabled ? [(NEXT_MONDAY_9 + H - 24 * H - now) / 1000] : []);
      // The one notice policy decides the client's emails: one who wants in-app only gets none.
      await setClientValue(tenant, "comms.notify_channels", alex, ["in_app"]);
      mail = [];
      await book(clientToken, "Free chat", NEXT_MONDAY_9 + 2 * H);
      expect(mail.map((m) => m.who)).toEqual(["owner"]);
    } finally {
      enabledCapabilities.comms = wasComms;
    }
  });

  it("A4: the calendar feed lists confirmed bookings in UTC, escaped", () => {
    const ics = calendarFeed("Test, App", "app.example.com", [
      { id: "b1", starts: NEXT_MONDAY_9, ends: NEXT_MONDAY_9 + H, service: "Session", clientName: "Alex; O'Neill", locationDetail: null, updatedAt: new Date(START) },
    ]);
    expect(ics).toContain("BEGIN:VCALENDAR\r\n");
    expect(ics).toContain("DTSTART:20270322T090000Z");
    expect(ics).toContain("SUMMARY:Session — Alex\\; O'Neill");
    expect(ics).toContain("X-WR-CALNAME:Test\\, App");
  });
});
