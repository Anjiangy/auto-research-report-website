import type { Report } from "./report-preview-data";
import type { ResearchReport } from "./topic-report";
import { captureDomSelection, codePointLength, encodeReportSelectionAnchor, sliceByCodePoints } from "./WorkbenchReportSelection";

export const PUBLIC_PROJECTION = "public-text-v1";
const PREFIX = "pub-sel:v1?";
const HASH = /^[a-f0-9]{64}$/;
export type PublicSource = { kind: "daily" | "topic"; id: string; version: string };
export type PublicTarget = { dailyReportId: string; anchor: string; title?: string };
export type PublicSelection = { source: PublicSource; target: PublicTarget; highlightText: string; blockPointer: string; start: number; end: number };
export type PublicProjection = ReadonlyMap<string, string>;
type Part = { text: string; url?: string };
export type ParsedPublicRow =
  | { kind: "labeled"; tag: string; tone: "problem" | "method" | "effect"; parts: Part[] }
  | { kind: "source"; parts: Part[] }
  | { kind: "plain"; parts: Part[] };

// Keep the explicit whitespace set identical to public_content_source.py.
const SPACE = "[\\u0009-\\u000d\\u0020\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]*";
export function parsePublicEntryParagraph(parts: Part[]): ParsedPublicRow {
  const first = parts[0];
  if (!first || first.url) return { kind: "plain", parts };
  const rules = [
    ["问题|背景与问题", "问题", "problem"],
    ["优化方法|核心方法|方法", "方法", "method"],
    ["效果与边界|实验与边界|效果", "边界", "effect"],
    ["来源|参考来源", "", "source"],
  ] as const;
  for (const [labels, tag, tone] of rules) {
    const match = first.text.match(new RegExp(`^(${labels})[：:]${SPACE}`));
    if (!match) continue;
    const text = first.text.slice(match[0].length);
    const rest = text ? [{ ...first, text }, ...parts.slice(1)] : parts.slice(1);
    return tone === "source" ? { kind: "source", parts: rest } : { kind: "labeled", tag, tone, parts: rest };
  }
  return { kind: "plain", parts };
}
export function projectDaily(report: Report): PublicProjection {
  const blocks = new Map<string, string>();
  report.intro.forEach((parts, i) => blocks.set(`/intro/${i}`, parts.map(p => p.text).join("")));
  report.sections.forEach((section, s) => section.blocks.forEach((block, b) => {
    const ptr = `/sections/${s}/blocks/${b}`;
    if (block.kind === "paragraph") blocks.set(`${ptr}/parts`, block.parts.map(p => p.text).join(""));
    if (block.kind === "entry") block.paragraphs.forEach((parts, p) =>
      blocks.set(`${ptr}/paragraphs/${p}`, parsePublicEntryParagraph(parts).parts.map(v => v.text).join("")));
  }));
  return blocks;
}
export function projectTopic(report: ResearchReport): PublicProjection {
  const blocks = new Map<string, string>([["/abstract", report.abstract]]);
  report.sections.forEach((section, s) => {
    section.paragraphs.forEach((text, p) => blocks.set(`/sections/${s}/paragraphs/${p}`, text));
    section.subsections?.forEach((sub, b) => sub.paragraphs.forEach((text, p) => blocks.set(`/sections/${s}/subsections/${b}/paragraphs/${p}`, text)));
    if (section.conclusion) blocks.set(`/sections/${s}/conclusion`, section.conclusion);
  });
  report.limitations.forEach((text, i) => blocks.set(`/limitations/${i}`, text));
  return blocks;
}
export function sourceIdentity(source: PublicSource): string {
  const identity = `${source.kind}:${source.id}@${source.version}`;
  if (!parseSourceIdentity(identity)) throw new Error("无效的公开内容版本");
  return identity;
}
export function parseSourceIdentity(identity: string): PublicSource | null {
  const match = /^(daily|topic):([a-z0-9-]+)@([a-f0-9]{64})$/.exec(identity);
  if (!match || match[0] !== identity || identity.length > 300) return null;
  const [, kind, id, version] = match;
  if (kind === "daily") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(id) || Number(id.slice(0, 4)) < 1 || !Number.isFinite(Date.parse(`${id}T00:00:00Z`))
      || new Date(`${id}T00:00:00Z`).toISOString().slice(0, 10) !== id) return null;
  } else if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) return null;
  return { kind: kind as PublicSource["kind"], id, version };
}
export function encodePublicAnchor(pointer: string, start: number, end: number): string {
  const anchor = encodeReportSelectionAnchor(pointer, [{ type: "TextPositionSelector", start, end }]).replace("wb-sel:v1?", PREFIX);
  if (!decodePublicAnchor(anchor)) throw new Error("选区位置过长或不受支持");
  return anchor;
}
export function decodePublicAnchor(anchor: string): { pointer: string; start: number; end: number } | null {
  if (anchor.length > 1000 || !anchor.startsWith(PREFIX)) return null;
  // Strict canonical syntax: no context, duplicates, aliases or unknown fields.
  const match = /^pub-sel:v1\?ptr=([^&]+)&s=(0|[1-9]\d*)&e=([1-9]\d*)$/.exec(anchor);
  if (!match || match[0] !== anchor) return null;
  try {
    const pointer = decodeURIComponent(match[1]);
    const start = Number(match[2]), end = Number(match[3]);
    if (!/^\/(?:[A-Za-z]+|0|[1-9]\d*)(?:\/(?:[A-Za-z]+|0|[1-9]\d*))*$/.test(pointer)
      || encodeURIComponent(pointer) !== match[1] || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end) return null;
    return { pointer, start, end };
  } catch { return null; }
}
export function resolvePublicSelection(source: PublicSource, blocks: PublicProjection, target: PublicTarget, exact?: string): PublicSelection {
  if (target.dailyReportId !== sourceIdentity(source)) throw new Error("原文版本不一致，请打开记录对应版本");
  const position = decodePublicAnchor(target.anchor);
  if (!position) throw new Error("原文位置无效");
  const text = blocks.get(position.pointer);
  if (text === undefined || position.end > codePointLength(text)) throw new Error("原文位置不存在或超出范围");
  const highlightText = sliceByCodePoints(text, position.start, position.end);
  if (!highlightText.trim() || codePointLength(highlightText) > 20000 || (exact !== undefined && highlightText !== exact)) throw new Error("所选文字与原文不一致");
  return { source, target, highlightText, blockPointer: position.pointer, start: position.start, end: position.end };
}
export function capturePublicSelection(container: HTMLElement, source: PublicSource, blocks: PublicProjection, selection?: Selection | null): PublicSelection | null {
  const captured = captureDomSelection(container, selection);
  if (!captured) return null;
  // Check the WHOLE DOM block, not just a coincidentally equal selected substring.
  const node = [...container.querySelectorAll<HTMLElement>("[data-report-pointer]")].find(n => n.dataset.reportPointer === captured.blockPointer);
  if (!node) return null;
  const clone = node.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[data-selection-ignore="true"]').forEach(n => n.remove());
  if (clone.textContent !== blocks.get(captured.blockPointer)) throw new Error("页面正文与固定版本不一致，暂不能选取");
  return resolvePublicSelection(source, blocks, {
    dailyReportId: sourceIdentity(source),
    anchor: encodePublicAnchor(captured.blockPointer, captured.startCodePoint, captured.endCodePoint),
  }, captured.exact);
}
export function publicSelectionPath(target: PublicTarget): string {
  const source = parseSourceIdentity(target.dailyReportId);
  if (!source || !decodePublicAnchor(target.anchor) || !HASH.test(source.version)) throw new Error("无效的原文位置");
  const query = new URLSearchParams({ version: source.version, selection: target.anchor });
  if (source.kind === "topic") query.set("view", "report");
  return `/${source.kind === "daily" ? "reports" : "topics"}/${source.id}?${query}`;
}
