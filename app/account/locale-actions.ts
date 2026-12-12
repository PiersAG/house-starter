"use server";

// Each account's region and time zone (app-business-core issue 522; Matt Murphy step 122: "store
// each user's time zone"). Two actions, each for the signed-in account only:
//   • saveRegionAction — the region and time zone the person picks on /account;
//   • rememberBrowserTimeZoneAction — the first time the person opens the app with no time
//     zone stored, the zone their browser reports (and, with no region stored, the region
//     their browser prefers). It never overwrites a value the person chose.
// The work and its checks are in lib/locale/resolve.ts.

import { headers } from "next/headers";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { guardRouteAction, ROUTE_LIMIT_MESSAGE } from "@/lib/abuse/route-limit";
import { parseForm } from "@/lib/validation/input";
import { pickLocale, rememberBrowserLocale, saveUserLocale } from "@/lib/locale/resolve";

export type RegionState = { error?: string; saved?: boolean } | null;

// Only these two fields are read; anything else in the form is dropped.
const regionForm = z.object({
  locale: z.string().max(16),
  timeZone: z.string().max(64),
});

export async function saveRegionAction(_prev: RegionState, formData: FormData): Promise<RegionState> {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return { error: "Your session has ended. Sign in again." };
  if (await guardRouteAction("account.write", { accountId: userId })) return { error: ROUTE_LIMIT_MESSAGE };
  const form = parseForm(regionForm, formData);
  if (!form.ok) return { error: form.error };
  const saved = await saveUserLocale(catalogDb, userId, form.data);
  if (!saved.ok) return { error: saved.error };
  return { saved: true };
}

export async function rememberBrowserTimeZoneAction(timeZone: string): Promise<void> {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId || typeof timeZone !== "string" || timeZone.length > 64) return;
  if (await guardRouteAction("account.write", { accountId: userId })) return;
  const locale = pickLocale((await headers()).get("accept-language"));
  await rememberBrowserLocale(catalogDb, userId, { timeZone, locale });
}
