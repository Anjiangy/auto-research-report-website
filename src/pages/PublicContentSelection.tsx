import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { codePointOffsetToUtf16Offset } from "./WorkbenchReportSelection";
import { useWorkbenchSession } from "./WorkbenchSession";
import { workbenchLoginEntry } from "./workbench-api";
import { WorkbenchNotesApi } from "./workbench-notes-api";
import { capturePublicSelection, PUBLIC_PROJECTION, publicSelectionPath, resolvePublicSelection, sourceIdentity,
  type PublicProjection, type PublicSelection, type PublicSource, type PublicTarget } from "./public-content-source";
import "./public-content-selection.css";

/** Never mutate React's DOM with mark wrappers. Use a browser Range for replay. */
export function revealPublicSelection(container: HTMLElement, selected: PublicSelection, blocks?: PublicProjection): boolean {
  const block = [...container.querySelectorAll<HTMLElement>("[data-report-pointer]")]
    .find(node => node.dataset.reportPointer === selected.blockPointer);
  if (!block) return false;
  const nodes: Text[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 1 && (node as Element).getAttribute("data-selection-ignore") === "true") return;
    if (node.nodeType === 3) nodes.push(node as Text);
    else node.childNodes.forEach(walk);
  };
  walk(block);
  const text = nodes.map(n => n.data).join("");
  if (blocks && text !== blocks.get(selected.blockPointer)) return false;
  const start = codePointOffsetToUtf16Offset(text, selected.start), end = codePointOffsetToUtf16Offset(text, selected.end);
  if (text.slice(start, end) !== selected.highlightText) return false;
  const range = container.ownerDocument.createRange();
  let offset = 0, started = false, ended = false;
  for (const node of nodes) {
    if (!started && start < offset + node.length) { range.setStart(node, start - offset); started = true; }
    if (!ended && end <= offset + node.length) { range.setEnd(node, end - offset); ended = true; break; }
    offset += node.length;
  }
  if (!started || !ended) return false;
  for (let node: HTMLElement | null = block; node; node = node.parentElement) {
    if (node.tagName === "DETAILS") (node as HTMLDetailsElement).open = true;
  }
  block.scrollIntoView?.({ block: "center" });
  const selection = container.ownerDocument.defaultView?.getSelection();
  selection?.removeAllRanges(); selection?.addRange(range);
  return true;
}

export interface PublicContentSelectionProps {
  source: PublicSource; blocks: PublicProjection; children: ReactNode;
  /** Internal extension points for the three feature groups; never persisted here. */
  onSelectionChange?: (selection: PublicSelection | null) => void;
  onVerifiedSelection?: (selection: PublicSelection) => void;
}

export default function PublicContentSelection({ source, blocks, children, onSelectionChange, onVerifiedSelection }: PublicContentSelectionProps) {
  const identity = sourceIdentity(source);
  const [query] = useSearchParams();
  const anchor = query.get("selection");
  const root = useRef<HTMLDivElement>(null);
  const state = useWorkbenchSession();
  const api = useMemo(() => state ? new WorkbenchNotesApi(state.api) : null, [state?.api]);
  const [selected, setSelected] = useState<PublicSelection | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const callbacks = useRef({ onSelectionChange, onVerifiedSelection });
  callbacks.current = { onSelectionChange, onVerifiedSelection };
  const enabled = import.meta.env.VITE_WORKBENCH_MODE === "enabled";
  const active = selected?.target.dailyReportId === identity ? selected : null;
  useEffect(() => {
    const clear = () => {
      generation.current++; api?.cancelPending(); setSelected(null); setMessage(""); setBusy(false);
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
        callbacks.current.onSelectionChange?.(restored);
      } catch (error) { setMessage(error instanceof Error ? error.message : "无法定位原文"); }
    });
    return () => cancelAnimationFrame(frame);
  }, [identity, anchor, blocks, enabled]); // source identity includes its immutable version.

  function capture() {
    if (!enabled || !root.current) return;
    generation.current++; api?.cancelPending(); setBusy(false);
    try {
      const next = capturePublicSelection(root.current, source, blocks);
      setSelected(next); callbacks.current.onSelectionChange?.(next);
      const selection = window.getSelection();
      setMessage(!next && selection && !selection.isCollapsed && root.current.contains(selection.anchorNode)
        ? "请在同一段支持选取的正文中选择文字" : "");
    } catch (error) { setSelected(null); callbacks.current.onSelectionChange?.(null); setMessage((error as Error).message); }
  }
  async function verify() {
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
  return <div className="public-content-selection" ref={root} onPointerUp={event => {
    if (!(event.target as Element).closest('[data-selection-ignore="true"]')) capture();
  }} onKeyUp={event => {
    if (event.key === "Escape") { generation.current++; api?.cancelPending(); setSelected(null); setMessage(""); setBusy(false); callbacks.current.onSelectionChange?.(null); }
    else if (event.shiftKey && event.key.startsWith("Arrow")) capture();
  }}>
    {!enabled && mirrorHref && <p data-selection-ignore="true"><a href={mirrorHref}>去工作台选取原文</a></p>}
    {children}
    {enabled && (active || message) && <aside className="public-selection-tools" aria-label="原文选取" data-selection-ignore="true">
      {active && <>
        <blockquote>{active.highlightText}</blockquote>
        <button type="button" disabled={busy} onClick={() => void verify()}>核验原文</button>
        <button type="button" onClick={() => void copy(active.target)}>复制原文定位链接</button>
        <button type="button" onClick={() => { generation.current++; api?.cancelPending(); setSelected(null); setMessage(""); setBusy(false); callbacks.current.onSelectionChange?.(null); }}>取消</button>
      </>}
      <p role="status">{busy ? "正在核验原文…" : message}</p>
    </aside>}
  </div>;
}
