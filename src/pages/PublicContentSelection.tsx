import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import PublicNotesMarks from "./PublicNotesMarks";
import { useWorkbenchSession } from "./WorkbenchSession";
import { workbenchLoginEntry } from "./workbench-api";
import { WorkbenchNotesApi } from "./workbench-notes-api";
import { revealPublicSelection } from "./public-selection-range";
import { capturePublicSelection, PUBLIC_PROJECTION, publicSelectionPath, resolvePublicSelection, sourceIdentity,
  type PublicProjection, type PublicSelection, type PublicSource, type PublicTarget } from "./public-content-source";
import "./public-content-selection.css";

export { revealPublicSelection } from "./public-selection-range";

export interface PublicContentSelectionProps {
  source: PublicSource; blocks: PublicProjection; children: ReactNode;
  /** Internal extension points for the three feature groups; never persisted here. */
  onSelectionChange?: (selection: PublicSelection | null) => void;
  onVerifiedSelection?: (selection: PublicSelection) => void;
  /** Opens the public notes drawer with this capture; the selection stays displayed in the rail. */
  onAddNote?: (selection: PublicSelection) => void;
  /** Jumps to one existing note, addressed from an in-article marker. */
  onOpenNote?: (externalNoteId: string) => void;
}

export default function PublicContentSelection({ source, blocks, children, onSelectionChange, onVerifiedSelection, onAddNote, onOpenNote }: PublicContentSelectionProps) {
  const identity = sourceIdentity(source);
  const [query] = useSearchParams();
  const anchor = query.get("selection");
  const root = useRef<HTMLDivElement>(null);
  const state = useWorkbenchSession();
  const api = useMemo(() => state ? new WorkbenchNotesApi(state.api) : null, [state?.api]);
  const [selected, setSelected] = useState<PublicSelection | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [railWidth, setRailWidth] = useState<number | null>(null);
  const [compactExpanded, setCompactExpanded] = useState(false);
  const [anchorBox, setAnchorBox] = useState<{ top: number; bottom: number; left: number; right: number } | null>(null);
  const anchorRange = useRef<Range | null>(null);
  const updateAnchor = useCallback(() => {
    const container = root.current;
    if (!container) return;
    const selection = window.getSelection();
    let range: Range | null = null;
    if (selection && selection.rangeCount > 0) {
      const candidate = selection.getRangeAt(0);
      if (candidate && !candidate.collapsed && container.contains(candidate.commonAncestorContainer)) range = candidate.cloneRange();
    }
    if (!range) range = anchorRange.current;
    if (!range) { setAnchorBox(null); return; }
    anchorRange.current = range.cloneRange();
    let rect: { top: number; bottom: number; left: number; right: number } | null = null;
    try {
      const measured = typeof range.getBoundingClientRect === "function" ? range.getBoundingClientRect() : null;
      if (measured) rect = { top: measured.top, bottom: measured.bottom, left: measured.left, right: measured.right };
    } catch { rect = null; }
    if (!rect) { setAnchorBox(null); return; }
    setAnchorBox(rect);
  }, []);
  const panelId = useId();
  const compactTrigger = useRef<HTMLButtonElement>(null);
  const quote = useRef<HTMLQuoteElement>(null);
  const [fadingContent, setFadingContent] = useState<{
    selection: PublicSelection | null; message: string; busy: boolean;
  } | null>(null);
  const generation = useRef(0);
  const callbacks = useRef({ onSelectionChange, onVerifiedSelection, onAddNote });
  callbacks.current = { onSelectionChange, onVerifiedSelection, onAddNote };
  const workbenchEnabled = import.meta.env.VITE_WORKBENCH_MODE === "enabled";
  const previewOnly = !workbenchEnabled && import.meta.env.VITE_PUBLIC_SELECTION_PREVIEW === "true";
  const enabled = workbenchEnabled || previewOnly;
  const active = selected?.target.dailyReportId === identity ? selected : null;
  const [notesOpen, setNotesOpen] = useState(false);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const body = document.body;
    const sync = () => setNotesOpen(body.classList.contains("public-notes-open"));
    sync();
    const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(sync);
    observer?.observe(body, { attributes: true, attributeFilter: ["class"] });
    return () => observer?.disconnect();
  }, []);
  const toolsOpen = enabled && Boolean(active || message);
  const panelOpen = toolsOpen && (railWidth !== null || compactExpanded);
  const toolsContent = toolsOpen ? { selection: active, message, busy } : fadingContent;
  useEffect(() => {
    if (compactExpanded && railWidth === null && toolsOpen) quote.current?.focus({ preventScroll: true });
  }, [compactExpanded, railWidth, toolsOpen]);
  // Measure existing whitespace; the toolbar must never take width from the report.
  useEffect(() => {
    if (!enabled || !root.current) return;
    const container = root.current;
    const measure = () => {
      const rect = container.getBoundingClientRect();
      const viewport = document.documentElement.clientWidth || window.innerWidth;
      const available = Math.floor(viewport - rect.right - 24);
      setRailWidth(rect.width > 0 && available >= 144 ? Math.min(224, available) : null);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(container);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, [enabled, identity]);
  // Keep the compact trigger and panel next to the selected paragraph, and follow scrolling.
  useEffect(() => {
    if (!enabled || railWidth !== null || !active) return;
    const frame = requestAnimationFrame(updateAnchor);
    const follow = () => updateAnchor();
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("scroll", follow, true); window.removeEventListener("resize", follow); };
  }, [enabled, railWidth, active, updateAnchor]);
  // Retain the last frame while fading out; version/session resets clear it immediately.
  useEffect(() => {
    if (toolsOpen) { setFadingContent({ selection: active, message, busy }); return; }
    const timer = window.setTimeout(() => setFadingContent(null), 180);
    return () => window.clearTimeout(timer);
  }, [toolsOpen, active, message, busy]);
  useEffect(() => {
    const clear = () => {
      generation.current++; api?.cancelPending(); setSelected(null); setMessage(""); setBusy(false);
      setFadingContent(null);
      setCompactExpanded(false);
      callbacks.current.onSelectionChange?.(null);
    };
    clear();
    const unsubscribe = state?.onClearMemory?.(clear);
    return () => { unsubscribe?.(); generation.current++; api?.cancelPending(); };
  }, [identity, blocks, api, state?.onClearMemory]);
  useEffect(() => {
    if (!enabled || !anchor || !root.current) return;
    const frame = requestAnimationFrame(() => {
      try {
        const restored = resolvePublicSelection(source, blocks, { dailyReportId: identity, anchor });
        if (!root.current || !revealPublicSelection(root.current, restored, blocks)) throw new Error("原文暂不可见，请清除筛选或展开正文后重试");
        setSelected(restored); setMessage("已定位到该版本的原文");
        requestAnimationFrame(updateAnchor);
        callbacks.current.onSelectionChange?.(restored);
      } catch (error) { setMessage(error instanceof Error ? error.message : "无法定位原文"); }
    });
    return () => cancelAnimationFrame(frame);
  }, [identity, anchor, blocks, enabled, updateAnchor]); // source identity includes its immutable version.

  function dismiss() {
    generation.current++; api?.cancelPending(); setSelected(null); setMessage(""); setBusy(false);
    setCompactExpanded(false);
    callbacks.current.onSelectionChange?.(null);
  }

  function collapse() {
    setCompactExpanded(false);
    compactTrigger.current?.focus({ preventScroll: true });
  }

  function capture() {
    if (!enabled || !root.current) return;
    generation.current++; api?.cancelPending(); setBusy(false);
    setCompactExpanded(false);
    try {
      const next = capturePublicSelection(root.current, source, blocks);
      setSelected(next); callbacks.current.onSelectionChange?.(next);
      updateAnchor();
      const selection = window.getSelection();
      setMessage(!next && selection && !selection.isCollapsed && root.current.contains(selection.anchorNode)
        ? "请在同一段支持选取的正文中选择文字" : "");
    } catch (error) { setSelected(null); callbacks.current.onSelectionChange?.(null); setMessage((error as Error).message); }
  }
  async function verify() {
    if (!workbenchEnabled) return;
    if (!active || !api || !state?.session) { setMessage("请先登录工作台再核验原文"); return; }
    const token = ++generation.current;
    setBusy(true); setMessage("");
    try {
      const result = await api.resolvePublicSource(active.target);
      if (token !== generation.current) return;
      if (result.projectionVersion !== PUBLIC_PROJECTION || !/^[a-f0-9]{64}$/.test(result.artifactSha256)) throw new Error("服务端原文格式不一致");
      const checked = resolvePublicSelection(source, blocks, result.target, result.highlightText);
      if (checked.target.anchor !== active.target.anchor || checked.highlightText !== active.highlightText) throw new Error("服务端原文与选区不一致");
      setMessage("原文及固定版本核验通过"); callbacks.current.onVerifiedSelection?.(checked);
    } catch { if (token === generation.current) setMessage("原文核验失败，请检查登录状态、版本或稍后重试"); }
    finally { if (token === generation.current) setBusy(false); }
  }
  async function copy(target: PublicTarget) {
    const token = generation.current;
    try {
      const url = new URL(window.location.href);
      url.hash = publicSelectionPath(target); url.search = "";
      await navigator.clipboard.writeText(url.href);
      if (token === generation.current) setMessage("原文定位链接已复制");
    } catch { if (token === generation.current) setMessage("复制失败，请允许剪贴板访问后重试"); }
  }
  const login = workbenchLoginEntry(import.meta.env.VITE_WORKBENCH_ORIGIN);
  const mirrorHref = login ? `${new URL(login).origin}/#/${source.kind === "daily" ? "reports" : "topics"}/${source.id}?version=${source.version}${source.kind === "topic" ? "&view=report" : ""}` : undefined;
  const viewportWidth = typeof window === "undefined" ? 1440 : document.documentElement.clientWidth || window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 900 : window.innerHeight;
  const triggerStyle = anchorBox ? (() => {
    const width = 64, height = 30;
    const left = Math.min(Math.max(anchorBox.right - width, 8), Math.max(8, viewportWidth - width - 8));
    let top = anchorBox.bottom + 8;
    if (top + height > viewportHeight - 8) top = Math.max(8, anchorBox.top - height - 8);
    return { top, left, right: "auto" };
  })() : undefined;
  const compactPanelStyle = anchorBox ? (() => {
    const width = Math.min(320, viewportWidth - 24);
    const left = Math.min(Math.max(anchorBox.left, 8), Math.max(8, viewportWidth - width - 8));
    let top = anchorBox.bottom + 8;
    if (top + 240 > viewportHeight - 8) top = Math.max(80, anchorBox.top - 300);
    return { top, left, width, right: "auto" };
  })() : undefined;
  const miniStyle = anchorBox ? {
    top: Math.min(Math.max(anchorBox.top, 96), Math.max(96, viewportHeight - 120)),
  } : undefined;
  return <div className={`public-content-selection${enabled ? " public-content-selection--enabled" : ""}`} ref={root} onPointerUp={event => {
    if (!(event.target as Element).closest('[data-selection-ignore="true"]')) capture();
  }} onKeyUp={event => {
    if (event.key === "Escape") {
      if (railWidth === null && compactExpanded) collapse();
      else dismiss();
    }
    else if (event.shiftKey && event.key.startsWith("Arrow")) capture();
  }}>
    {!enabled && mirrorHref && <p data-selection-ignore="true"><a href={mirrorHref}>去工作台选取原文</a></p>}
    <div className="public-selection-body">{children}</div>
    {enabled && <div className="public-selection-rail" data-present={Boolean(toolsContent)}
      data-selection-ignore="true" data-placement={railWidth === null ? "compact" : "right"}
      style={railWidth === null ? undefined : { width: railWidth }}>
      {railWidth === null && toolsOpen && !notesOpen && <button className="public-selection-trigger" ref={compactTrigger}
        type="button" aria-label="展开选文面板" aria-expanded={compactExpanded} aria-controls={panelId}
        style={triggerStyle}
        onClick={() => compactExpanded ? collapse() : setCompactExpanded(true)}>选文</button>}
      {notesOpen && toolsContent?.selection ? (
        <div className="public-selection-mini" role="toolbar" aria-label="选文操作" data-selection-ignore="true" style={miniStyle}>
          <button type="button" className="public-selection-mini-add" disabled={busy || !callbacks.current.onAddNote}
            title={state?.session ? undefined : "登录工作台后即可保存笔记"}
            onClick={() => {
              const pending = toolsContent?.selection;
              if (!pending) return;
              dismiss();
              callbacks.current.onAddNote?.(pending);
            }}>{state?.session ? "添加笔记" : "登录后添加笔记"}</button>
          <button type="button" disabled={busy} onClick={() => void verify()}>核验原文</button>
          <button type="button" aria-label="复制原文定位链接" onClick={() => active && void copy(active.target)}>复制定位</button>
        </div>
      ) : null}
      {!notesOpen && (
      <aside id={panelId} className="public-selection-tools" aria-label="原文选取" data-selection-ignore="true"
        data-open={panelOpen} aria-hidden={!panelOpen} inert={!panelOpen}
        style={railWidth === null ? compactPanelStyle : undefined}>
        {toolsContent?.selection && <blockquote ref={quote} tabIndex={0} aria-label="选取的原文">
          {toolsContent.selection.highlightText}
        </blockquote>}
        <div className="public-selection-footer">
          <div className="public-selection-actions" role="group" aria-label="选文操作">
            {toolsContent?.selection && <>
              <button type="button" disabled={previewOnly || !panelOpen || busy || !callbacks.current.onAddNote}
                title={state?.session ? undefined : "登录工作台后即可保存笔记"}
                onClick={() => {
                  const pending = toolsContent?.selection;
                  if (!pending) return;
                  dismiss();
                  callbacks.current.onAddNote?.(pending);
                }}>{state?.session ? "添加笔记" : "登录后添加笔记"}</button>
              <button type="button" disabled={previewOnly || !panelOpen || busy} onClick={() => void verify()}>核验原文</button>
              <button type="button" aria-label="复制原文定位链接" disabled={!panelOpen} onClick={() => active && void copy(active.target)}>复制定位</button>
            </>}
            {railWidth === null && <button type="button" disabled={!panelOpen} onClick={collapse}>收起</button>}
            <button type="button" disabled={!panelOpen} onClick={dismiss}>取消</button>
          </div>
          {previewOnly && <p>选文预览：可复制定位链接；后台核验与保存暂不可用。</p>}
          <p role="status">{toolsContent?.busy ? "正在核验原文…" : toolsContent?.message}</p>
        </div>
      </aside>
      )}
    </div>}
    {enabled && <PublicNotesMarks source={source} blocks={blocks} onOpenNote={onOpenNote} />}
  </div>;
}
