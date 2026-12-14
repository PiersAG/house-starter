"use client";

// The part-choosing half of the tap tool (app-business-core issue 418): while the
// tool is open, a tap on the page chooses a part instead of using it, outlines
// it and lists it; a second tap drops it. "Edit text" makes a part's own words
// editable in place; the edit is only described in the change sent, and every
// part is put back as it was when it is dropped or the tool closes.

import { useCallback, useEffect, useRef, useState } from "react";
import { PICKS_MAX, describePart, kindOf } from "@/lib/tap-tool";

export const TOOL_ATTR = "data-tap-tool";
const PICKED_ATTR = "data-tap-picked";
const ON_ATTR = "data-tap-tool-on";

export type Picked = {
  id: number;
  el: HTMLElement;
  description: string;
  canEdit: boolean;
  original: string;
  edited: string | null;
};

/** The part's name: its label, its alternative text, or its own words. */
function nameOf(el: HTMLElement): string {
  const aria = el.getAttribute("aria-label");
  if (aria) return aria;
  if (el instanceof HTMLImageElement) return el.alt;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return el.labels?.[0]?.textContent || el.placeholder || el.name;
  }
  return el.textContent ?? "";
}

/** Words that can be edited in place: text only, no child parts, not a field. */
function canEditText(el: HTMLElement): boolean {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    return false;
  }
  return el.children.length === 0 && (el.textContent ?? "").trim().length > 0;
}

/** Puts a part back: no outline, not editable, its own words again. The text
 *  node React wrote is kept where there is one, so React can still update it. */
function release(p: Picked) {
  p.el.removeAttribute(PICKED_ATTR);
  p.el.removeAttribute("contenteditable");
  if (!p.canEdit || p.el.textContent === p.original) return;
  const only = p.el.childNodes.length === 1 ? p.el.firstChild : null;
  if (only instanceof Text) only.data = p.original;
  else p.el.textContent = p.original;
}

export function useTapPicks(open: boolean) {
  const [picks, setPicks] = useState<Picked[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const nextId = useRef(1);
  const picksRef = useRef<Picked[]>([]);
  const editingRef = useRef<number | null>(null);

  useEffect(() => {
    picksRef.current = picks;
    editingRef.current = editing;
  }, [picks, editing]);

  const drop = useCallback((p: Picked) => {
    release(p);
    picksRef.current = picksRef.current.filter((x) => x.id !== p.id);
    setPicks(picksRef.current);
    if (editingRef.current === p.id) {
      editingRef.current = null;
      setEditing(null);
    }
  }, []);

  const clearAll = useCallback(() => {
    for (const p of picksRef.current) release(p);
    picksRef.current = [];
    editingRef.current = null;
    setPicks([]);
    setEditing(null);
    setNotice(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onTap = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || target.closest(`[${TOOL_ATTR}]`)) return;
      const beingEdited = picksRef.current.find((p) => p.id === editingRef.current);
      if (beingEdited && beingEdited.el.contains(target)) return;
      event.preventDefault();
      event.stopPropagation();
      const already = picksRef.current.find((p) => p.el === target);
      if (already) return drop(already);
      if (picksRef.current.length >= PICKS_MAX) {
        setNotice(`At most ${PICKS_MAX} parts at a time. Send these first, or remove one.`);
        return;
      }
      target.setAttribute(PICKED_ATTR, "");
      const picked: Picked = {
        id: nextId.current++,
        el: target,
        description: describePart(kindOf(target.tagName, target.getAttribute("role")), nameOf(target)),
        canEdit: canEditText(target),
        original: target.textContent ?? "",
        edited: null,
      };
      picksRef.current = [...picksRef.current, picked];
      setPicks(picksRef.current);
      setNotice(null);
    };
    document.addEventListener("click", onTap, true);
    document.documentElement.setAttribute(ON_ATTR, "");
    return () => {
      document.removeEventListener("click", onTap, true);
      document.documentElement.removeAttribute(ON_ATTR);
    };
  }, [open, drop]);

  // Leaving the page puts every part back as it was.
  useEffect(() => () => {
    for (const p of picksRef.current) release(p);
  }, []);

  const startEdit = useCallback((p: Picked) => {
    p.el.setAttribute("contenteditable", "true");
    p.el.focus();
    editingRef.current = p.id;
    setEditing(p.id);
  }, []);

  const finishEdit = useCallback((p: Picked) => {
    p.el.removeAttribute("contenteditable");
    const now = p.el.textContent ?? "";
    picksRef.current = picksRef.current.map((x) =>
      x.id === p.id ? { ...x, edited: now === x.original ? null : now } : x,
    );
    editingRef.current = null;
    setPicks(picksRef.current);
    setEditing(null);
  }, []);

  return { picks, editing, notice, setNotice, startEdit, finishEdit, drop, clearAll };
}
