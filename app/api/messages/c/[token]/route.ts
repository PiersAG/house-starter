// GET/POST /api/messages/c/[token] — a client's private link (app-business-core issue 402;
// comms spec C6, C7). The client does not sign in: the token alone finds the workspace and
// the conversation (lib/comms/links.ts). A conversation link shows the messages and takes a
// reply; the workspace's contact link takes a new conversation and sends the client on to
// its own link. A form post is accepted from this app's own origin only
// (verifySameOrigin, lib/csrf.ts, issue 353) — the token in the address is the only key.

import { NextResponse } from "next/server";
import { z } from "zod";
import { catalogDb } from "@/lib/catalog";
import { getDb } from "@/lib/db";
import { verifySameOrigin } from "@/lib/csrf";
import { requireCapabilityForPath } from "@/lib/capabilities/guard";
import { getAppName } from "@/lib/branding";
import { CommsRefusal, clientReply, clientStart, openClientLink } from "@/lib/comms/service";
import { appMailer } from "@/lib/comms/notify";
import { reporter } from "@/lib/comms/route-context";
import { contactBody, notice, pageResponse, threadBody } from "@/lib/comms/client-page";
import { headerLocale, mergeLocale } from "@/lib/locale/resolve";
import type { LocaleContext } from "@/lib/locale/format";
import { recordError } from "@/lib/observability/error-log";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { parseQuery, queryField, rawField } from "@/lib/validation/input";

export const runtime = "nodejs";
const ROUTE = "/api/messages/c/[token]";

type Ctx = { params: Promise<{ token: string }> };

// The client has no account: the times on their page are written in their browser's region and
// their connection's time zone (issue 522).
function readerOf(request: Request): LocaleContext {
  return mergeLocale(headerLocale(request.headers));
}

async function render(
  token: string,
  appName: string,
  reader: LocaleContext,
  opts: { status?: number; error?: string | null; saved?: boolean } = {},
): Promise<Response> {
  const view = await openClientLink({ catalog: catalogDb, openTenant: getDb, appName }, token);
  const action = `/api/messages/c/${token}`;
  if (view.kind === "not_found") {
    return pageResponse(404, "Link not found", appName, notice("This link is not valid. Please check it, or ask the business to send it again."));
  }
  if (view.kind === "contact") {
    if (!view.open) return pageResponse(409, "Not taking messages", appName, notice("This business is not taking new messages here."));
    return pageResponse(opts.status ?? 200, `Message ${view.fromName}`, appName, contactBody({ fromName: view.fromName, action, error: opts.error ?? null }));
  }
  return pageResponse(
    opts.status ?? 200,
    "Your messages",
    appName,
    threadBody({ ...view, action, error: opts.error ?? null, saved: opts.saved === true, reader }),
  );
}

async function failure(err: unknown, method: string, appName: string): Promise<Response> {
  await recordError({
    message: `${ROUTE}: the client's page failed`,
    stack: err instanceof Error ? (err.stack ?? err.message) : String(err),
    route: ROUTE,
    method,
  });
  return pageResponse(502, "Please try again", appName, notice("Something went wrong just now. Please try the link again in a minute."));
}

const savedQuery = z.object({ saved: queryField });
const messageForm = z.object({ name: rawField, email: rawField, body: rawField, email_me: rawField });

async function handleGET(request: Request, context: Ctx): Promise<Response> {
  const denied = requireCapabilityForPath(new URL(request.url).pathname);
  if (denied) return denied;
  const { token } = await context.params;
  const appName = await getAppName();
  try {
    const asked = parseQuery(savedQuery, new URL(request.url).searchParams);
    return await render(token, appName, readerOf(request), { saved: asked.ok && asked.data.saved === "1" });
  } catch (err) {
    return failure(err, "GET", appName);
  }
}

async function handlePOST(request: Request, context: Ctx): Promise<Response> {
  const url = new URL(request.url);
  const denied = requireCapabilityForPath(url.pathname);
  if (denied) return denied;
  // A form from another website is refused: the client's browser posts only from this page.
  const forged = verifySameOrigin(request);
  if (forged) return forged;
  const { token } = await context.params;
  const appName = await getAppName();
  let form: z.infer<typeof messageForm>;
  try {
    form = messageForm.parse(Object.fromEntries(await request.formData()));
  } catch {
    return NextResponse.json({ error: "Send the form." }, { status: 400 });
  }
  const deps = { catalog: catalogDb, openTenant: getDb, origin: url.origin, appName, mailer: appMailer, report: reporter(ROUTE, "POST") };
  try {
    if (form.name !== undefined) {
      const { threadPath } = await clientStart(deps, token, {
        clientName: form.name,
        clientEmail: form.email ?? null,
        body: form.body ?? null,
      });
      return NextResponse.redirect(new URL(threadPath, url.origin), 303);
    }
    await clientReply(deps, token, { body: form.body, emailMe: form.email_me === "1" });
    return NextResponse.redirect(new URL(`/api/messages/c/${token}?saved=1`, url.origin), 303);
  } catch (err) {
    if (err instanceof CommsRefusal) {
      if (err.status === 404) return render(token, appName, readerOf(request));
      return render(token, appName, readerOf(request), { status: err.status, error: err.message });
    }
    return failure(err, "POST", appName);
  }
}

export const GET = withRequestLog(ROUTE, withRouteLimit("messages.client", handleGET));
export const POST = withRequestLog(ROUTE, withRouteLimit("messages.client", handlePOST));
