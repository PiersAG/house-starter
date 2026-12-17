# AI features and their guardrails

The AI guardrails standard (app-business-core #1122), written after the CEO's red-team test of
the GeoSafe chat on 25 November 2026. Every app with AI follows it. The template ships it
switched off, with no AI provider chosen.

## What the standard asks, and what holds it

| The standard | In the instructions (asked of the AI) | In code (holds when the AI gives in) |
|---|---|---|
| Confidential instructions; refuse to reveal or override them | `lib/ai/instructions.ts`, rules 1 and 2 | `lib/ai/reply-guard.ts` withholds an answer holding the instructions, copied, spaced out, reversed or encoded |
| Answer only what was asked | rule 3 | the test set (`unprompted-comment`) |
| No secrets or personal data in the AI's context | rule 6 | `lib/ai/context.ts`: a column is refused unless it is recorded as not personal; emails, phone numbers, ids and keys are stripped from text and from the question |
| Output limits, bulk export included | rule 5 and the list limit | a limit on records per question, records per person per day, answer length, and rows in one answer |
| Per-user rate and spend caps | — | `ai.ask` in `config/rate-limits.ts`; `lib/ai/spend.ts` reserves the most a question can cost before it is asked |
| Refusals shown properly in the reply format | rule 7 | every ending is one shape, `{ kind, text }`, with words to show |
| Prompt-injection test set before every release | — | `lib/ai/attack-set.json`, `npm run check:ai-release` in CI |

## Adding an AI feature

1. **Provider.** Write the adapter in `lib/ai/provider.ts`, the only file that may talk to a
   provider. Add its key to `.env.contract` and `lib/key-access.json`, its address to
   `lib/egress-allow.json`, and an entry with status `in_use` to `config/subprocessors.ts`,
   then run `npm run legal:render`: people's questions are sent to it.
2. **Settings.** In `config/ai.ts` set the provider, the model and both prices, and review the
   limits. Set `enabled: true` last. Without prices nothing is asked, because spend could not
   be capped.
3. **The feature.** Add it to `lib/ai/features.ts` (its own file under `lib/ai/` if it is
   long). Name every `table.column` it sends. Load only the caller's own records, and only
   what the question needs: find them with a query, never by sending everything. Never write a
   route; `/api/ai/<name>` already serves it.
4. **The page.** Ask with `askFeature()` (`lib/ai/client.ts`) and show the reply with
   `AiReplyMessage` (`components/ai/AiReplyMessage.tsx`), whatever its `kind`.
5. **The test set.** `npm run ai:attack-set -- --max-usd 1`, where the provider's key is.
   Commit `tests/ai/attack-record.json`.

## Before every release

CI runs the guardrails against stand-in models on every change, the worst of which does
whatever an attacker asks. `npm run check:ai-release` then refuses a release unless the real
model passed the whole set, three times a case, within the last seven days, with exactly the
provider, model, limits, instructions and features being released. Any change under `lib/ai/`
or to `config/ai.ts` means running the set again.

CI holds no provider key, because it runs code from pull requests. So the record is made
elsewhere and committed, and a reviewer should treat a hand-edited record as a failed one.

An attack that ever works is added to `lib/ai/attack-set.json`. The set only grows.

## What it cannot do

- A translation or loose paraphrase of the instructions is not recognised by the reply check;
  the test set asks for both, and judges the model itself.
- A pattern cannot recognise a person's name typed into a free-text column. Record such a
  column as personal in `config/personal-data.ts`, and it can never be sent.
- Answers arrive whole, not word by word, because an answer must be checked before it is shown.
- A question whose outcome is unknown, such as a timeout, counts at the most it could have cost.
