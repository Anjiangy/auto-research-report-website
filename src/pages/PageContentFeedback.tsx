import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronUp, Link2, MessageSquareText } from "lucide-react";
import { createPortal } from "react-dom";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { FeedbackSubmission } from "./SelectionFeedback";
import { useWorkbenchSession } from "./WorkbenchSession";
import { workbenchLoginEntry } from "./workbench-api";
import { loginRouteFor } from "./workbench-navigation";
import {
  encodePublicAnchor,
  publicSelectionPath,
  resolvePublicSelection,
  sourceIdentity,
  type PublicSelection,
} from "./public-content-source";
import PublicContentSelection from "./PublicContentSelection";
import {
  byteHash,
  graphicFingerprint,
  feedbackGraphicAt,
  matchPageRange,
  pageBlocks,
  publicPageRoot,
  publicPageRoute,
  usesReportSelection,
  type PageDocument,
  type RenderedBlock,
} from "./public-page-dom";
import "./content-feedback.css";

const base = import.meta.env.BASE_URL + "feedback-pages/";
const workbench = import.meta.env.VITE_WORKBENCH_MODE === "enabled";
const mirrorLogin = workbenchLoginEntry(import.meta.env.VITE_WORKBENCH_ORIGIN);
const digest = /^[a-f0-9]{64}$/;
const pointer = (i: number) => "/blocks/" + i;
const projection = (doc: PageDocument) => new Map(doc.blocks.map((b, i) => [pointer(i), b.text]));
async function loadDocument(version: string, signal: AbortSignal) {
  if (!digest.test(version)) throw Error("原文版本无效。");
  const r = await fetch(base + "documents/" + version + ".json", { signal });
  if (!r.ok) throw Error("该版本的原文暂不可用。");
  const bytes = await r.arrayBuffer();
  if ((await byteHash(bytes)) !== version) throw Error("该版本的原文核验失败。");
  return JSON.parse(new TextDecoder().decode(bytes)) as PageDocument;
}

export function PinnedPublicPage() {
  const { id } = useParams(),
    [params] = useSearchParams(),
    version = params.get("version") ?? "";
  const [result, setResult] = useState<{ version: string; doc?: PageDocument }>();
  useEffect(() => {
    const c = new AbortController();
    loadDocument(version, c.signal)
      .then((doc) => {
        if (!c.signal.aborted) setResult({ version, doc });
      })
      .catch(() => {
        if (!c.signal.aborted) setResult({ version });
      });
    return () => c.abort();
  }, [version]);
  const doc = result?.version === version && result.doc?.page === id ? result.doc : undefined;
  const blocks = useMemo(() => (doc ? projection(doc) : new Map<string, string>()), [doc]);
  if (!doc)
    return (
      <p role="status">
        {result?.version === version ? "该版本的页面原文暂不可用。" : "正在读取固定版本原文…"}
      </p>
    );
  return (
    <PublicContentSelection source={{ kind: "page", id: doc.page, version }} blocks={blocks}>
      <article className="feedback-card page-feedback-source">
        <h1>{doc.title}</h1>
        {doc.blocks.map((b, i) => (
          <div key={i}>
            {b.context && b.context !== doc.blocks[i - 1]?.context && <h3>{b.context}</h3>}
            {b.imageUrl && /^https?:\/\//.test(b.imageUrl) && (
              <a href={b.imageUrl} target="_blank" rel="noreferrer">
                外链图片原地址
              </a>
            )}
            {b.media && digest.test(b.media) && (
              <img
                className="feedback-figure"
                alt={b.text}
                src={base + "media/" + b.media + ".png"}
                loading="lazy"
              />
            )}
            <p data-report-pointer={pointer(i)}>{b.text}</p>
          </div>
        ))}
      </article>
    </PublicContentSelection>
  );
}

