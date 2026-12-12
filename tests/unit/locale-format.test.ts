// Local formats (app-business-core issue 522, step 2; Matt Murphy #122). The ticket's first
// acceptance test: the same date, time, number, amount and address written for a British
// reader and for an American one, through the one helper (lib/locale/format.ts).

import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCALE_CONTEXT,
  RECORD_LOCALE_CONTEXT,
  formatAddress,
  formatDate,
  formatDateTime,
  formatMoney,
  formatNumber,
  formatTime,
  majorUnits,
} from "@/lib/locale/format";

const GB = { locale: "en-GB", timeZone: "Europe/London" };
const US = { locale: "en-US", timeZone: "America/New_York" };
const AT = new Date("2027-01-15T14:05:00Z");
// Runtimes differ on the space before AM/PM (a narrow no-break space in newer ICU data).
const plain = (s: string) => s.replace(/\s/g, " ");

describe("en-GB against en-US (issue 522 acceptance)", () => {
  it("dates: day before month in the UK, month first in the US", () => {
    expect(formatDate(AT, GB)).toBe("15 January 2027");
    expect(formatDate(AT, US)).toBe("January 15, 2027");
  });

  it("times: the 24-hour clock in the UK, a.m./p.m. in the US, each on its own clock", () => {
    expect(formatTime(AT, GB)).toBe("14:05 GMT");
    expect(plain(formatTime(AT, US))).toBe("9:05 AM EST");
  });

  it("date and time together", () => {
    expect(formatDateTime(AT, GB)).toBe("15 Jan 2027, 14:05 GMT");
    expect(plain(formatDateTime(AT, US))).toBe("Jan 15, 2027, 9:05 AM EST");
  });

  it("numbers", () => {
    expect(formatNumber(1234567.5, GB)).toBe("1,234,567.5");
    expect(formatNumber(1234567.5, US)).toBe("1,234,567.5");
    expect(formatNumber(0.25, US, { style: "percent" })).toBe("25%");
  });

  it("money: each reader's own way of naming a currency", () => {
    expect(formatMoney(1250, "gbp", GB)).toBe("£12.50");
    expect(formatMoney(1250, "usd", GB)).toBe("US$12.50");
    expect(formatMoney(1250, "usd", US)).toBe("$12.50");
    expect(formatMoney(1250, "gbp", US)).toBe("£12.50");
    expect(formatMoney(1250, "cad", { locale: "en-CA", timeZone: "America/Toronto" })).toBe("$12.50");
    expect(formatMoney(1250, "aud", { locale: "en-AU", timeZone: "Australia/Sydney" })).toBe("$12.50");
  });

  it("money: zero-decimal currencies are whole units, an unknown code is still written", () => {
    expect(formatMoney(1500, "jpy", GB)).toBe("JP¥1,500");
    expect(majorUnits(1500, "JPY")).toBe(1500);
    expect(majorUnits(1500, "gbp")).toBe(15);
    expect(formatMoney(1500, "zzzz", GB)).toBe("15.00 ZZZZ");
    expect(formatMoney(1500, "zzzz-jpy", GB)).toBe("15.00 ZZZZ-JPY");
  });

  it("addresses: laid out the way their own country writes them", () => {
    const uk = { line1: "10 Downing Street", city: "London", postalCode: "SW1A 2AA", country: "GB" };
    const us = { line1: "1600 Pennsylvania Ave NW", city: "Washington", region: "DC", postalCode: "20500", country: "us" };
    expect(formatAddress(uk, GB)).toEqual(["10 Downing Street", "London", "SW1A 2AA"]);
    expect(formatAddress(uk, US)).toEqual(["10 Downing Street", "London", "SW1A 2AA", "United Kingdom"]);
    expect(formatAddress(us, US)).toEqual(["1600 Pennsylvania Ave NW", "Washington, DC 20500"]);
    expect(formatAddress(us, GB)).toEqual(["1600 Pennsylvania Ave NW", "Washington, DC 20500", "United States"]);
  });

  it("addresses: Canada, Australia, New Zealand, Ireland and blank lines", () => {
    const ca = { line1: "1 Main St", line2: " ", city: "Montréal", region: "QC", postalCode: "H2X 1Y4", country: "CA" };
    expect(formatAddress(ca, { locale: "en-CA", timeZone: "America/Toronto" })).toEqual(["1 Main St", "Montréal QC H2X 1Y4"]);
    const au = { line1: "1 George St", city: "Sydney", region: "NSW", postalCode: "2000", country: "AU" };
    expect(formatAddress(au, { locale: "en-AU", timeZone: "Australia/Sydney" })).toEqual(["1 George St", "Sydney NSW 2000"]);
    const nz = { line1: "1 Queen St", line2: "Level 2", city: "Auckland", postalCode: "1010", country: "NZ" };
    expect(formatAddress(nz, { locale: "en-NZ", timeZone: "Pacific/Auckland" })).toEqual(["1 Queen St", "Level 2", "Auckland 1010"]);
    const ie = { line1: "1 O'Connell St", city: "Dublin", region: "Co. Dublin", postalCode: "D01 F5P2", country: "IE" };
    expect(formatAddress(ie, GB)).toEqual(["1 O'Connell St", "Dublin", "Co. Dublin", "D01 F5P2", "Ireland"]);
    const usNoCity = { line1: "PO Box 1", city: "", region: "NY", postalCode: "10001", country: "US" };
    expect(formatAddress(usNoCity, US)).toEqual(["PO Box 1", "NY 10001"]);
    expect(formatAddress({ ...uk(), country: "Q1" }, GB).at(-1)).toBe("Q1");
  });
});

function uk() {
  return { line1: "1 High St", city: "York", postalCode: "YO1 1AA", country: "GB" };
}

describe("the reader's own calendar and clock", () => {
  it("the same instant is a different day in Sydney and in London", () => {
    const late = new Date("2027-01-15T23:30:00Z");
    expect(formatDate(late, GB)).toBe("15 January 2027");
    expect(formatDate(late, { locale: "en-AU", timeZone: "Australia/Sydney" })).toBe("16 January 2027");
  });

  it("summer time is named, in London and New York", () => {
    const summer = new Date("2027-07-01T12:00:00Z");
    expect(formatTime(summer, GB)).toBe("13:00 BST");
    expect(plain(formatTime(summer, US))).toBe("8:00 AM EDT");
  });

  it("takes text (from the queue's plain JSON) and numbers, and refuses what is not a date", () => {
    expect(formatDate("2027-01-15T14:05:00.000Z", GB)).toBe("15 January 2027");
    expect(formatDate(AT.getTime(), GB)).toBe("15 January 2027");
    expect(() => formatDate("not a date", GB)).toThrow(/not a date/);
  });

  it("defaults: the app's region and time zone, and the fixed record context", () => {
    expect(DEFAULT_LOCALE_CONTEXT).toEqual({ locale: "en-GB", timeZone: "Europe/London" });
    expect(formatDate(AT)).toBe("15 January 2027");
    expect(formatMoney(999, "usd")).toBe("US$9.99");
    expect(formatTime(AT)).toBe("14:05 GMT");
    expect(formatDateTime(AT)).toBe("15 Jan 2027, 14:05 GMT");
    expect(formatNumber(1000)).toBe("1,000");
    expect(formatAddress(uk())).toEqual(["1 High St", "York", "YO1 1AA"]);
    expect(formatDate(new Date("2027-07-01T23:30:00Z"), RECORD_LOCALE_CONTEXT)).toBe("1 July 2027");
  });
});
