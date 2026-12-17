// POST /api/ai/[feature] — a signed-in person asks one of the app's AI features a question
// (app-business-core issue 1122, the AI guardrails standard; docs/ai-guardrails.md). The one
// door to the AI: an app adds a feature to lib/ai/features.ts and writes no route of its own,
// so none can be built without the guardrails.
//
// Off (config/ai.ts) → 404 before anything else, and an unknown feature answers the same.
// Every other ending carries an AiReply: 200 for an answer AND for a refusal, 429 for a spend
// cap, 503 when the AI cannot be reached. Signed-in answers are never stored (dtoJson).

import { NextResponse } from "next/server";
import { z } from "zod";
import { aiConfig } from "@/config/ai";
import { withRouteLimit } from "@/lib/abuse/route-limit";
import { sessionAccount } from "@/lib/abuse/session-account";
import { askAi } from "@/lib/ai/ask";
import { AI_FEATURES } from "@/lib/ai/features";
import { databaseBudget } from "@/lib/ai/spend";
import { auth } from "@/lib/auth";
import { enforcePaidApi } from "@/lib/billing/enforce";
import { catalogDb } from "@/lib/catalog";
import { verifyCsrf } from "@/lib/csrf";
import { defineDto, dtoJson } from "@/lib/dto";
import { recordError } from "@/lib/observability/error-log";
import { withRequestLog } from "@/lib/observability/with-request-log";
import { requireTenantId } from "@/lib/tenant-context";
import { firstIssue, textField } from "@/lib/validation/input";

export const runtime = "nodejs";
const ROUTE = "/api/ai/[feature]";

const QuestionBody = z.object({
  question: textField({ min: 1, max: aiConfig.limits.maxQuestionChars, multiline: true }),
});

const ReplyResponse = defineDto({
  kind: z.enum(["answer", "refused", "limit", "unavailable"]),
  text: z.string(),
});

const STATUS = { answer: 200, refused: 200, limit: 429, unavailable: 503 } as const;

async function handlePOST(request: Request, context: { params: Promise<{ feature: string }> }): Promise<Response> {
  const notFound = () => NextResponse.json({ error: "Not found." }, { status: 404 });
  if (!aiConfig.enabled) return notFound();
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
  const forged = verifyCsrf(request, session);
  if (forged) return forged;
  const { feature: name } = await context.params;
  const feature = AI_FEATURES.find((f) => f.name === name);
  if (!feature) return notFound();
  const unpaid = await enforcePaidApi(catalogDb, userId, `/api/ai/${feature.name}`);
  if (unpaid) return unpaid;
  const parsed = QuestionBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: firstIssue(parsed.error) }, { status: 400 });

  const reply = await askAi(feature, { userId, tenantId: await requireTenantId() }, parsed.data.question, {
    budget: databaseBudget(catalogDb, userId, aiConfig),
    report: (message, err) =>
      recordError({
        message: `${ROUTE}: ${message}`,
        stack: err instanceof Error ? (err.stack ?? err.message) : null,
        route: ROUTE,
        method: "POST",
      }),
  });
  return dtoJson(ReplyResponse, reply, { status: STATUS[reply.kind] });
}

export const POST = withRequestLog(ROUTE, withRouteLimit("ai.ask", handlePOST, { account: sessionAccount }));
