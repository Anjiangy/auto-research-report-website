import { useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { useWorkbenchSession } from "./WorkbenchSession";
import { loginRouteFor } from "./workbench-navigation";
import type { PublicSelection } from "./public-content-source";
import "./content-feedback.css";

export const reasonLabels: Record<string, string> = {
  clear: "讲解清楚", well_supported: "证据充分", factual_error: "事实错误",
  missing_condition: "缺少条件", citation_mismatch: "引用不符", hard_to_follow: "难以理解", other: "其他",
};
export type Evaluation = { rating: "helpful" | "problem"; reason: string | null; note: string };
export const emptyEvaluation: Evaluation = { rating: "helpful", reason: null, note: "" };
const reasons = { helpful: ["clear", "well_supported"], problem: ["factual_error", "missing_condition", "citation_mismatch", "hard_to_follow", "other"] };

export function EvaluationForm({ initial, save, label }: {
  initial: Evaluation; save: (value: Evaluation) => Promise<void>; label: string;
}) {
  const [value, setValue] = useState(initial), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try { await save(value); }
    catch (e) { setError(e instanceof Error ? e.message : "提交失败，请重试。"); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit} className="feedback-form"><fieldset disabled={busy}>
    <legend>内容评价</legend>
    <label>评价<select value={value.rating} onChange={e => setValue({ ...value, rating: e.target.value as Evaluation["rating"], reason: null })}>
      <option value="helpful">有帮助</option><option value="problem">存在问题</option></select></label>
    <label>原因<select required={value.rating === "problem"} value={value.reason || ""} onChange={e => setValue({ ...value, reason: e.target.value || null })}>
      <option value="">{value.rating === "problem" ? "请选择原因" : "可选"}</option>
      {reasons[value.rating].map(r => <option key={r} value={r}>{reasonLabels[r]}</option>)}</select></label>
    <label>补充说明<textarea value={value.note} maxLength={4000} required={value.reason === "other"} onChange={e => setValue({ ...value, note: e.target.value })} /></label>
    <button disabled={busy || (value.reason === "other" && !value.note.trim())}>{busy ? "正在保存…" : label}</button>
    </fieldset>{error && <p role="alert">{error}</p>}</form>;
}

export function SelectionFeedback({ selection, preview }: { selection: PublicSelection; preview: boolean }) {
  const state = useWorkbenchSession(), location = useLocation();
  const [open, setOpen] = useState(false), [receipt, setReceipt] = useState("");
  const [requestKey] = useState(() => crypto.randomUUID());
  return <div className="selection-feedback">
    <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)}>反馈</button>
    {open && (preview ? <p>公开预览仅展示选文。真实提交请进入工作台。</p>
      : !state?.session ? <Link to={loginRouteFor(location.pathname, location.search)}>登录后反馈</Link>
      : state.session.member.role === "viewer" ? <p>当前账号仅可查看。</p>
      : receipt ? <p role="status">已收到反馈。<Link to={"/feedback?id=" + receipt}>查看我的反馈</Link></p>
      : <EvaluationForm initial={emptyEvaluation} label="提交反馈" save={async value => {
          const result = await state.api.feedback<{id: string}>("items", "POST",
            { target: selection.target, highlightText: selection.highlightText, ...value }, requestKey);
          setReceipt(result.id);
        }} />)}
  </div>;
}
