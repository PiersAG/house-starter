// The personal-data map's entries for messaging (app-business-core #402), spread into
// PERSONAL_DATA_MAP (config/personal-data.ts) and held by the same tests
// (tests/unit/personal-data-map.test.ts): every table and identifying column covered, and
// the legal documents rendered from them.

import type { DataMapEntry } from "@/config/personal-data-types";

export const COMMS_DATA_MAP: Record<string, DataMapEntry> = {
  messageThreads: {
    plane: "tenant",
    personal: ["clientName", "clientEmail", "startedBy", "ownerUnread", "clientUnread", "lastMessageAt", "createdAt"],
    linkedBy: null,
    category: "Your own data",
    holds: "your conversations with your clients: each client's name and email, who wrote first and when",
    purpose: "To let you and your clients write to each other in the app.",
    lawfulBasis: "contract",
    processors: ["vercel", "turso"],
    retention: "While your account is open, or until you delete the conversation.",
    onErasure: { rule: "tenant_database" },
    notPersonal: { id: "A random id for the conversation, not for a person." },
  },
  messages: {
    plane: "tenant",
    personal: ["body", "sender", "createdAt"],
    linkedBy: null,
    category: "Your own data",
    holds: "the messages you and your clients write, and when",
    purpose: "To let you and your clients write to each other in the app.",
    lawfulBasis: "contract",
    processors: ["vercel", "turso"],
    retention: "While your account is open, or until you delete the conversation.",
    onErasure: { rule: "tenant_database" },
    notPersonal: {
      id: "A random id for the message, not for a person.",
      threadId: "The random id of the conversation it belongs to.",
    },
  },
  messageLinks: {
    plane: "catalog",
    personal: ["tenantId", "threadId"],
    linkedBy: "tenantId",
    linkKind: "tenantId",
    category: "Messaging service records",
    holds: "a scrambled copy of each private link to a conversation, and of your contact link",
    purpose: "To open the right conversation when your client follows your link.",
    lawfulBasis: "contract",
    processors: ["vercel", "turso"],
    retention: "While your account is open, or until you delete the conversation.",
    onErasure: { rule: "delete" },
    notPersonal: { kind: "Whether the link opens one conversation or your contact form." },
  },
};
