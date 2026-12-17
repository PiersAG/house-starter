// The homepage picture (app-business-core #1564; docs/homepage.md).
//
// Signs up an example account, fills it with the scene's example records and
// photographs the screen, wide and on a phone. It runs with every e2e run, so a scene
// that stopped working fails the phase that broke it; `npm run homepage:shot`
// (HOMEPAGE_SHOT=write, run by the build once the app is finished) also saves the
// pictures to public/homepage/ and records them in content/homepage.json.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  expect,
  test,
  type Browser,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { assertValidHomepage } from "../../components/homepage/validate";
import { scene } from "../homepage/scene";
import { PASSWORD, addressFor, uniqueEmail } from "../support/browser";

const ROOT = resolve(__dirname, "../..");
const HOMEPAGE = resolve(ROOT, "content/homepage.json");
const WRITE = process.env.HOMEPAGE_SHOT === "write";
/** A hero picture is the first thing a visitor downloads (docs/performance.md). */
const MAX_BYTES = 300 * 1024;

const SIZES = {
  wide: {
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1.5,
    height: 800,
  },
  // The top of the phone screen: a whole one would push the rest of the page away.
  phone: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    height: 585,
  },
} as const;
type Size = keyof typeof SIZES;

async function signUp(page: Page, testInfo: TestInfo): Promise<void> {
  await page.goto("/signup");
  await page.getByLabel(/^Name/).fill(scene.personName);
  await page
    .getByLabel("Email", { exact: true })
    .fill(uniqueEmail(testInfo, "homepage picture"));
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: /create account/i }).click();
  await page.waitForURL("/dashboard");
}

/** The scene's screen, checked: the right page, not empty, its records in the picture. */
async function openScene(page: Page, size: Size): Promise<void> {
  const response = await page.goto(scene.path);
  expect(response?.status(), `${scene.path} must load`).toBeLessThan(400);
  expect(
    new URL(page.url()).pathname,
    "the scene's screen, not a page it was sent on to",
  ).toBe(new URL(scene.path, "http://localhost").pathname);
  await page.waitForLoadState("networkidle");
  await expect(
    page.locator("[data-empty-state]:visible"),
    "an empty screen",
  ).toHaveCount(0);
  expect(
    scene.shows.length,
    "scene.shows names at least one example record",
  ).toBeGreaterThan(0);
  for (const text of scene.shows) {
    const record = page.getByText(text).filter({ visible: true }).first();
    await expect(record, `"${text}" must be on the screen`).toBeVisible();
    const box = await record.boundingBox();
    expect(
      box && box.y + box.height,
      `"${text}" must be inside the ${size} picture`,
    ).toBeLessThanOrEqual(SIZES[size].height);
  }
}

async function photograph(page: Page, size: Size): Promise<Buffer> {
  const { viewport, height } = SIZES[size];
  for (const quality of [82, 70, 55]) {
    const picture = await page.screenshot({
      type: "jpeg",
      quality,
      animations: "disabled",
      caret: "hide",
      clip: { x: 0, y: 0, width: viewport.width, height },
    });
    if (picture.length <= MAX_BYTES) return picture;
  }
  throw new Error(
    `the ${size} picture is over ${MAX_BYTES / 1024} KB even at the lowest quality`,
  );
}

async function take(
  browser: Browser,
  testInfo: TestInfo,
): Promise<Record<Size, Buffer>> {
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: SIZES.wide.viewport,
    deviceScaleFactor: SIZES.wide.deviceScaleFactor,
    extraHTTPHeaders: { "x-forwarded-for": addressFor(testInfo) },
  });
  const page = await context.newPage();
  await signUp(page, testInfo);
  await scene.prepare(page);
  await openScene(page, "wide");
  const wide = await photograph(page, "wide");

  const onPhone = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: SIZES.phone.viewport,
    deviceScaleFactor: SIZES.phone.deviceScaleFactor,
    isMobile: true,
    hasTouch: true,
    extraHTTPHeaders: { "x-forwarded-for": addressFor(testInfo) },
    storageState: await context.storageState(),
  });
  const phonePage = await onPhone.newPage();
  await openScene(phonePage, "phone");
  const phone = await photograph(phonePage, "phone");
  await onPhone.close();
  await context.close();
  return { wide, phone };
}

function save(pictures: Record<Size, Buffer>): void {
  const content = JSON.parse(readFileSync(HOMEPAGE, "utf8"));
  mkdirSync(resolve(ROOT, "public/homepage"), { recursive: true });
  const record = (size: Size) => {
    const { viewport, deviceScaleFactor, height } = SIZES[size];
    writeFileSync(
      resolve(ROOT, `public/homepage/app-${size}.jpg`),
      pictures[size],
    );
    return {
      src: `/homepage/app-${size}.jpg`,
      width: viewport.width * deviceScaleFactor,
      height: height * deviceScaleFactor,
    };
  };
  content.screenshot = {
    alt: scene.alt,
    wide: record("wide"),
    phone: record("phone"),
  };
  assertValidHomepage(content);
  writeFileSync(HOMEPAGE, `${JSON.stringify(content, null, 2)}\n`);
}

test("the homepage picture shows the app with its example records", async ({
  browser,
}, testInfo) => {
  const product = JSON.parse(readFileSync(HOMEPAGE, "utf8")).product;
  if (WRITE && scene.template && product !== "House Starter") {
    throw new Error(
      "tests/homepage/scene.ts is still the template's scene: write this app's own (docs/homepage.md)",
    );
  }
  const pictures = await take(browser, testInfo);
  for (const size of Object.keys(pictures) as Size[]) {
    await testInfo.attach(`homepage-${size}.jpg`, {
      body: pictures[size],
      contentType: "image/jpeg",
    });
  }
  if (WRITE) {
    save(pictures);
    console.log(
      `homepage picture saved: wide ${pictures.wide.length} bytes, phone ${pictures.phone.length} bytes`,
    );
  }
});
