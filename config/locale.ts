// Local formats and time zones (app-business-core issue 522; Matt Murphy #122: Discovery sells
// into the UK, the US, Canada, Australia and New Zealand, so dates, times, numbers, money and
// addresses are written the way each customer reads them, and every email, reminder and
// renewal date is worked out in the customer's own time zone).
//
// The ONE place an app sets its default region and time zone. Each account keeps its own
// (lib/schema.ts users.locale and users.time_zone, set from the person's browser the first
// time they sign in and changed on /account); these defaults apply only until then, and to
// anything that is about no one account. lib/locale/format.ts and lib/locale/time-zone.ts
// are the only code that formats dates, times, numbers, money and addresses, or works in a
// time zone.

export interface LocaleConfig {
  /** The region an account starts with when its browser names none the app offers. */
  defaultLocale: string;
  /** The time zone an account starts with until its browser has said which it is in. */
  defaultTimeZone: string;
  /**
   * The regions an account can choose, as BCP 47 tags (language-REGION). The first five are
   * Discovery's markets; a tag not listed is never stored.
   */
  locales: readonly string[];
}

export const localeConfig: LocaleConfig = {
  defaultLocale: "en-GB",
  defaultTimeZone: "Europe/London",
  locales: ["en-GB", "en-US", "en-CA", "en-AU", "en-NZ", "en-IE"],
};

/** Plain names for the region picker on /account. */
export const LOCALE_LABELS: Readonly<Record<string, string>> = {
  "en-GB": "United Kingdom",
  "en-US": "United States",
  "en-CA": "Canada",
  "en-AU": "Australia",
  "en-NZ": "New Zealand",
  "en-IE": "Ireland",
};
