import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

import { taskListMarkerOffset } from "./markdownTaskEdits.ts";

export interface MarkdownTask {
  readonly markerOffset: number;
  readonly checked: boolean;
  readonly label: string;
}

const parser = unified().use(remarkParse).use(remarkGfm);

function plainText(node: Nodes): string {
  if (node.type === "text" || node.type === "inlineCode") return node.value;
  if (node.type === "image" || node.type === "imageReference") return node.alt ?? "";
  if (node.type === "break" || (node.type === "html" && /^<br[\s/>]/i.test(node.value))) return " ";
  return "children" in node ? node.children.map(plainText).join("") : "";
}

export function listMarkdownTasks(markdown: string): readonly MarkdownTask[] {
  const tasks: MarkdownTask[] = [];
  const collect = (node: Nodes) => {
    if (node.type === "listItem" && typeof node.checked === "boolean") {
      const start = node.position?.start.offset;
      const markerOffset = start === undefined ? null : taskListMarkerOffset(markdown, start);
      if (markerOffset !== null) {
        const first = node.children[0];
        const label =
          first?.type === "paragraph" ? plainText(first).replace(/\s+/g, " ").trim() : "";
        tasks.push({ markerOffset, checked: node.checked, label });
      }
    }
    if ("children" in node) node.children.forEach(collect);
  };
  collect(parser.parse(markdown));
  return tasks;
}
