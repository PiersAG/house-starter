// Billing emails the webhook sends (bundle S13, PiersAG/app-business-core):
//
//   • paymentReceiptTemplate   — after every successful charge (#788, Matt Murphy #231:
//                                "send the receipt").
//   • paymentFailedTemplate    — the three-email failed-payment sequence (#753, Matt
//                                Murphy #136: "your payment failed here's how to
//                                update your card"), one per Stripe payment attempt.
//   • disputeOpenedTemplate    — to the app's owner when a customer disputes a charge
//                                (#370), with the evidence deadline.
//
// Built with the `html` tag (./html.ts, issue 758): every value from Stripe or the
// customer is escaped as text, and the only links are the template's own, through
// `safeUrl` (http(s) only).

import type { EmailTemplate } from "@/lib/email/send";
import { html, safeUrl, type SafeHtml } from "@/lib/email/templates/html";
import { renderLayout } from "@/lib/email/templates/layout";
import { formatDate, formatMoney, formatNumber } from "@/lib/locale/format";

function button(url: string, label: string): SafeHtml {
  return html`<p style="margin:0 0 24px"><a href="${safeUrl(url)}" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-size:15px">${label}</a></p>`;
}

// ── Receipt ──────────────────────────────────────────────────────────────────

export interface PaymentReceiptData {
  appName: string;
  amount: number;
  currency: string;
  paidAt: Date | string;
  /** Stripe's hosted invoice page (the formal invoice and receipt), when known. */
  invoiceUrl: string | null;
  /** Set for a credit top-up (issue 379): the credits the payment added. */
  credits?: number;
}

export const paymentReceiptTemplate: EmailTemplate<PaymentReceiptData> = {
  name: "payment-receipt",
  render({ appName, amount, currency, paidAt, invoiceUrl, credits }, reader) {
    const money = formatMoney(amount, currency, reader);
    const day = formatDate(paidAt, reader);
    const what = credits ? `${credits} credits have been added to your account.` : "Your subscription is active.";
    const subject = `Receipt: ${money} paid to ${appName}`;
    const bodyHtml = html`
      <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">Thank you — payment received</h1>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6">We received your payment of <strong>${money}</strong> for
        ${appName} on ${day}. ${what}</p>
      ${invoiceUrl ? button(invoiceUrl, "View your invoice") : null}
      <p style="margin:0;font-size:13px;line-height:1.6;color:#52525b">Keep this email for your records.</p>`;
    const text = [
      "Thank you — payment received",
      "",
      `We received your payment of ${money} for ${appName} on ${day}. ${what}`,
      ...(invoiceUrl ? ["", `Your invoice: ${invoiceUrl}`] : []),
      "",
      "Keep this email for your records.",
    ].join("\n");
    return {
      subject,
      html: renderLayout({ title: subject, bodyHtml, previewText: subject }),
      text,
    };
  },
};

// ── Failed payment: a sequence of three ──────────────────────────────────────

/** The sequence is three emails long (Matt Murphy #136); a fourth attempt sends nothing. */
export const DUNNING_EMAILS = 3;

export interface PaymentFailedData {
  appName: string;
  /** Which email of the sequence this is: 1, 2 or 3. */
  step: 1 | 2 | 3;
  amount: number;
  currency: string;
  /** Where the customer updates their card (the app's billing page). */
  updateCardUrl: string;
  /** Stripe's hosted page where this invoice can be paid now with any card. */
  payNowUrl: string | null;
  /** When Stripe will try the card again, if it will. */
  nextAttemptAt: Date | string | null;
}

const FAILED_SUBJECT: Record<1 | 2 | 3, string> = {
  1: "Your payment failed — please update your card",
  2: "Reminder: your payment is still outstanding",
  3: "Final notice: update your card to keep your account",
};

