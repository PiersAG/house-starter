// @vitest-environment node
//
// The double-booking guard on a HOSTED Turso preview database (app-business-core issues 1462,
// 371 and 747; booking spec R1, B5; CEO ruling 2026-12-10 on issue 747: the guard is a database
// trigger, proven under concurrent writers locally and then live on a hosted database).
// tests/unit/booking-guard.test.ts proves the triggers on a local database file; this proves
// the same triggers where an app's customers' bookings will really live — Turso's libSQL server,
// reached over the network through the template's own libSQL client.
//
// It needs a hosted database and a short-lived token for it, which only the factory's database
// job holds (app-business-core .github/workflows/k9coach-db-migrate.yml, mode booking_proof: the
// job that holds the Turso platform key makes or reuses the template's preview database,
// `house-starter-preview`, and hands this run a one-hour token for that one database). It runs
// only when BOOKING_HOSTED_PROOF=1; then a missing database address or token fails, never skips.
//
// What it shows, on the hosted database:
//   1. the triggers: five overlapping bookings sent at the same moment on five separate
//      connections — exactly one is stored, the other four are refused with `booking_overlap`;
//   2. through the app's own booking path (lib/booking/client.ts clientBook), two clients on
//      separate connections booking the same time at the same moment: one is booked, the other
//      is refused with the "slot just taken" message (B5) — and only one booking is stored.
// Each run works under an owner of its own and removes what it added, so runs never meet.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createMigrationDatabase, runMigrations } from "@/lib/migrate";
import type { AppDatabase } from "@/lib/users";
import { enabledCapabilities } from "@/config/capabilities";

const PROOF = process.env.BOOKING_HOSTED_PROOF === "1";
const URL_ = process.env.BOOKING_HOSTED_DB_URL ?? "";
const TOKEN = process.env.BOOKING_HOSTED_DB_TOKEN ?? "";
const HOSTED = /^libsql:\/\/[a-z0-9.-]+$/.test(URL_) && TOKEN.length > 0;
const say = (line: string) => console.log(`booking hosted check: ${line}`);
const ZONE = "Europe/London";
const MIN = 60_000;
const H = 60 * MIN;

const was = { booking: enabledCapabilities.booking };
const clients: Client[] = [];

function connect(): { client: Client; db: AppDatabase } {
  const client = createClient({ url: URL_, authToken: TOKEN });
  clients.push(client);
  return { client, db: drizzle(client) as AppDatabase };
}

