import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWorkbenchSession } from "./WorkbenchSession";
import { WorkbenchNotesApi } from "./workbench-notes-api";
import { publicNoteView, type PublicNoteView } from "./public-notes-model";
import { findPublicSelectionRange, revealPublicSelection } from "./public-selection-range";
import { resolvePublicSelection, sourceIdentity, type PublicProjection, type PublicSource } from "./public-content-source";
import "./public-notes-marks.css";

const MARK_COLORS: Record<string, string> = {
  yellow: "#c99a00", green: "#2f7d5a", blue: "#3b6fd4", pink: "#c2588b", purple: "#7a5bb5", none: "#64748b",
};

function markColor(color: string | undefined): string {
  if (!color) return MARK_COLORS.none;
  if (color.startsWith("#")) return color;
  return MARK_COLORS[color] ?? MARK_COLORS.none;
}

function rgba(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  if (value.length !== 6) return `rgba(100, 116, 139, ${alpha})`;
  const r = Number.parseInt(value.slice(0, 2), 16), g = Number.parseInt(value.slice(2, 4), 16), b = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

interface MarkGroup {
  key: string;
  ids: string[];
  count: number;
  color: string;
  label: string;
  rects: { top: number; left: number; width: number; height: number }[];
  badge: { top: number; left: number };
  anchor: string;
  dailyReportId: string;
  highlightText: string;
}

interface PublicNotesMarksProps {
  source: PublicSource;
  blocks: PublicProjection;
  onOpenNotes?: (externalNoteIds: string[]) => void;
}

/** In-article overlays for notes on this exact document version: a colored wash and one marker per quoted passage. */
export default function PublicNotesMarks({ source, blocks, onOpenNotes }: PublicNotesMarksProps) {
  const identity = sourceIdentity(source);
  const state = useWorkbenchSession();
  const api = useMemo(() => state ? new WorkbenchNotesApi(state.api) : null, [state?.api]);
  const layer = useRef<HTMLDivElement>(null);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const [views, setViews] = useState<PublicNoteView[]>([]);
  const [marks, setMarks] = useState<MarkGroup[]>([]);
  const hasSession = Boolean(state?.session);

  useEffect(() => {
    const parent = layer.current?.parentElement;
    if (parent) setContainer(parent);
  }, []);

  const load = useCallback(async () => {
    if (!api || !hasSession) { setViews([]); return; }
    try {
      const items = (await api.listItems({ sourceApp: "workbench-web", limit: 100 })).items;
      setViews(items.map(publicNoteView).filter((view): view is PublicNoteView => view !== null && view.dailyReportId === identity));
    } catch {
      setViews([]);
    }
  }, [api, hasSession, identity]);

  useEffect(() => {
    void load();
    const refresh = () => { void load(); };
    window.addEventListener("public-notes-changed", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("public-notes-changed", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [load]);

  const compute = useCallback(() => {
    if (!container || views.length === 0) { setMarks([]); return; }
    const base = container.getBoundingClientRect();
    const grouped = new Map<string, PublicNoteView[]>();
    views.forEach((view) => {
      const key = `${view.dailyReportId}|${view.anchor}`;
      const list = grouped.get(key);
      if (list) list.push(view);
      else grouped.set(key, [view]);
    });
    const next: MarkGroup[] = [];
    grouped.forEach((list, key) => {
      const first = list[0];
      let resolved;
      try {
        resolved = resolvePublicSelection(source, blocks, { dailyReportId: first.dailyReportId, anchor: first.anchor }, first.highlightText);
      } catch {
        return;
      }
      const found = findPublicSelectionRange(container, resolved, blocks);
      if (!found) return;
      const rects = Array.from(found.range.getClientRects())
        .filter(rect => rect.width > 0 && rect.height > 0)
        .map(rect => ({ top: rect.top - base.top, left: rect.left - base.left, width: rect.width, height: rect.height }));
      if (rects.length === 0) return;
      const last = rects[rects.length - 1];
      next.push({
        key,
        ids: list.map((view) => view.externalNoteId),
        count: list.length,
        color: markColor(first.color),
        label: first.highlightText.replace(/\s+/g, " ").slice(0, 40),
        rects,
        badge: { top: last.top + 1, left: Math.min(last.left + last.width + 6, base.width - 26) },
        anchor: first.anchor,
        dailyReportId: first.dailyReportId,
        highlightText: first.highlightText,
      });
    });
    setMarks(next);
  }, [container, views, source, blocks]);

  useEffect(() => {
    compute();
    const onResize = () => compute();
    window.addEventListener("resize", onResize);
    document.addEventListener("toggle", onResize, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
    if (container) observer?.observe(container);
    return () => {
      window.removeEventListener("resize", onResize);
      document.removeEventListener("toggle", onResize, true);
      observer?.disconnect();
    };
  }, [compute, container]);

  function open(mark: MarkGroup) {
    if (container) {
      try {
        const resolved = resolvePublicSelection(source, blocks, { dailyReportId: mark.dailyReportId, anchor: mark.anchor }, mark.highlightText);
        revealPublicSelection(container, resolved, blocks);
      } catch { /* the marker stays useful even if the DOM changed */ }
    }
    onOpenNotes?.(mark.ids);
  }

  return <div className="public-notes-marks" ref={layer} data-selection-ignore="true">
    {marks.map(mark => <Fragment key={mark.key}>
      {mark.rects.map((rect, index) => <span key={`${mark.key}-${index}`} className="public-notes-highlight" aria-hidden="true"
        style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height, backgroundColor: rgba(mark.color, 0.22) }} />)}
      <button type="button" className={`public-notes-mark${mark.count > 1 ? " public-notes-mark--stacked" : ""}`}
        title={mark.count > 1 ? `打开该段落的 ${mark.count} 条笔记` : `打开笔记：${mark.label}`}
        aria-label={mark.count > 1 ? `打开该段落的 ${mark.count} 条笔记` : `打开笔记：${mark.label}`}
        style={{ top: mark.badge.top, left: mark.badge.left, backgroundColor: mark.color }}
        onClick={() => open(mark)}>{mark.count > 1 ? mark.count : "✎"}</button>
    </Fragment>)}
  </div>;
}
