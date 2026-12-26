import { useRef, useState } from "react";

import { Textarea } from "../ui/textarea";

const AUTOSAVE_DELAY_MS = 1_000;

/** Text that saves itself as it is typed, one save at a time. */
export function PtsSavedText(props: {
  readonly saved: string;
  readonly label: string;
  readonly placeholder: string;
  readonly rows: number;
  readonly maxLength: number;
  readonly readOnly: boolean;
  readonly onSave: (text: string) => Promise<boolean>;
}) {
  // Only an unsaved edit is held here, so a change from another device still shows.
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saving = useRef<string | null>(null);
  const queued = useRef<string | null>(null);
  // Never skips text equal to `props.saved`: a save still on its way may be about to replace that.
  const save = async (text: string) => {
    clearTimeout(timer.current);
    if (saving.current !== null) {
      queued.current = text === saving.current ? null : text;
      return;
    }
    let next: string | null = text;
    while (next !== null) {
      const sent: string = next;
      saving.current = sent;
      const saved = await props.onSave(sent);
      saving.current = null;
      next = queued.current;
      queued.current = null;
      if (saved && next === null) setDraft((current) => (current === sent ? null : current));
    }
  };
  return (
    <Textarea
      size="sm"
      rows={props.rows}
      dir="auto"
      value={draft ?? props.saved}
      readOnly={props.readOnly}
      maxLength={props.maxLength}
      aria-label={props.label}
      placeholder={props.placeholder}
      onChange={(event) => {
        const text = event.currentTarget.value;
        setDraft(text);
        clearTimeout(timer.current);
        // Runs on past an unmount, so closing the tab mid-sentence keeps the edit.
        timer.current = setTimeout(() => void save(text), AUTOSAVE_DELAY_MS);
      }}
      onBlur={() => {
        if (draft !== null) void save(draft);
      }}
    />
  );
}
