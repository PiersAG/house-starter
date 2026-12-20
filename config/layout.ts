// How this app's screens are arranged (app-business-core issue 1301).
//
// WRITTEN BY THE FACTORY from the layout chosen on the Requirements page
// (agents/build-init.py); never edited in an app. The template's own value is the
// multi-page layout every app had before.
//
//   multi-page   a page for each area, listed in the bar, in the order of
//                lib/nav/primary-nav.ts.
//   phone-first  built for one hand on a phone: the bar holds the main areas only;
//                settings, account and every other entry marked `secondary` sit
//                behind More, and a screen's <PrimaryAction> stays within thumb
//                reach. See docs/responsive.md, "Phone-first".

export const APP_LAYOUTS = ["multi-page", "phone-first"] as const;
export type AppLayout = (typeof APP_LAYOUTS)[number];

export const appLayout: AppLayout = "multi-page";