describe.runIf(PROOF)("the double-booking guard on a hosted Turso preview database (#1462, #747, #371 acceptance 1)", () => {
  const owner = `t_hosted_${Date.now().toString(36)}`;
  const made = { rules: [] as string[], services: [] as string[], clients: [] as string[] };

  beforeAll(() => {
    enabledCapabilities.booking = true;
  });
  afterAll(async () => {
    enabledCapabilities.booking = was.booking;
    if (HOSTED) {
      const { client } = connect();
      // Only what this run added: its owner's bookings, and the services, rules and clients it made.
      await client.execute({ sql: "DELETE FROM bookings WHERE owner_id = ?", args: [owner] });
      await client.execute({ sql: "DELETE FROM booking_rules WHERE id IN (SELECT value FROM json_each(?))", args: [JSON.stringify(made.rules)] });
      await client.execute({ sql: "DELETE FROM booking_services WHERE id IN (SELECT value FROM json_each(?))", args: [JSON.stringify(made.services)] });
      await client.execute({ sql: "DELETE FROM booking_clients WHERE id IN (SELECT value FROM json_each(?))", args: [JSON.stringify(made.clients)] });
      const left = await client.execute({ sql: "SELECT count(*) AS n FROM bookings WHERE owner_id = ?", args: [owner] });
      expect(Number(left.rows[0].n)).toBe(0);
    }
    for (const c of clients) c.close();
  });

  it("started for the proof, it has a hosted database and a token for it", () => {
    // Fail loudly, never skip, when the run was started for this proof (rule 20).
    expect(HOSTED, "the hosted proof needs BOOKING_HOSTED_DB_URL (libsql://…) and BOOKING_HOSTED_DB_TOKEN").toBe(true);
  });

  it.runIf(HOSTED)(
    "overlapping bookings sent at the same moment: one is stored, the rest are refused — by the triggers and through the app",
    async () => {
      const migrator = createMigrationDatabase(URL_, TOKEN);
      clients.push(migrator);
      await runMigrations(migrator, { role: "tenant" });
      const host = URL_.replace(/^libsql:\/\//, "");
      say(`the template's tenant schema is on the hosted database ${host} (migrations are idempotent)`);
      const triggers = await migrator.execute("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'bookings_no_overlap_%' ORDER BY name");
      expect(triggers.rows.map((r) => String(r.name))).toEqual(["bookings_no_overlap_insert", "bookings_no_overlap_update"]);

      const { insertBooking, listRules, listServices } = await import("@/lib/booking/store");
      const { setup } = await import("@/lib/booking/owner");
      const { SLOT_TAKEN, clientBook, openClientLink, slotsFor } = await import("@/lib/booking/client");
      const { readPolicy } = await import("@/lib/booking/policy");
      const { BookingRefusal } = await import("@/lib/booking/types");
      type Deps = import("@/lib/booking/types").BookingDeps;

      const countStored = async (from: number) => {
        const r = await migrator.execute({
          sql: "SELECT count(*) AS n FROM bookings WHERE owner_id = ? AND status IN ('held','confirmed') AND busy_to > ? AND busy_from < ?",
          args: [owner, from, from + H],
        });
        return Number(r.rows[0].n);
      };

      // 1. The triggers alone: five separate connections, one moment, overlapping times.
      const t0 = Math.ceil((Date.now() + 30 * 24 * H) / H) * H;
      const conns = [connect(), connect(), connect(), connect(), connect()];
      const results = await Promise.all(
        conns.map(({ db }, i) =>
          insertBooking(db, {
            ownerId: owner,
            serviceId: "s_hosted_check",
            clientId: null,
            clientName: `client ${i}`,
            clientEmail: null,
            clientTimeZone: null,
            starts: t0 + i * MIN,
            ends: t0 + i * MIN + H,
            busyFrom: t0 + i * MIN,
            busyTo: t0 + i * MIN + H,
            capacity: 1,
            status: "confirmed",
            mode: "self_serve",
            locationType: "fixed",
            locationDetail: null,
            holdUntil: null,
          }),
        ),
      );
      expect(results.filter((r) => "id" in r)).toHaveLength(1);
      expect(results.filter((r) => "conflict" in r && r.conflict === "booking_overlap")).toHaveLength(4);
      expect(await countStored(t0)).toBe(1);
      say("five overlapping bookings sent at the same moment on five connections: one stored, four refused by the trigger (booking_overlap)");

      // 2. Through the app: two clients, two connections, the same time, the same moment.
      const catalogClient = createMigrationDatabase(":memory:");
      await runMigrations(catalogClient, { role: "catalog" });
      const catalog = drizzle(catalogClient) as AppDatabase;
      const deps = (tenant: AppDatabase): Deps => ({
        catalog,
        tenant,
        tenantId: owner,
        origin: "https://example.com",
        appName: "house-starter check",
        appId: "house-starter-check",
        payments: {} as Deps["payments"],
        stripe: { refund: async () => ({ id: "unused" }) },
        mail: { toClient: async () => undefined, toOwner: async () => undefined, reminder: async () => undefined },
        paymentMethods: async () => ["card"],
        report: async (m) => {
          throw new Error(m);
        },
      });
      const ownerDeps = deps(connect().db);
      const rulesBefore = new Set((await listRules(ownerDeps.tenant)).map((r) => r.id));
      const servicesBefore = new Set((await listServices(ownerDeps.tenant)).map((s) => s.id));
      const name = `Hosted check ${owner}`;
      await setup(ownerDeps, "add_service", { name, duration: "60", price: "" }, ZONE);
      for (let weekday = 1; weekday <= 7; weekday++) {
        await setup(ownerDeps, "add_rule", { weekday: String(weekday), start: "00:00", end: "24:00", mode: "self_serve", locationType: "fixed" }, ZONE);
      }
      made.rules.push(...(await listRules(ownerDeps.tenant)).map((r) => r.id).filter((id) => !rulesBefore.has(id)));
      const service = (await listServices(ownerDeps.tenant)).find((s) => s.name === name && !servicesBefore.has(s.id))!;
      made.services.push(service.id);
      const clientFor = async (who: string) => {
        const { link } = await setup(ownerDeps, "add_client", { name: who, email: `${who.toLowerCase()}@example.com` }, ZONE);
        const opened = await openClientLink(catalog, async () => ownerDeps.tenant, link!.split("/api/bookings/c/")[1]);
        if (!opened) throw new Error("the client's link did not open");
        made.clients.push(opened.client.id);
        return opened.client;
      };
      const [alex, blair] = [await clientFor("Alex"), await clientFor("Blair")];
      const policy = await readPolicy({ tenant: ownerDeps.tenant, catalog });
      const from = Math.ceil((Date.now() + 3 * 24 * H) / H) * H;
      const slot = (await slotsFor(ownerDeps, service, policy, from, 1))[0];
      expect(slot, "no free time for the check service").toBeDefined();
      const [a, b] = [deps(connect().db), deps(connect().db)];
      const booked = await Promise.allSettled([
        clientBook(a, alex, { serviceId: service.id, starts: String(slot.starts), address: null, timeZone: ZONE, returnPath: "/api/bookings/c/x" }),
        clientBook(b, blair, { serviceId: service.id, starts: String(slot.starts), address: null, timeZone: ZONE, returnPath: "/api/bookings/c/x" }),
      ]);
      const won = booked.filter((r) => r.status === "fulfilled");
      const lost = booked.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expect(lost[0].reason).toBeInstanceOf(BookingRefusal);
      expect((lost[0].reason as Error).message).toBe(SLOT_TAKEN);
      expect((lost[0].reason as InstanceType<typeof BookingRefusal>).status).toBe(409);
      expect(await countStored(slot.busyFrom)).toBe(1);
      say(`two clients booked ${new Date(slot.starts).toISOString()} at the same moment on two connections: one booked, the other told "${SLOT_TAKEN}"`);
      say("PASSED: the double-booking guard holds on the hosted Turso preview database");
    },
    300_000,
  );
});
