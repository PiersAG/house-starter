// Client account view — GENERATED from the registry, filtered to client-scoped
// settings (settings-registry-spec §5). A client manages only their own
// preferences here (e.g. notification channels); the value is stored at client
// scope and wins over the owner value for this client. While no client-scoped
// capability is enabled (comms is flag-off by default) this view is empty by
// design, not broken.

import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { catalogDb } from "@/lib/catalog";
import { getTenantDb } from "@/lib/tenant-context";
import { buildClientSettingsView } from "@/lib/settings/service";
import { EmptyState } from "@/components/ui/EmptyState";
import { SettingControl } from "@/app/dashboard/settings/SettingControl";
import { SettingRow } from "@/app/dashboard/settings/dto";
import { csrfTokenFor } from "@/lib/csrf";
import { requestLocaleContext, storedLocale } from "@/lib/locale/resolve";
import { BrowserTimeZone, RegionForm } from "./RegionForm";

export const metadata = { title: "Your preferences" };

export default async function AccountPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");

  const view = await buildClientSettingsView(
    { tenant: await getTenantDb(), catalog: catalogDb },
    session.user.id,
  );
  const isEmpty = view.length === 0;
  const csrfToken = csrfTokenFor(session) ?? "";
  // Region and time zone (issue 522): what is stored, else what this browser says, else the default.
  const stored = await storedLocale(catalogDb, session.user.id);
  const reader = await requestLocaleContext(catalogDb, session.user.id);
  const timeZones = Intl.supportedValuesOf("timeZone");
  if (!timeZones.includes(reader.timeZone)) timeZones.unshift(reader.timeZone);

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col p-4 sm:p-6">
      <header className="border-b border-border pb-4">
        <h1 className="text-xl font-semibold text-text-primary">Your preferences</h1>
        <p className="mt-1 text-sm text-text-secondary">
          Preferences that apply to your account.
        </p>
        <p className="mt-2 text-sm">
          <Link href="/account/privacy" className="font-medium text-link underline">
            Your data: download it or delete your account
          </Link>
        </p>
      </header>

      <section className="mt-8" aria-labelledby="region-heading">
        <h2 id="region-heading" className="text-sm font-medium uppercase tracking-wide text-text-secondary">
          Region and time zone
        </h2>
        <RegionForm
          locale={reader.locale}
          timeZone={reader.timeZone}
          timeZones={timeZones}
        />
        {stored.timeZone ? null : <BrowserTimeZone />}
      </section>

      {isEmpty ? (
        <div className="mt-8">
          <EmptyState
            level={2}
            title="No other preferences yet"
            description="Preference options will appear here as features that use them are switched on."
          />
        </div>
      ) : (
        view.map((cap) => (
          <section key={cap.capability} className="mt-8" aria-label={cap.capability}>
            {cap.groups.map((grp) => (
              <div key={grp.functionalGroup} className="mt-4">
                <h2 className="text-sm font-medium uppercase tracking-wide text-text-secondary">
                  {grp.functionalGroup}
                </h2>
                <div className="mt-1">
                  {grp.settings.map((setting) => (
                    <SettingControl
                      key={setting.key}
                      setting={SettingRow.from(setting)}
                      scope="client"
                      csrfToken={csrfToken}
                    />
                  ))}
                </div>
              </div>
            ))}
          </section>
        ))
      )}
    </main>
  );
}
