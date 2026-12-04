import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import WorkbenchNoteEditor, { type NoteEditorDraft } from "./WorkbenchNoteEditor";
import { useWorkbenchSession } from "./WorkbenchSession";
import { workbenchLoginEntry } from "./workbench-api";
import { WorkbenchNotesApi } from "./workbench-notes-api";
import { isAgentAbortError, type PrivateNoteItem } from "./workbench-agent-contracts";
import { publicSelectionPath, sourceIdentity, type PublicSelection, type PublicSource, type PublicTarget } from "./public-content-source";
import {
  PUBLIC_NOTES_SOURCE_APP,
  buildPublicNoteUpsert,
  explainNotesError,
  groupPublicNotes,
  newPublicNoteId,
  receiptProblem,
  type PublicNoteView,
} from "./public-notes-model";
import "./public-notes-drawer.css";

export interface PublicNotesDrawerProps {
  source: PublicSource;
  /** A fresh selection captured by PublicContentSelection; creates a new note. */
  selection: PublicSelection | null;
  /** Called after the drawer consumes or discards the pending selection. */
  onSelectionHandled: () => void;
}

interface EditorState {
  mode: "create" | "edit";
  externalNoteId: string;
  createdAt: string;
  version: number;
  idempotencyKey: string;
  target: PublicTarget;
  highlightText: string;
  draft: NoteEditorDraft;
}

function noteHref(view: PublicNoteView): string | undefined {
  try {
    return `#${publicSelectionPath({ dailyReportId: view.dailyReportId, anchor: view.anchor, ...(view.title ? { title: view.title } : {}) })}`;
  } catch {
    return undefined;
  }
}

