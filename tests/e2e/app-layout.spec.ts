// The app's layout, measured in a real browser (app-business-core issue 1301).
//
// The same checks in the template and in every app: what they expect follows
// config/layout.ts, so a phone-first app's own CI holds it to the phone-first rules
// (docs/responsive.md) and the template's holds the multi-page ones.

import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { appLayout } from "@/config/layout";
import { addressFor, uniqueEmail } from "../support/browser";
import { client, ensureAccount, signIn, SESSION_COOKIE } from "./session-helpers";

const TOUCH = 44;
const SECONDARY = ["Settings", "Account"];

async function open(page: Page, info: TestInfo, path: string) {
  const ctx = await client(addressFor(info));
  const email = uniqueEmail(info, "layout");
  await ensureAccount(ctx, email);
  const token = await signIn(ctx, email);
  await ctx.dispose();
  await page.context().addCookies([{ name: SESSION_COOKIE, value: token, url: "http://localhost:3000" }]);
  await page.goto(path);
}

for (const width of [320, 390]) {
  test(`the bar on a ${width}px phone (${appLayout})`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 700 });
    await open(page, info, "/dashboard/settings");
    const nav = page.getByRole("navigation", { name: "Primary" });

    // The bar is on the bottom edge and stays there when the page is scrolled.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2));
    const slots = nav.getByRole("listitem");
    const count = await slots.count();
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(5);
    for (let i = 0; i < count; i++) {
      const box = await slots.nth(i).locator("a, button").first().boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(TOUCH);
      expect(box!.width).toBeGreaterThanOrEqual(TOUCH);
      expect(box!.y).toBeGreaterThan(700 - 90);
      expect(box!.y + box!.height).toBeLessThanOrEqual(700);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    const more = nav.getByRole("button", { name: /More destinations/ });
    if (appLayout === "phone-first") {
      for (const name of SECONDARY) await expect(nav.getByRole("link", { name })).toHaveCount(0);
      await more.click();
      for (const name of SECONDARY) {
        const item = page.getByRole("menuitem", { name });
        await expect(item).toBeVisible();
        expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(TOUCH);
      }
      await page.getByRole("menuitem", { name: "Account" }).click();
      await expect(page).toHaveURL(/\/account$/);
    } else {
      // Any other layout lists them in the order of lib/nav/primary-nav.ts.
      await expect(nav.getByRole("link").first()).toBeVisible();
    }

    // A screen's main action, wherever the app has put one on this page.
    for (const action of await page.locator("[data-primary-action] > div > *").all()) {
      expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(TOUCH);
    }
  });
}

test(`the nav on a wide screen (${appLayout})`, async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, info, "/dashboard");
  const first = page.getByRole("navigation", { name: "Primary" }).getByRole("link").first();
  // Along the top of the page or down its side: never a bar on the bottom edge.
  expect((await first.boundingBox())!.y).toBeLessThan(400);
});
