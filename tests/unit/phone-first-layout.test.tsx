/**
 * The phone-first shell (app-business-core issue 1301): the bar holds the main areas,
 * settings and account sit behind More, and a screen's main action stays within thumb
 * reach. The sizes themselves are measured in a real browser by
 * tests/e2e/app-layout.spec.ts; what is held here is what decides them, and that
 * every other layout is untouched.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";

import { AppNav, MAX_TABS, partitionNav } from "../../components/AppNav";
import { PrimaryAction } from "../../components/PrimaryAction";
import { APP_LAYOUTS, appLayout } from "../../config/layout";
import { PRIMARY_NAV, type NavItem } from "../../lib/nav/primary-nav";

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));
afterEach(cleanup);

const main = (n: number): NavItem[] =>
  Array.from({ length: n }, (_, i) => ({ href: `/dashboard/area-${i}`, label: `Area ${i}` }));
const settings: NavItem = { href: "/dashboard/settings", label: "Settings", secondary: true };
const account: NavItem = { href: "/account", label: "Account", secondary: true };

describe("the bar of a phone-first app", () => {
  for (const n of [1, 3, 4, 5, 8]) {
    it(`${n} main areas: none is lost and settings and account are behind More`, () => {
      // The secondary entries come first on purpose: their place in the list must not matter.
      const items = [settings, account, ...main(n)];
      const { tabs, overflow } = partitionNav(items, "phone-first");
      expect(tabs.length + 1).toBeLessThanOrEqual(MAX_TABS);
      expect(tabs.some((i) => i.secondary)).toBe(false);
      expect(overflow).toEqual(expect.arrayContaining([settings, account]));
      expect([...tabs, ...overflow].map((i) => i.href).sort()).toEqual(items.map((i) => i.href).sort());
    });
  }

  it("shows More as soon as there is one secondary entry", async () => {
    render(<AppNav items={[...main(3), settings]} layout="phone-first" />);
    expect(await screen.findByRole("button", { name: "More destinations (1)" })).toBeTruthy();
    const links = within(screen.getByRole("navigation", { name: "Primary" })).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["Area 0", "Area 1", "Area 2"]);
  });

  it("the template's own settings and account entries are marked secondary", () => {
    const marked = PRIMARY_NAV.filter((i) => i.secondary).map((i) => i.label);
    expect(marked).toEqual(["Settings", "Account"]);
  });
});

describe("every other layout is unchanged", () => {
  it("settings and account keep their places in the bar", () => {
    const items = [...main(1), settings, account];
    expect(partitionNav(items, "multi-page")).toEqual({ tabs: items, overflow: [] });
  });

  it("the main action is a plain button in its place", () => {
    render(<PrimaryAction layout="multi-page"><button type="button">Save</button></PrimaryAction>);
    expect(screen.getByText("Save").closest("[data-primary-action]")?.className).not.toContain("sticky");
  });
});

describe("the main action of a phone-first screen", () => {
  it("sticks above the bar on a phone and goes back to its place on a wide screen", () => {
    render(<PrimaryAction layout="phone-first"><button type="button">Save</button></PrimaryAction>);
    const inner = screen.getByText("Save").parentElement;
    for (const c of ["sticky", "bottom-16", "@roomy/page:static"]) {
      expect(inner?.parentElement?.className).toContain(c);
    }
    for (const c of ["[&>*]:min-h-11", "[&>*]:w-full"]) expect(inner?.className).toContain(c);
  });
});

it("the app's layout is one the template can draw", () => {
  expect(APP_LAYOUTS).toContain(appLayout);
});
