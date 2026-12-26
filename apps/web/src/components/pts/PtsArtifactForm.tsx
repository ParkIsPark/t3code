import type { PtsPinnedArtifact } from "@t3tools/contracts/pts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { randomUUID } from "~/lib/utils";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

/** Writes a markdown artifact by hand, to pin or only to read in the viewer. */
export function PtsArtifactForm(props: {
  readonly onPin: (artifact: PtsPinnedArtifact) => Promise<boolean>;
  readonly onOpen: (draft: { readonly title: string; readonly content: string }) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const ready = title.trim() !== "" && content.trim() !== "" && !saving;
  const pin = async () => {
    setSaving(true);
    const saved = await props.onPin({
      id: randomUUID(),
      title: title.trim(),
      content,
      createdAt: new Date().toISOString(),
    });
    setSaving(false);
    if (saved) props.onClose();
  };
  return (
    <div
      className="flex flex-col gap-2 border-b border-border/60 px-3 py-2"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }}
    >
      <Input
        size="compact"
        autoFocus
        dir="auto"
        maxLength={256}
        value={title}
        aria-label={gt`Artifact title`}
        placeholder={gt`Artifact title`}
        onChange={(event) => setTitle(event.currentTarget.value)}
      />
      <Textarea
        size="sm"
        rows={6}
        dir="auto"
        maxLength={65_536}
        value={content}
        aria-label={gt`Artifact content`}
        placeholder={gt`Markdown, including checklists`}
        onChange={(event) => setContent(event.currentTarget.value)}
      />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="xs" onClick={props.onClose}>
          <T>Cancel</T>
        </Button>
        <Button
          variant="outline"
          size="xs"
          disabled={!ready}
          onClick={() => {
            props.onOpen({ title: title.trim(), content });
            props.onClose();
          }}
        >
          <T>Open in viewer</T>
        </Button>
        <Button size="xs" disabled={!ready} onClick={() => void pin()}>
          <T>Pin to custom view</T>
        </Button>
      </div>
    </div>
  );
}