export const paymentFailedTemplate: EmailTemplate<PaymentFailedData> = {
  name: "payment-failed",
  render({
    appName,
    step,
    amount,
    currency,
    updateCardUrl,
    payNowUrl,
    nextAttemptAt,
  }, reader) {
    const money = formatMoney(amount, currency, reader);
    const subject = `${FAILED_SUBJECT[step]} (${appName})`;
    const retry = nextAttemptAt
      ? `We will try your card again on ${formatDate(nextAttemptAt, reader)}.`
      : "We will not try your card again automatically.";
    const lead =
      step === 1
        ? `We couldn't take your payment of ${money} for ${appName}. This usually means the card has expired, been replaced, or the bank declined it.`
        : step === 2
          ? `Your payment of ${money} for ${appName} still hasn't gone through.`
          : `This is our last reminder: your payment of ${money} for ${appName} has failed again, and your access will be paused if it isn't paid.`;
    const bodyHtml = html`
      <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">${FAILED_SUBJECT[step]}</h1>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6">${lead}</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6">Here's how to fix it: open your billing page and update your card. It takes a minute. ${retry}</p>
      ${button(updateCardUrl, "Update your card")}
      ${payNowUrl ? html`<p style="margin:0 0 16px;font-size:15px;line-height:1.6">Or <a href="${safeUrl(payNowUrl)}" style="color:#2563eb">pay this invoice now</a> with any card.</p>` : null}
      <p style="margin:0;font-size:13px;line-height:1.6;color:#52525b">If you've already updated your card, you can ignore this email.</p>`;
    const text = [
      FAILED_SUBJECT[step],
      "",
      lead,
      "",
      `Here's how to fix it: open your billing page and update your card. ${retry}`,
      updateCardUrl,
      ...(payNowUrl
        ? ["", `Or pay this invoice now with any card: ${payNowUrl}`]
        : []),
      "",
      "If you've already updated your card, you can ignore this email.",
    ].join("\n");
    return {
      subject,
      html: renderLayout({ title: subject, bodyHtml, previewText: lead }),
      text,
    };
  },
};

// ── Dispute opened (to the owner) ────────────────────────────────────────────

export interface DisputeOpenedData {
  appName: string;
  amount: number;
  currency: string;
  /** Stripe's reason code, e.g. "fraudulent", "product_not_received". */
  reason: string;
  /** Last day to send evidence; after it the dispute is lost by default. */
  evidenceDueBy: Date | string | null;
  disputeId: string;
  /** Disputes opened in the last 90 days, this one included. */
  disputes90d: number;
  /** Paid invoices in the same 90 days. */
  paidInvoices90d: number;
}

/** Card networks start monitoring a merchant near 0.75% disputes; warn at it. */
export const DISPUTE_RATE_WARNING = 0.0075;

export const disputeOpenedTemplate: EmailTemplate<DisputeOpenedData> = {
  name: "dispute-opened",
  render({
    appName,
    amount,
    currency,
    reason,
    evidenceDueBy,
    disputeId,
    disputes90d,
    paidInvoices90d,
  }, reader) {
    const money = formatMoney(amount, currency, reader);
    const due = evidenceDueBy
      ? formatDate(evidenceDueBy, reader)
      : "the date shown in Stripe";
    const rate = paidInvoices90d > 0 ? disputes90d / paidInvoices90d : 1;
    const ratePct = formatNumber(rate, reader, { style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const warn = rate >= DISPUTE_RATE_WARNING;
    const subject = `Action needed by ${due}: a customer disputed ${money} (${appName})`;
    const rateLine = `Disputes in the last 90 days: ${disputes90d} of ${paidInvoices90d} paid invoices (${ratePct}).${
      warn
        ? " That is at or above 0.75%, the level at which card networks start monitoring an account."
        : ""
    }`;
    const bodyHtml = html`
      <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">A customer disputed a payment</h1>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6">A charge of <strong>${money}</strong> to ${appName} was disputed
        with the customer's bank (reason: ${reason}). The money has been held back
        until the dispute is decided.</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6"><strong>Send evidence or accept it by ${due}.</strong> After that the
        dispute is lost automatically. The steps are in the app's dispute runbook
        (docs/billing-disputes.md).</p>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6">${rateLine}</p>
      <p style="margin:0;font-size:13px;line-height:1.6;color:#52525b">Stripe dispute: ${disputeId}</p>`;
    const text = [
      "A customer disputed a payment",
      "",
      `A charge of ${money} to ${appName} was disputed with the customer's bank (reason: ${reason}). The money has been held back until the dispute is decided.`,
      "",
      `Send evidence or accept it by ${due}. After that the dispute is lost automatically. The steps are in the app's dispute runbook (docs/billing-disputes.md).`,
      "",
      rateLine,
      "",
      `Stripe dispute: ${disputeId}`,
    ].join("\n");
    return {
      subject,
      html: renderLayout({ title: subject, bodyHtml, previewText: subject }),
      text,
    };
  },
};
