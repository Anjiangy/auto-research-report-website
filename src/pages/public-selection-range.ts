import { codePointOffsetToUtf16Offset } from "./WorkbenchReportSelection";
import type { PublicProjection, PublicSelection } from "./public-content-source";

export interface PublicSelectionRange {
  range: Range;
  block: HTMLElement;
}

/** Resolve a stored selection back to a live text range, without touching the user's selection. */
export function findPublicSelectionRange(
  container: HTMLElement,
  selected: PublicSelection,
  blocks?: PublicProjection,
): PublicSelectionRange | null {
  const block = [...container.querySelectorAll<HTMLElement>("[data-report-pointer]")]
    .find(node => node.dataset.reportPointer === selected.blockPointer);
  if (!block) return null;
  const nodes: Text[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 1 && (node as Element).getAttribute("data-selection-ignore") === "true") return;
    if (node.nodeType === 3) nodes.push(node as Text);
    else node.childNodes.forEach(walk);
  };
  walk(block);
  const text = nodes.map(n => n.data).join("");
  if (blocks && text !== blocks.get(selected.blockPointer)) return null;
  const start = codePointOffsetToUtf16Offset(text, selected.start);
  const end = codePointOffsetToUtf16Offset(text, selected.end);
  if (text.slice(start, end) !== selected.highlightText) return null;
  const range = container.ownerDocument.createRange();
  let offset = 0, started = false, ended = false;
  for (const node of nodes) {
    if (!started && start < offset + node.length) { range.setStart(node, start - offset); started = true; }
    if (!ended && end <= offset + node.length) { range.setEnd(node, end - offset); ended = true; break; }
    offset += node.length;
  }
  if (!started || !ended) return null;
  return { range, block };
}

/** Reveal a stored selection: open collapsed sections, scroll it into view and select it. */
export function revealPublicSelection(container: HTMLElement, selected: PublicSelection, blocks?: PublicProjection): boolean {
  const found = findPublicSelectionRange(container, selected, blocks);
  if (!found) return false;
  for (let node: HTMLElement | null = found.block; node; node = node.parentElement) {
    if (node.tagName === "DETAILS") (node as HTMLDetailsElement).open = true;
  }
  found.block.scrollIntoView?.({ block: "center" });
  const selection = container.ownerDocument.defaultView?.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(found.range);
  return true;
}
