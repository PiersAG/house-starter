import type { Page } from "@playwright/test";

/**
 * THE HOMEPAGE PICTURE'S SCENE (app-business-core #1564; docs/homepage.md).
 *
 * The homepage hero shows a real picture of this app, taken by the build from the
 * running app. This file says what is in it: which screen, and the example records
 * on it. The phase that builds the app's main screen replaces this file with the
 * app's own scene; the build refuses to photograph an app that still has the
 * template's.
 */
export interface HomepageScene {
  /** True only in the template. An app's own scene leaves it out. */
  template?: true;
  /** The signed-in screen that shows what the app does best, e.g. "/dashboard/dogs". */
  path: string;
  /** The example person the picture is taken as. */
  personName: string;
  /** What the picture shows, in one plain sentence, for someone who cannot see it. */
  alt: string;
  /**
   * Words on the screen that come from the example records, e.g. a record's name.
   * Each must be in the picture, so an empty screen can never be photographed.
   */
  shows: readonly string[];
  /**
   * Fill the new account with realistic example records, through the app's own forms.
   * Invented people and businesses only, never a real one's details.
   */
  prepare(page: Page): Promise<void>;
}

export const scene: HomepageScene = {
  template: true,
  path: "/dashboard",
  personName: "Sam Taylor",
  alt: "The signed-in dashboard of the template, showing the account's name",
  shows: ["Sam Taylor"],
  async prepare() {
    // The template's dashboard needs no records.
  },
};
