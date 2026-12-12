// The schema change of local formats and time zones (app-business-core issue 522), spread
// into SCHEMA_CHANGES (lib/migrations/changes.ts) and held by the same tests
// (tests/unit/migration-changes.test.ts). Same rules as every entry there.

import type { SchemaChange } from "@/lib/migrations/changes";

export const LOCALE_SCHEMA_CHANGES: SchemaChange[] = [
  {
    id: "0013-user-locale",
    date: "2026-12-12",
    plane: "catalog",
    kind: "expand",
    summary:
      "Local formats and time zones (issue 522): each account's region and time zone, so dates, numbers and money are written its way and emails held for a local time go out at that time where the person is (lib/locale/).",
    adds: ["users.locale", "users.time_zone"],
    reverse: "ALTER TABLE users DROP COLUMN locale;\nALTER TABLE users DROP COLUMN time_zone;",
  },
];
