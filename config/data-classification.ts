// Data classification — every column of every table, and how far it may travel
// (app-business-core issue 445 SEC.28, ASVS V8.1/V8.3; Matt Murphy #31).
//
// Four classes:
//   public    — fine for anyone to see (the settings registry's own text).
//   personal  — the customer's own data: shown to the account it belongs to,
//               never to another.
//   internal  — server bookkeeping (database addresses, payment-provider ids,
//               logs, counters, revocation lists): never sent to a browser.
//   secret    — credential material: stored only hashed or sealed, never sent
//               to a browser, never logged.
//
// What holds it:
//   * tests/unit/data-classification.test.ts — every column in lib/schema.ts is
//     listed here exactly once (a new column fails until it is classified), and
//     every secret column's storage is checked against the code that writes it;
//   * tests/unit/data-boundary.test.ts — no response body and no client
//     component's props carries an internal or secret field, or a whole row;
//   * tests/e2e/payload-audit.spec.ts — the real pages (their React Server
//     Components payload) and API answers, signed in, carry none of them.
//
// A builder adding a table adds its columns here in the same change.

export type DataClass = "public" | "personal" | "internal" | "secret";

/** How a secret column is kept at rest. */
export type SecretStorage = "bcrypt" | "sha256" | "sealed";

export type ColumnClass =
  | { class: "public" | "personal" | "internal" }
  | { class: "secret"; storedAs: SecretStorage; writer: string };

const pub = { class: "public" } as const;
const own = { class: "personal" } as const;
const internal = { class: "internal" } as const;