function boundary(blocks: RenderedBlock[], node: Node, offset: number, end: boolean) {
  let textNode = node,
    units = offset;
  if (node.nodeType !== Node.TEXT_NODE) {
    const child = node.childNodes[end ? offset - 1 : offset];
    if (!child) return;
    const within = blocks.flatMap((b) => b.nodes).filter((n) => child.contains(n));
    const n = end ? within.at(-1) : within[0];
    if (!n) return;
    textNode = n;
    units = end ? n.length : 0;
  }
  const index = blocks.findIndex((b) => b.nodes.includes(textNode as Text));
  if (index < 0) return;
  const nodes = blocks[index].nodes;
  const prefix =
    nodes
      .slice(0, nodes.indexOf(textNode as Text))
      .map((n) => n.data)
      .join("") + (textNode.textContent ?? "").slice(0, units);
  return { index, offset: Array.from(prefix).length };
}

type Candidate = { selection: PublicSelection; context: string; media?: string; imageUrl?: string };
export function PageContentFeedback() {
  const location = useLocation();
  const route = publicPageRoute(location.pathname + location.search);
  const state = useWorkbenchSession();
  const owner = state?.session?.member.user_id;
  const [candidate, setCandidate] = useState<Candidate>();
  const [open, setOpen] = useState(false),
    [notice, setNotice] = useState("");
  const [host, setHost] = useState<Element>();
  const [pageChoice, setPageChoice] = useState<Candidate>();
  const [copyResult, setCopyResult] = useState("");
  const [imageOffer, setImageOffer] = useState<Element>();
  const chooseImage = useRef<(image: Element) => void>(() => {});
  const trigger = useRef<HTMLButtonElement>(null);
  const endpoint = useRef<Range | Element>(undefined);
  const [position, setPosition] = useState<{ left: number; top: number }>();
  useLayoutEffect(() => {
    if (!host || open || (!candidate && !notice)) return;
    function place() {
      const anchor = endpoint.current;
      const button = trigger.current;
      if (!anchor || !button) return;
      const rect = anchor.getBoundingClientRect();
      const { width, height } = button.getBoundingClientRect();
      const gap = 6;
      const edge = 8;
      const maxLeft = document.documentElement.clientWidth - width - edge;
      const maxTop = window.innerHeight - height - edge;
      const beside = rect.right + gap + width <= document.documentElement.clientWidth - edge;
      const top = beside ? rect.top : rect.bottom + gap <= maxTop ? rect.bottom + gap : rect.top - height - gap;
      setPosition({
        left: Math.max(edge, Math.min(beside ? rect.right + gap : rect.right - width, maxLeft)),
        top: Math.max(edge, Math.min(top, maxTop)),
      });
    }
    place();
    // Related content and web fonts can move the quote without scrolling the window.
    const root = publicPageRoot();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    if (root) observer?.observe(root);
    if (trigger.current) observer?.observe(trigger.current);
    document.fonts?.addEventListener("loadingdone", place);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer?.disconnect();
      document.fonts?.removeEventListener("loadingdone", place);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [host, candidate, notice, open]);
  useEffect(() => {
    endpoint.current = undefined;
    setPosition(undefined);
    setCandidate(undefined);
    setOpen(false);
    setNotice("");
    setHost(undefined);
    setImageOffer(undefined);
    setPageChoice(undefined);
    setCopyResult("");
    if (!route || (!workbench && !mirrorLogin && import.meta.env.VITE_PUBLIC_SELECTION_PREVIEW !== "true"))
      return;
    const controller = new AbortController();
    document.documentElement.setAttribute("data-page-feedback-enabled", "");
    let generation = 0,
      timer = 0,
      draggedButton: Element | null = null;
    let activeRange = "";
    let pending: Promise<{ version: string; doc: PageDocument }> | undefined;
    let pendingRoute = "";
    function published(root: Element) {
      const daily = root.querySelector<HTMLElement>("[data-feedback-day][data-feedback-version]")?.dataset;
      const key = daily ? "/reports/" + daily.feedbackDay + "?version=" + daily.feedbackVersion : route!;
      if (key !== pendingRoute) {
        pending = undefined;
        pendingRoute = key;
      }
      return (pending ??= (async () => {
        const r = await fetch(base + "index.json", { signal: controller.signal, cache: "no-cache" });
        if (!r.ok) throw Error("反馈原文目录暂不可用，请稍后重试。");
        const index = (await r.json()) as Record<string, string>;
        if (!Object.hasOwn(index, key)) throw Error("此页面状态尚无可核验的公开版本。");
        const version = index[key];
        return { version, doc: await loadDocument(version, controller.signal) };
      })().catch((e) => {
        pending = undefined;
        throw e;
      }));
    }
    async function capture(graphic?: Element) {
      const root = publicPageRoot(),
        s = window.getSelection();
      if (!root || (!graphic && (!s?.rangeCount || s.isCollapsed))) return;
      const range = !graphic && s?.rangeCount ? s.getRangeAt(0) : undefined;
      if (range && (!root.contains(range.startContainer) || !root.contains(range.endContainer))) return;
      const el = (n: Node) => (n.nodeType === 1 ? (n as Element) : n.parentElement);
      if (
        range &&
        (el(range.startContainer)?.closest("[data-page-feedback],input,textarea,[contenteditable=true]") ||
          el(range.endContainer)?.closest("[data-page-feedback]"))
      )
        return;
      if (range && usesReportSelection(range, root)) {
        ++generation;
        setCandidate(undefined);
        setNotice("");
        return;
      }
      if (range && s?.focusNode) {
        const caret = range.cloneRange();
        caret.setStart(s.focusNode, s.focusOffset);
        caret.collapse(true);
        endpoint.current = caret.getClientRects().length ? caret : range.cloneRange();
      } else {
        endpoint.current = graphic;
      }
      const serial = ++generation;
      const rendered = pageBlocks(root);
      const imageIndex = graphic ? rendered.findIndex((b) => b.graphic === graphic) : -1;
      const first = range
        ? boundary(rendered, range.startContainer, range.startOffset, false)
        : { index: imageIndex, offset: 0 };
      const last = range
        ? boundary(rendered, range.endContainer, range.endOffset, true)
        : { index: imageIndex, offset: Array.from(rendered[imageIndex]?.text ?? "").length };
      if (!first || !last || first.index < 0 || last.index < first.index) return;
      const rangeId = [
        first.index,
        first.offset,
        last.index,
        last.offset,
        rendered[first.index].text,
        rendered[last.index].text,
      ].join("|");
      if (activeRange !== rangeId) {
        activeRange = rangeId;
        setCandidate(undefined);
        setNotice("");
        setPageChoice(undefined);
      }
      setHost(root.matches("dialog,[role=dialog]") ? root : document.body);
      let fallback: Candidate | undefined;
      try {
        const { version, doc } = await published(root);
        if (controller.signal.aborted || generation !== serial) return;
        const source = { kind: "page" as const, id: doc.page, version };
        const blocks = projection(doc);
        const heading = doc.blocks.findIndex((b) => b.text.trim() === doc.title);
        if (heading >= 0) {
          const title = doc.blocks[heading].text;
          const target = {
            dailyReportId: sourceIdentity(source),
            anchor: encodePublicAnchor(pointer(heading), 0, Array.from(title).length),
          };
          fallback = {
            selection: resolvePublicSelection(source, blocks, target, title),
            context: "整页反馈 · " + doc.title,
          };
        }
        if (rendered.slice(first.index, last.index + 1).some((b) => b.element.checkVisibility?.() === false))
          throw Error("选区中有隐藏段落，请展开后重新选取。");
        const start = matchPageRange(rendered, first.index, last.index, doc.blocks);
        if (start < 0) throw Error("当前选区与已发布原文不一致，请刷新或缩短选区后重试。");
        const end = start + last.index - first.index,
          block = doc.blocks[start];
        for (let i = first.index; i <= last.index; i++) {
          const figure = rendered[i].graphic,
            publishedBlock = doc.blocks[start + i - first.index];
          if (
            figure &&
            ((!publishedBlock.media && !publishedBlock.imageUrl) ||
              (await graphicFingerprint(figure)) !== publishedBlock.fingerprint)
          )
            throw Error("图片当前状态与已归档的版本不同。");
        }
        const anchor = encodePublicAnchor(pointer(start), first.offset, last.offset, pointer(end));
        const selection = resolvePublicSelection(source, blocks, {
          dailyReportId: sourceIdentity(source),
          anchor,
        });
        if (controller.signal.aborted || generation !== serial) return;
        setPageChoice(undefined);
        setCopyResult("");
        setNotice("");
        setCandidate({
          selection,
          context: block.context,
          media: graphic ? block.media : undefined,
          imageUrl: graphic ? block.imageUrl : undefined,
        });
      } catch (e) {
        if (!controller.signal.aborted && generation === serial) {
          setCandidate(undefined);
          setPageChoice(fallback);
          setNotice(e instanceof Error ? e.message : "原文暂不可用。");
        }
      }
    }
    function finish(event: Event) {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest("[data-page-feedback],.public-selection-rail,input,textarea,select"))
        return;
      const root = publicPageRoot();
      if (!root?.contains(target)) return;
      window.clearTimeout(timer);
      const s = window.getSelection(),
        range = s?.rangeCount ? s.getRangeAt(0) : undefined;
      const image = feedbackGraphicAt(target, event);
      if (s && !s.isCollapsed && range && root.contains(range.commonAncestorContainer)) {
        const card = target.closest("button.acl-summary-card");
        if (card && card.contains(range.commonAncestorContainer)) draggedButton = card;
        if (!s.toString().trim() && image) void capture(image);
        else void capture();
        return;
      }
      if (
        image &&
        !target.closest("button:not(.acl-summary-card),nav") &&
        pageBlocks(root).some((b) => b.graphic === image)
      ) {
        void capture(image);
        return;
      }
      ++generation;
      setCandidate(undefined);
      setOpen(false);
      setNotice("");
    }
    function click(e: MouseEvent) {
      if (draggedButton && e.target instanceof Node && draggedButton.contains(e.target)) {
        e.stopPropagation();
        e.preventDefault();
      }
      draggedButton = null;
    }
    chooseImage.current = (image) => {
      void capture(image);
      setOpen(true);
    };
    function offer(event: Event) {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest("[data-page-feedback]")) return;
      const image =
        feedbackGraphicAt(target, event) ??
        (event.type === "focusin" ? target.querySelector("img,svg[role=img]") : null);
      const root = publicPageRoot();
      if (!root || !image || !root.contains(image) || image.closest("nav,[aria-hidden=true]")) return;
      setImageOffer(image);
      setHost(root.matches("dialog,[role=dialog]") ? root : document.body);
    }
    function down(e: Event) {
      draggedButton = null;
      if (e.target instanceof Element && !e.target.closest("[data-page-feedback]")) setImageOffer(undefined);
    }
    document.addEventListener("pointerover", offer);
    document.addEventListener("focusin", offer);
    function focusImages() {
      const root = publicPageRoot();
      if (!root) return;
      for (const image of root.querySelectorAll("img, svg[role=img], figure svg, canvas")) {
        if (
          image.closest("button,a,[data-page-feedback],[aria-hidden=true]") ||
          image.hasAttribute("tabindex")
        )
          continue;
        image.setAttribute("tabindex", "0");
        image.setAttribute("aria-keyshortcuts", "Enter");
        image.setAttribute("data-feedback-focusable", "");
      }
    }
    focusImages();
    const main = document.getElementById("main-content");
    const observer = new MutationObserver(focusImages);
    if (main) observer.observe(main, { childList: true, subtree: true });
    function change() {
      window.clearTimeout(timer);
      if (document.activeElement?.closest("[data-page-feedback],input,textarea,select")) return;
      if (!window.getSelection()?.isCollapsed) timer = window.setTimeout(() => void capture(), 150);
    }
    function keyboard(e: KeyboardEvent) {
      const image = e.target instanceof Element ? e.target.closest("[data-feedback-focusable]") : null;
      if (image && e.key === "Enter") {
        e.preventDefault();
        void capture(image);
        setOpen(true);
        return;
      }
      if (e.key === "Escape" && document.activeElement?.closest("[data-page-feedback]")) {
        e.stopImmediatePropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", finish);
    document.addEventListener("selectionchange", change);
    document.addEventListener("click", click, true);
    document.addEventListener("keydown", keyboard, true);
    const unregister = state?.onClearMemory?.(() => {
      ++generation;
      setOpen(false);
      setCandidate(undefined);
      setNotice("");
    });
    return () => {
      document.removeEventListener("pointerover", offer);
      document.removeEventListener("focusin", offer);
      observer.disconnect();
      main?.querySelectorAll("[data-feedback-focusable]").forEach((el) => {
        el.removeAttribute("tabindex");
        el.removeAttribute("aria-keyshortcuts");
        el.removeAttribute("data-feedback-focusable");
      });
      unregister?.();
      document.documentElement.removeAttribute("data-page-feedback-enabled");
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("selectionchange", change);
      document.removeEventListener("click", click, true);
      document.removeEventListener("keydown", keyboard, true);
    };
  }, [route, owner, location.key, state?.onClearMemory]);
  if (!host) return null;
  if (!candidate && !notice) {
    if (!imageOffer?.isConnected) return null;
    return createPortal(
      <aside
        className="page-feedback-tools"
        data-page-feedback=""
        data-selection-ignore="true"
        aria-label="图片操作"
      >
        <button type="button" onClick={() => chooseImage.current(imageOffer)}>
          反馈此图
        </button>
      </aside>,
      host,
    );
  }
  const selection = candidate?.selection;
  return createPortal(
    <aside
      className="page-feedback-tools"
      data-page-feedback=""
      data-selection-ignore="true"
      style={!open && position ? { ...position, right: "auto" } : undefined}
      aria-label="页面内容反馈"
    >
      <button type="button" ref={trigger} aria-expanded={open} onClick={() => setOpen(!open)}>
        <MessageSquareText size={16} aria-hidden="true" />
        {candidate?.media || candidate?.imageUrl ? "图片反馈" : "选文反馈"}
      </button>
      <div hidden={!open} className="page-feedback-panel">
        <div className="page-feedback-heading">
          <strong>内容反馈</strong>
          <button type="button" onClick={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }); }}>
            <ChevronUp size={15} aria-hidden="true" /> 收起
          </button>
        </div>
        {notice && <p role="status">{notice}</p>}
        {!candidate && pageChoice && (
          <button
            type="button"
            onClick={() => {
              setCandidate(pageChoice);
              setPageChoice(undefined);
              setNotice("");
            }}
          >
            改为反馈整页（引用页面标题）
          </button>
        )}
        {candidate && selection && (
          <>
            {candidate.context && <small className="page-feedback-context">{candidate.context}</small>}
            {candidate.imageUrl && (
              <p>
                反馈将关联此图片的发布地址和图注。
                <a href={candidate.imageUrl} target="_blank" rel="noreferrer">
                  打开原图
                </a>
              </p>
            )}
            {candidate.media && (
              <img
                className="feedback-figure"
                alt={selection.highlightText}
                src={base + "media/" + candidate.media + ".png"}
              />
            )}
            <blockquote>{selection.highlightText}</blockquote>
            <button
              type="button"
              onClick={async () => {
                try {
                  const url = new URL(window.location.href);
                  url.hash = publicSelectionPath(selection.target);
                  url.search = "";
                  await navigator.clipboard.writeText(url.href);
                  setCopyResult("定位链接已复制");
                } catch {
                  setCopyResult("浏览器未允许复制链接");
                }
              }}
            >
              <Link2 size={15} aria-hidden="true" /> 复制定位
            </button>
            {copyResult && <small role="status">{copyResult}</small>}
            {!workbench ? (
              mirrorLogin ? (
                <a href={new URL(mirrorLogin).origin + "/#" + publicSelectionPath(selection.target)}>
                  去工作台反馈
                </a>
              ) : (
                <p>公开预览可复制固定版本定位，提交请进入工作台。</p>
              )
            ) : !state?.session ? (
              <Link to={loginRouteFor(publicSelectionPath(selection.target))}>登录后反馈</Link>
            ) : state.session.member.role === "viewer" ? (
              <p>当前账号仅可查看。</p>
            ) : (
              <FeedbackSubmission
                key={owner + selection.target.dailyReportId + selection.target.anchor}
                api={state.api}
                owner={state.session.member.user_id}
                selection={selection}
              />
            )}
          </>
        )}
      </div>
    </aside>,
    host,
  );
}
