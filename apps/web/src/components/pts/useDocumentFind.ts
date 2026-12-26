import { findThreadSearchOccurrences } from "@t3tools/shared/threadSearch";
import { useEffect, useRef, useState } from "react";

import { collectFindRuns, findRunRange } from "../chat/threadFindHighlights";

const HIGHLIGHT_NAME = "t3-file-find";
const ACTIVE_HIGHLIGHT_NAME = "t3-file-find-active";
// Painting every match of a single letter in a long document stalls the browser.
const MAX_MATCHES = 2_000;

function matchRanges(body: Element, query: string): readonly Range[] {
  const ranges: Range[] = [];
  for (const run of collectFindRuns(body, true)) {
    const lengths: number[] = [];
    for (const [index, offset] of findThreadSearchOccurrences(run.text, query, lengths).entries()) {
      const range = findRunRange(run, offset, lengths[index]!);
      if (range !== null) ranges.push(range);
      if (ranges.length === MAX_MATCHES) return ranges;
    }
  }
  return ranges;
}

function sharedHighlight(doc: Document, name: string, priority: number) {
  const view = doc.defaultView;
  const highlights = view?.CSS.highlights;
  if (!highlights || !view?.Highlight) return null;
  const existing = highlights.get(name);
  if (existing) return existing;
  const highlight = new view.Highlight();
  highlight.priority = priority;
  highlights.set(name, highlight);
  return highlight;
}

/** Finds `query` in the rendered text of `body`, and marks and counts what it finds. */
export function useDocumentFind(body: HTMLElement | null, query: string) {
  const [ranges, setRanges] = useState<readonly Range[]>([]);
  const [active, setActive] = useState(0);
  const revealed = useRef<Range | null>(null);
  const needle = query.trim();
  const matches = needle === "" ? [] : ranges;
  const activeIndex = matches.length === 0 ? -1 : active % matches.length;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads and marks the rendered markdown, which finishes rendering after its text is set
  useEffect(() => {
    if (body === null || needle === "") return;
    const highlight = sharedHighlight(body.ownerDocument, HIGHLIGHT_NAME, 0);
    let painted: readonly Range[] = [];
    let frame: number | null = null;
    const clear = () => {
      for (const range of painted) highlight?.delete(range);
    };
    const paint = () => {
      frame = null;
      clear();
      painted = matchRanges(body, needle);
      for (const range of painted) highlight?.add(range);
      setRanges(painted);
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(paint);
    };
    schedule();
    const observer = new MutationObserver(schedule);
    observer.observe(body, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      clear();
    };
  }, [body, needle]);

  const activeRange = matches[activeIndex] ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks the current match in the document and scrolls to it
  useEffect(() => {
    if (activeRange === null) return;
    const element = activeRange.startContainer.parentElement;
    if (element === null) return;
    const highlight = sharedHighlight(element.ownerDocument, ACTIVE_HIGHLIGHT_NAME, 1);
    highlight?.add(activeRange);
    if (revealed.current !== activeRange) element.scrollIntoView({ block: "nearest" });
    revealed.current = activeRange;
    return () => {
      highlight?.delete(activeRange);
    };
  }, [activeRange]);

  return {
    count: matches.length,
    /** One-based place of the current match, 0 without one. */
    position: activeIndex + 1,
    step: (direction: 1 | -1) =>
      setActive(
        matches.length === 0 ? 0 : (activeIndex + direction + matches.length) % matches.length,
      ),
    restart: () => setActive(0),
  };
}