/** Keyed by the table's export name in lib/schema.ts, then the column's property name. */
export const DATA_CLASSIFICATION: Record<string, Record<string, ColumnClass>> = {
  tenants: {
    id: internal,
    dbUrl: internal,
    dbAuthToken: { class: "secret", storedAs: "sealed", writer: "lib/tenant/provisioner.ts" },
    provisioner: internal,
    label: internal,
    createdAt: internal,
  },
  users: {
    id: own,
    email: own,
    passwordHash: { class: "secret", storedAs: "bcrypt", writer: "lib/users.ts" },
    name: own,
    tenantId: own,
    role: own,
    createdAt: own,
    sessionsValidFrom: internal,
    deactivatedAt: internal,
    deletionDueAt: own,
    signupPendingSince: internal,
    // Issue 522: the account's own region and time zone, shown back to them on /account.
    locale: own,
    timeZone: own,
  },
  revokedSessions: { id: internal, jti: internal, userId: internal, revokedAt: internal },
  // Issues 506, 519, 741: one row per signed-in device. The owner sees their own
  // devices (label, country, last used) on the security page.
  userSessions: {
    id: internal,
    userId: internal,
    deviceId: internal,
    deviceLabel: own,
    country: own,
    latitude: internal,
    longitude: internal,
    startedAt: own,
    lastSeenAt: own,
    riskScore: internal,
    endedAt: internal,
    endReason: internal,
  },
  subscriptions: {
    id: internal,
    userId: internal,
    stripeCustomerId: internal,
    stripeSubscriptionId: internal,
    status: own,
    priceId: internal,
    currentPeriodEnd: own,
    trialEndsAt: own,
    pastDueAt: own,
    createdAt: internal,
    updatedAt: internal,
  },
  stripeEvents: { id: internal, processedAt: internal, status: internal, claimedAt: internal },
  billingInvoices: {
    stripeInvoiceId: internal,
    stripeCustomerId: internal,
    userId: internal,
    status: own,
    amountPaid: own,
    amountDue: own,
    currency: own,
    attemptCount: internal,
    hostedInvoiceUrl: own,
    paidAt: own,
    lastFailedAt: own,
    dunningEmailsSent: internal,
    receiptSentAt: internal,
    updatedAt: internal,
  },
  billingDisputes: {
    stripeDisputeId: internal,
    stripeChargeId: internal,
    stripeCustomerId: internal,
    amount: internal,
    currency: internal,
    reason: internal,
    status: internal,
    evidenceDueBy: internal,
    openedAt: internal,
    closedAt: internal,
    updatedAt: internal,
  },
  passwordResetTokens: {
    id: internal,
    userId: internal,
    tokenHash: { class: "secret", storedAs: "sha256", writer: "lib/password-reset.ts" },
    expiresAt: internal,
    usedAt: internal,
    createdAt: internal,
  },
  settingDefinitions: {
    key: pub,
    capability: pub,
    functionalGroup: pub,
    label: pub,
    description: pub,
    valueType: pub,
    enumValues: pub,
    factoryDefault: pub,
    bounds: pub,
    ownerEditable: pub,
    clientScoped: pub,
    requiresFlag: internal,
    operatorOnly: internal,
  },
  settingValues: {
    key: own,
    scope: own,
    clientId: internal,
    value: own,
    version: own,
    updatedAt: own,
  },
  operatorSettingValues: { key: internal, value: internal, updatedAt: internal },
  errorEvents: {
    id: internal,
    occurredAt: internal,
    message: internal,
    stack: internal,
    route: internal,
    method: internal,
    digest: internal,
    context: internal,
    requestId: internal,
    level: internal,
  },
  // S12 (issues 503, 796, 806): server records about requests and actions.
  // Ids and event names only; never shown to a browser.
  logEvents: {
    id: internal,
    occurredAt: internal,
    level: internal,
    event: internal,
    requestId: internal,
    route: internal,
    method: internal,
    status: internal,
    durationMs: internal,
    userId: internal,
    tenantId: internal,
    action: internal,
    fields: internal,
  },
  auditEvents: {
    id: internal,
    occurredAt: internal,
    action: internal,
    actor: internal,
    subjectUserId: internal,
    tenantId: internal,
    target: internal,
    before: internal,
    after: internal,
    requestId: internal,
  },
  tenantAccessEvents: {
    id: internal,
    occurredAt: internal,
    tenantId: internal,
    sessionTenantId: internal,
    userId: internal,
    requestId: internal,
    route: internal,
    crossTenant: internal,
  },
  credentialEvents: {
    id: internal,
    occurredAt: internal,
    event: internal,
    credential: internal,
    tenantId: internal,
    service: internal,
    access: internal,
    ip: internal,
    expiresAt: internal,
  },
  accessGrants: {
    id: internal,
    userId: internal,
    type: internal,
    note: internal,
    grantedBy: internal,
    grantedAt: internal,
    expiresAt: internal,
  },
  userMfaTotp: {
    id: internal,
    userId: internal,
    secretCiphertext: { class: "secret", storedAs: "sealed", writer: "lib/mfa/enrollment.ts" },
    secretIv: { class: "secret", storedAs: "sealed", writer: "lib/mfa/enrollment.ts" },
    secretTag: { class: "secret", storedAs: "sealed", writer: "lib/mfa/enrollment.ts" },
    confirmedAt: own,
    lastUsedStep: internal,
    failedAttempts: internal,
    createdAt: internal,
  },
  userMfaRecoveryCodes: {
    id: internal,
    userId: internal,
    codeHash: { class: "secret", storedAs: "sha256", writer: "lib/mfa/recovery-codes.ts" },
    usedAt: internal,
    createdAt: internal,
  },
  tenantMeta: { id: internal, tenantId: own, label: own, createdAt: own },
  recordEvents: {
    id: internal,
    entity: internal,
    entityKey: internal,
    version: internal,
    action: internal,
    data: internal,
    actor: internal,
    occurredAt: internal,
  },
  // Account deletion and retention (issues 722, 745, 791): server records only.
  retainedRecords: {
    id: internal,
    sourceTable: internal,
    recordKey: internal,
    subjectUserId: internal,
    data: internal,
    legalBasis: internal,
    clockStartedAt: internal,
    expiresAt: internal,
  },
  erasures: { userId: internal, tenantId: internal, requestedAt: internal, erasedAt: internal },
  // Issues 358, 857: databases waiting for the factory's sweep. Ids only.
  tenantOrphans: { tenantId: internal, reason: internal, recordedAt: internal, clearedAt: internal },
  // Issue 786: the background job queue. The payload is sealed (it can carry a sign-in or a
  // private link); a job's state reaches only the person it works for (/api/jobs/[id]).
  jobs: {
    id: own,
    kind: own,
    idempotencyKey: internal,
    userId: internal,
    payload: { class: "secret", storedAs: "sealed", writer: "lib/jobs/seal.ts" },
    status: own,
    attempts: own,
    maxAttempts: internal,
    runAfter: internal,
    lockedUntil: internal,
    lastError: internal,
    notify: internal,
    createdAt: own,
    updatedAt: internal,
    finishedAt: own,
  },
  // Issue 757: the email provider's delivery reports. No address or content.
  emailEvents: { id: internal, receivedAt: internal, type: internal, messageId: internal, bounceKind: internal },
  // Issue 1122: what each AI question cost, for the spend caps. Never the question or the answer.
  aiUsage: {
    id: internal,
    userId: internal,
    feature: internal,
    model: internal,
    records: internal,
    inputTokens: internal,
    outputTokens: internal,
    costMicros: internal,
    settled: internal,
    createdAt: internal,
  },
  billableEvents: { id: internal, userId: internal, action: own, quantity: own, occurredAt: own },
  // Issue 379: credits bought and spent. The account sees its own balance; Stripe's ids stay on the server.
  creditLedger: { id: internal, userId: internal, delta: own, reason: own, ref: internal, createdAt: own },
  // Client payments (issue 401). The request's own id is the owner's handle on it (the
  // board's "make payment link" button names it); Stripe's ids stay on the server.
  paymentAccounts: {
    tenantId: internal,
    stripeAccountId: internal,
    chargesEnabled: own,
    payoutsEnabled: own,
    detailsSubmitted: own,
    disabledReason: own,
    createdAt: internal,
    updatedAt: internal,
  },
  paymentLinks: {
    tokenHash: { class: "secret", storedAs: "sha256", writer: "lib/payments/links.ts" },
    tenantId: internal,
    requestId: internal,
    createdAt: internal,
  },
  paymentEvents: { id: internal, status: internal, claimedAt: internal },
  paymentRequests: {
    id: own,
    clientName: own,
    clientEmail: own,
    description: own,
    amount: own,
    currency: own,
    recurringInterval: own,
    linkedRef: own,
    repeatOf: own,
    status: own,
    stripeProductId: internal,
    stripePriceId: internal,
    checkoutSessionId: internal,
    checkoutUrl: internal,
    checkoutExpiresAt: internal,
    stripeSubscriptionId: internal,
    stripeInvoiceId: internal,
    paymentIntentId: internal,
    fee: own,
    net: own,
    paidAt: own,
    linkIssuedAt: own,
    createdAt: own,
    updatedAt: internal,
  },
  // Messaging (issue 402). The conversation's id is the owner's handle on it; the client's
  // email address is shown only as "has one" on the page.
  messageLinks: {
    tokenHash: { class: "secret", storedAs: "sha256", writer: "lib/comms/links.ts" },
    tenantId: internal,
    kind: internal,
    threadId: internal,
    createdAt: internal,
  },
  messageThreads: {
    id: own,
    clientName: own,
    clientEmail: own,
    startedBy: own,
    ownerUnread: own,
    clientUnread: own,
    lastMessageAt: own,
    createdAt: own,
    updatedAt: internal,
  },
  messages: { id: own, threadId: own, sender: own, body: own, createdAt: own },
  // Booking (issue 371). Everything in the owner's own database is theirs; the private links are
  // stored only as hashes.
  bookingLinks: {
    tokenHash: { class: "secret", storedAs: "sha256", writer: "lib/booking/links.ts" },
    tenantId: internal,
    kind: internal,
    clientId: internal,
    createdAt: internal,
  },
  bookingServices: { id: own, name: own, durationMin: own, price: own, currency: own, capacity: own, active: own, createdAt: own },
  bookingRules: {
    id: own,
    weekday: own,
    startMin: own,
    endMin: own,
    timeZone: own,
    mode: own,
    locationType: own,
    locationDetail: own,
    bufferBeforeMin: own,
    bufferAfterMin: own,
    serviceId: own,
    createdAt: own,
  },
  bookingBlocks: { id: own, starts: own, ends: own, note: own, createdAt: own },
  bookingClients: { id: own, name: own, email: own, createdAt: own },
  bookings: {
    id: own,
    ownerId: internal,
    serviceId: own,
    clientId: own,
    clientName: own,
    clientEmail: own,
    clientTimeZone: own,
    starts: own,
    ends: own,
    busyFrom: internal,
    busyTo: internal,
    capacity: own,
    status: own,
    mode: own,
    locationType: own,
    locationDetail: own,
    holdUntil: own,
    paymentRequestId: internal,
    refund: own,
    cancelledBy: own,
    createdAt: own,
    updatedAt: internal,
  },
};