export default function PublicNotesDrawer({ source, selection, onSelectionHandled }: PublicNotesDrawerProps) {
  const enabled = import.meta.env.VITE_WORKBENCH_MODE === "enabled";
  const identity = useMemo(() => {
    try {
      return sourceIdentity(source);
    } catch {
      return null;
    }
  }, [source.kind, source.id, source.version]);
  const state = useWorkbenchSession();
  const session = state?.session ?? null;
  const api = useMemo(() => (state ? new WorkbenchNotesApi(state.api) : null), [state?.api]);
  const login = workbenchLoginEntry(import.meta.env.VITE_WORKBENCH_ORIGIN);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PrivateNoteItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const groups = useMemo(() => groupPublicNotes(items, identity ?? ""), [items, identity]);
  const canWrite = Boolean(session && session.member.role !== "viewer");

  const load = useCallback(async () => {
    if (!open || !api || !session) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setLoading(true);
    setError(null);
    try {
      const all: PrivateNoteItem[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const result = await api.listItems(
          { sourceApp: PUBLIC_NOTES_SOURCE_APP, limit: 100, ...(cursor ? { cursor } : {}) },
          controller.signal,
        );
        all.push(...result.items);
        if (!result.hasMore || !result.nextCursor) break;
        cursor = result.nextCursor;
      }
      if (!controller.signal.aborted) setItems(all);
    } catch (caught) {
      if (!isAgentAbortError(caught) && !controller.signal.aborted) setError(explainNotesError(caught));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [open, api, session]);

  useEffect(() => {
    void load();
    return () => abort.current?.abort();
  }, [load, identity]);

  // A new capture always opens the drawer in create mode, even while a list is already open.
  useEffect(() => {
    if (!selection) return;
    setOpen(true);
    setError(null);
    setEditor({
      mode: "create",
      externalNoteId: newPublicNoteId(),
      createdAt: new Date().toISOString(),
      version: 1,
      idempotencyKey: `pub-note-${newPublicNoteId()}`,
      target: selection.target,
      highlightText: selection.highlightText,
      draft: { highlightText: selection.highlightText, noteMarkdown: "", color: "yellow", tags: [] },
    });
  }, [selection?.target.anchor, selection?.highlightText]);

  useEffect(() => {
    const clear = () => {
      abort.current?.abort();
      setItems([]);
      setEditor(null);
      setError(null);
    };
    const unsubscribe = state?.onClearMemory?.(clear);
    return () => { unsubscribe?.(); };
  }, [state?.onClearMemory]);

  const close = useCallback(() => {
    abort.current?.abort();
    setOpen(false);
    setEditor(null);
    setError(null);
    if (selection) onSelectionHandled();
  }, [selection, onSelectionHandled]);

  // Let the reading column reflow while the drawer is open (drawer z-index is
  // above the sticky site header, so its close button stays reachable).
  useEffect(() => {
    if (!enabled) return;
    document.body.classList.toggle("public-notes-open", open);
    return () => { document.body.classList.remove("public-notes-open"); };
  }, [enabled, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => { window.removeEventListener("keydown", onKeyDown); };
  }, [open, close]);

  const startEdit = useCallback((view: PublicNoteView) => {
    setError(null);
    setOpen(true);
    setEditor({
      mode: "edit",
      externalNoteId: view.externalNoteId,
      createdAt: view.createdAt,
      version: view.version + 1,
      idempotencyKey: `pub-note-edit-${view.externalNoteId}-${view.version + 1}`,
      target: { dailyReportId: view.dailyReportId, anchor: view.anchor, ...(view.title ? { title: view.title } : {}) },
      highlightText: view.highlightText,
      draft: { highlightText: view.highlightText, noteMarkdown: view.noteMarkdown, color: view.color, tags: [...view.tags] },
    });
  }, []);

  const save = useCallback(async (draft: NoteEditorDraft) => {
    if (!api || !editor) return;
    setBusy(true);
    setError(null);
    try {
      const receipt = await api.upsertItem(
        buildPublicNoteUpsert({
          externalNoteId: editor.externalNoteId,
          version: editor.version,
          createdAt: editor.createdAt,
          updatedAt: new Date().toISOString(),
          target: editor.target,
          highlightText: editor.highlightText,
          draft: { noteMarkdown: draft.noteMarkdown, color: draft.color, tags: draft.tags },
        }),
        { idempotencyKey: editor.idempotencyKey },
      );
      const problem = receiptProblem(receipt);
      if (problem) {
        setError(problem);
        return;
      }
      setEditor(null);
      onSelectionHandled();
      await load();
    } catch (caught) {
      setError(explainNotesError(caught));
    } finally {
      setBusy(false);
    }
  }, [api, editor, load, onSelectionHandled]);

  const remove = useCallback(async (view: PublicNoteView) => {
    if (!api || !window.confirm(`删除这条笔记（版本 ${view.version}）？`)) return;
    setDeleting(view.externalNoteId);
    setError(null);
    try {
      const receipt = await api.deleteItem(
        { externalNoteId: view.externalNoteId, sourceApp: PUBLIC_NOTES_SOURCE_APP, version: view.version + 1 },
        { idempotencyKey: `pub-note-delete-${view.externalNoteId}-${view.version + 1}` },
      );
      const problem = receiptProblem(receipt);
      if (problem) setError(problem);
      else await load();
    } catch (caught) {
      setError(explainNotesError(caught));
    } finally {
      setDeleting(null);
    }
  }, [api, load]);

  if (!enabled || !identity) return null;

  const renderNote = (view: PublicNoteView) => {
    const href = noteHref(view);
    return (
      <li key={view.externalNoteId} className="public-notes-item" data-color={view.color}>
        <blockquote>{view.highlightText.length > 160 ? `${view.highlightText.slice(0, 160)}…` : view.highlightText}</blockquote>
        {view.noteMarkdown ? <p className="public-notes-note">{view.noteMarkdown}</p> : null}
        <div className="public-notes-meta">
          {view.tags.map((tag) => <span key={tag} className="public-notes-tag">#{tag}</span>)}
          <time dateTime={view.updatedAt}>{view.updatedAt.slice(0, 10)}</time>
          <span>版本 {view.version}</span>
        </div>
        <div className="public-notes-actions">
          {href ? <a href={href}>查看原文</a> : <span className="public-notes-muted">原文定位不可用</span>}
          {canWrite ? <button type="button" onClick={() => startEdit(view)}>编辑</button> : null}
          {canWrite ? <button type="button" disabled={deleting === view.externalNoteId} onClick={() => void remove(view)}>删除</button> : null}
        </div>
      </li>
    );
  };

  return (
    <>
      <button type="button" className="public-notes-tab" aria-expanded={open} aria-controls="public-notes-drawer"
        onClick={() => { if (open) close(); else setOpen(true); }}>
        笔记{groups.current.length > 0 ? <span className="public-notes-count">{groups.current.length}</span> : null}
      </button>
      <aside id="public-notes-drawer" className="public-notes-drawer" data-open={open} aria-label="原文笔记">
        <header className="public-notes-head">
          <div>
            <strong>原文笔记</strong>
            <small>{source.kind === "daily" ? "日报" : "专题"} · {source.id}</small>
          </div>
          <button type="button" className="public-notes-close" onClick={close} aria-label="关闭笔记面板">×</button>
        </header>
        {!session ? (
          <div className="public-notes-empty">
            <p>请先{login ? <a href={login}>登录工作台</a> : "在工作台登录"}后使用笔记。</p>
            <button type="button" className="public-notes-back" onClick={close}>返回阅读</button>
          </div>
        ) : editor ? (
          <WorkbenchNoteEditor
            mode={editor.mode}
            initialHighlightText={editor.highlightText}
            initialNoteMarkdown={editor.draft.noteMarkdown}
            initialColor={editor.draft.color}
            initialTags={editor.draft.tags}
            targetLabel={`${source.kind === "daily" ? "日报" : "专题"} ${source.id} · 固定版本`}
            archived={false}
            canWrite={canWrite}
            busy={busy}
            error={error}
            onReloadLatest={() => { setError(null); void load(); }}
            onSubmit={save}
            onCancel={() => { if (selection) { onSelectionHandled(); } setEditor(null); setError(null); }}
          />
        ) : (
          <div className="public-notes-body">
            {loading ? <p className="public-notes-empty">正在加载笔记…</p> : null}
            {error ? <p className="public-notes-error" role="alert">{error}</p> : null}
            {!loading && groups.current.length === 0 ? (
              <p className="public-notes-empty">这个版本还没有笔记。选中正文文字后点「添加笔记」。</p>
            ) : null}
            <ul className="public-notes-list">{groups.current.map(renderNote)}</ul>
            {groups.otherVersions.length > 0 ? (
              <details className="public-notes-versions">
                <summary>其他版本的笔记（{groups.otherVersions.length}）</summary>
                <ul className="public-notes-list">{groups.otherVersions.map(renderNote)}</ul>
              </details>
            ) : null}
          </div>
        )}
      </aside>
    </>
  );
}
