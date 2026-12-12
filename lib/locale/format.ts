// Local formats (app-business-core issue 522, step 2; Matt Murphy #122: "locale-aware
// formatting of dates, times, numbers, money and addresses via one helper"). The ONE place
// the app turns a date, a time, a number, an amount of money or an address into text: pages,
// emails and the dispute evidence all call these, each with the reader's LocaleContext (their
// region and time zone; lib/locale/resolve.ts finds it). Pure: no database, no server-only
// import, so pages, emails and tests share it.

import { localeConfig } from "@/config/locale";

/** Who is reading: their region (a BCP 47 tag, "en-GB") and their time zone (IANA, "Europe/London"). */
export interface LocaleContext {
  locale: string;
  timeZone: string;
}

/** The app's default region and time zone (config/locale.ts). */
export const DEFAULT_LOCALE_CONTEXT: LocaleContext = {
  locale: localeConfig.defaultLocale,
  timeZone: localeConfig.defaultTimeZone,
};

/**
 * A fixed context for text that is about no reader and must read the same every time (the
 * dispute evidence sent to Stripe, a record kept in a file): British English, UTC.
 */
export const RECORD_LOCALE_CONTEXT: LocaleContext = { locale: "en-GB", timeZone: "UTC" };

type When = Date | string | number;

/**
 * A Date from a Date, a number of milliseconds or text. Text comes from emails sent through the
 * background queue, whose data is plain JSON (lib/jobs/email.ts), where a Date becomes text.
 */
function toDate(when: When): Date {
  const d = when instanceof Date ? when : new Date(when);
  if (Number.isNaN(d.getTime())) throw new Error(`lib/locale/format: ${JSON.stringify(String(when))} is not a date.`);
  return d;
}

/** "1 November 2026" (en-GB) / "November 1, 2026" (en-US), on the reader's own calendar day. */
export function formatDate(when: When, ctx: LocaleContext = DEFAULT_LOCALE_CONTEXT): string {
  return new Intl.DateTimeFormat(ctx.locale, { dateStyle: "long", timeZone: ctx.timeZone }).format(toDate(when));
}

/** "14:05 GMT" (en-GB) / "2:05 PM EST" (en-US): the reader's clock, with their zone's short name. */
export function formatTime(when: When, ctx: LocaleContext = DEFAULT_LOCALE_CONTEXT): string {
  return new Intl.DateTimeFormat(ctx.locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone: ctx.timeZone,
  }).format(toDate(when));
}

/** "1 Nov 2026, 14:05 GMT" (en-GB) / "Nov 1, 2026, 2:05 PM EST" (en-US). */
export function formatDateTime(when: When, ctx: LocaleContext = DEFAULT_LOCALE_CONTEXT): string {
  return new Intl.DateTimeFormat(ctx.locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone: ctx.timeZone,
  }).format(toDate(when));
}

/** 1234567.5 → "1,234,567.5" with the reader's separators. */
export function formatNumber(value: number, ctx: LocaleContext = DEFAULT_LOCALE_CONTEXT, options: Intl.NumberFormatOptions = {}): string {
  return new Intl.NumberFormat(ctx.locale, options).format(value);
}

// Stripe's zero-decimal currencies: their amounts are already whole units, not hundredths
// (https://docs.stripe.com/currencies#zero-decimal).
const ZERO_DECIMAL = new Set([
  "bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "ugx", "vnd", "vuv", "xaf", "xof", "xpf",
]);

/** The number of whole units in `minor` of `currency` (1250 pence → 12.5; 1500 yen → 1500). */
export function majorUnits(minor: number, currency: string): number {
  return ZERO_DECIMAL.has(currency.toLowerCase()) ? minor : minor / 100;
}

/**
 * An amount held, as Stripe holds it, in the currency's smallest unit: 1250, "gbp" → "£12.50"
 * for a British reader, "US$9.99" for a British reader of 999 "usd" and "$9.99" for an American
 * one. A code the runtime does not know is written "12.50 XYZ", never refused.
 */
export function formatMoney(minor: number, currency: string, ctx: LocaleContext = DEFAULT_LOCALE_CONTEXT): string {
  const code = currency.toUpperCase();
  const value = majorUnits(minor, currency);
  try {
    return new Intl.NumberFormat(ctx.locale, { style: "currency", currency: code }).format(value);
  } catch {
    return `${value.toFixed(ZERO_DECIMAL.has(currency.toLowerCase()) ? 0 : 2)} ${code}`;
  }
}

/** A postal address as the app holds one. `country` is a two-letter code (ISO 3166-1). */
export interface PostalAddress {
  line1: string;
  line2?: string | null;
  city: string;
  /** State, province, territory or county, where the country uses one. */
  region?: string | null;
  postalCode: string;
  country: string;
}

/**
 * An address as lines, laid out the way its own country writes it (the post office of the
 * address's country decides, not the reader): the town and postcode on separate lines in
 * the UK and Ireland, "Town, ST 12345" in the US, "Town ST A1A 1A1" in Canada, "Town ST 2000"
 * in Australia and "Town 1010" in New Zealand. The last line is the country's name in the
 * reader's language, left off when the reader's own region is that country.
 */
export function formatAddress(address: PostalAddress, ctx: LocaleContext = DEFAULT_LOCALE_CONTEXT): string[] {
  const country = address.country.trim().toUpperCase();
  const clean = (s: string | null | undefined) => (s ?? "").trim();
  const city = clean(address.city);
  const region = clean(address.region);
  const code = clean(address.postalCode);
  const lines = [clean(address.line1), clean(address.line2)];
  switch (country) {
    case "US":
      lines.push([`${city},`, region, code].filter((s) => s && s !== ",").join(" "));
      break;
    case "CA":
    case "AU":
      lines.push([city, region, code].filter(Boolean).join(" "));
      break;
    case "NZ":
      lines.push([city, code].filter(Boolean).join(" "));
      break;
    default:
      // The UK and Ireland, and any other country: town, county, postcode on lines of their own.
      lines.push(city, region, code);
  }
  const readerCountry = ctx.locale.split("-")[1]?.toUpperCase();
  if (country !== readerCountry) {
    let name = country;
    try {
      name = new Intl.DisplayNames([ctx.locale], { type: "region" }).of(country) ?? country;
    } catch {
      name = country;
    }
    lines.push(name);
  }
  return lines.filter((l) => l.length > 0);
}
