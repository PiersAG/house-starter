"use client";

// Tap to change (app-business-core issue 418) — the preview-only tool on the page.
// The rules (where it exists, what it sends and how) are in lib/tap-tool.ts.
// Mounted by app/layout.tsx only on a preview deployment and loaded on demand
// (components/tap-tool/TapToolLoader.tsx), so a live app never downloads it.
//
// Tap "Tap to change", tap parts of the page (use-tap-picks.ts), say what
// should change, and press "Send to the factory": the factory's "Type a change"
// box opens with the words filled in, for the owner to check and approve there.
// With no factory address for this tab, the words are copied instead.

import { useEffect, useState } from "react";
import { CloseIcon, PointerIcon } from "@/components/icons";
import {
  INSTRUCTION_MAX,
  RETURN_STORE,
  checkReturnAddress,
  composeInstruction,
  returnAddressFromHash,
  sendAddress,
  snippet,
} from "@/lib/tap-tool";
import { TOOL_ATTR, useTapPicks, type Picked } from "./use-tap-picks";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const PLAIN_BUTTON = `min-h-11 rounded-md border border-border px-3 hover:bg-muted disabled:opacity-50 ${FOCUS}`;
const MAIN_BUTTON = `min-h-11 rounded-md bg-primary px-4 font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 ${FOCUS}`;
const toolMark = { [TOOL_ATTR]: "" };

/** The factory address for this tab: from the link's fragment, else kept. */
function readReturnAddress(): string | null {
  const fromHash = returnAddressFromHash(window.location.hash);
  try {
    if (fromHash) {
      window.sessionStorage.setItem(RETURN_STORE, fromHash);
      return fromHash;
    }
    return checkReturnAddress(window.sessionStorage.getItem(RETURN_STORE));
  } catch {
    return fromHash;
  }
}

function PickItem({
  pick,
  editing,
  onEdit,
  onDone,
  onRemove,
}: {
  pick: Picked;
  editing: number | null;
  onEdit: () => void;
  onDone: () => void;
  onRemove: () => void;
}) {
  return (
    <li className="rounded-md border border-border p-2">
      <p>{pick.description}</p>
      {pick.edited !== null ? <p className="text-text-secondary">New text: “{snippet(pick.edited)}”</p> : null}
      <div className="mt-1 flex flex-wrap gap-2">
        {pick.canEdit && editing === pick.id ? (
          <button type="button" onClick={onDone} className={PLAIN_BUTTON}>
            Done editing
          </button>
        ) : null}
        {pick.canEdit && editing !== pick.id ? (
          <button type="button" onClick={onEdit} disabled={editing !== null} className={PLAIN_BUTTON}>
            Edit text
          </button>
        ) : null}
        <button type="button" onClick={onRemove} className={PLAIN_BUTTON}>
          Remove
        </button>
      </div>
    </li>
  );
}

export default function TapTool() {
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState("");
  const [fallback, setFallback] = useState<string | null>(null);
  const { picks, editing, notice, setNotice, startEdit, finishEdit, drop, clearAll } = useTapPicks(open);

  // Remember the factory address as soon as the preview opens, before any
  // page change inside the app drops the fragment.
  useEffect(() => {
    readReturnAddress();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && editing === null) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, editing]);

  const ready = picks.length > 0 && editing === null && (words.trim().length > 0 || picks.some((p) => p.edited !== null));

  function close() {
    clearAll();
    setFallback(null);
    setOpen(false);
  }

  async function send() {
    setFallback(null);
    const instruction = composeInstruction({
      path: window.location.pathname,
      picks: picks.map((p) => ({
        description: p.description,
        edit: p.edited !== null ? { from: p.original, to: p.edited } : undefined,
      })),
      words,
    });
    const base = readReturnAddress();
    if (base) {
      window.open(sendAddress(base, instruction), "_blank", "noopener,noreferrer");
      setNotice("The factory's Iterate page opened in a new tab with your change filled in. Check it there, then send it.");
      return;
    }
    try {
      await navigator.clipboard.writeText(instruction);
      setNotice("Copied. Paste it into the “Type a change” box on the factory's Iterate page for this app.");
    } catch {
      setFallback(instruction);
      setNotice("Copy the words below into the “Type a change” box on the factory's Iterate page for this app.");
    }
  }

  if (!open) {
    return (
      <div {...toolMark} className="fixed bottom-4 right-4 z-50">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={`inline-flex min-h-11 items-center gap-2 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground shadow-lg hover:bg-primary/90 ${FOCUS}`}
        >
          <PointerIcon aria-hidden="true" className="h-4 w-4" />
          Tap to change
        </button>
      </div>
    );
  }

  return (
    <aside
      {...toolMark}
      aria-labelledby="tap-tool-heading"
      className="fixed bottom-4 right-4 z-50 flex max-h-[80vh] w-[min(24rem,calc(100vw-2rem))] flex-col gap-3 overflow-y-auto rounded-lg border border-border bg-popover p-4 text-sm text-popover-foreground shadow-lg"
    >
      <div className="flex items-start justify-between gap-2">
        <h2 id="tap-tool-heading" className="text-base font-semibold">
          Change this page
        </h2>
        <button
          type="button"
          onClick={close}
          aria-label="Close the tap tool"
          className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-text-secondary hover:bg-muted ${FOCUS}`}
        >
          <CloseIcon aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
      <p className="text-text-secondary">
        Tap the parts of the page you want changed; tap one again to drop it. This tool is only in test versions,
        never in the live app.
      </p>
      {picks.length === 0 ? (
        <p className="rounded-md border border-dashed border-border p-3 text-text-secondary">Nothing chosen yet.</p>
      ) : (
        <ul aria-label="Parts chosen" className="flex flex-col gap-2">
          {picks.map((p) => (
            <PickItem
              key={p.id}
              pick={p}
              editing={editing}
              onEdit={() => startEdit(p)}
              onDone={() => finishEdit(p)}
              onRemove={() => drop(p)}
            />
          ))}
        </ul>
      )}
      <label htmlFor="tap-tool-words" className="font-medium">
        What should change?
      </label>
      <textarea
        id="tap-tool-words"
        value={words}
        onChange={(e) => setWords(e.target.value)}
        maxLength={INSTRUCTION_MAX}
        rows={3}
        placeholder="For example: make this button stand out more"
        className={`w-full rounded-md border border-border bg-background p-2 text-text-primary ${FOCUS}`}
      />
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void send()} disabled={!ready} className={MAIN_BUTTON}>
          Send to the factory
        </button>
        <button type="button" onClick={clearAll} disabled={picks.length === 0} className={PLAIN_BUTTON}>
          Start again
        </button>
      </div>
      {!ready && picks.length > 0 && editing === null ? (
        <p className="text-text-secondary">Say what should change, or edit a part&apos;s text, to send.</p>
      ) : null}
      {notice ? (
        <p role="status" className="text-text-primary">
          {notice}
        </p>
      ) : null}
      {fallback ? (
        <textarea
          readOnly
          aria-label="Your change, to copy"
          value={fallback}
          rows={4}
          className="w-full rounded-md border border-border bg-muted p-2 text-text-primary"
        />
      ) : null}
    </aside>
  );
}
