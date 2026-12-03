// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EvaluationForm, emptyEvaluation } from "./SelectionFeedback";
import { safeNextPath, siteLoginReturn } from "./workbench-navigation";

afterEach(cleanup);

describe("feedback evaluation", () => {
  it("submits a positive rating without a reason", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<EvaluationForm initial={emptyEvaluation} label="提交反馈" save={save} />);
    fireEvent.click(screen.getByRole("button", {name: "提交反馈"}));
    await waitFor(() => expect(save).toHaveBeenCalledWith({rating: "helpful", reason: null, note: ""}));
  });
  it("requires a reason for problems and a nonblank explanation for other", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<EvaluationForm initial={emptyEvaluation} label="提交反馈" save={save} />);
    fireEvent.change(screen.getByLabelText("评价"), {target: {value: "problem"}});
    fireEvent.click(screen.getByRole("button", {name: "提交反馈"}));
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("原因"), {target: {value: "other"}});
    fireEvent.change(screen.getByLabelText("补充说明"), {target: {value: "  "}});
    expect((screen.getByRole("button", {name: "提交反馈"}) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("补充说明"), {target: {value: "遗漏引用"}});
    fireEvent.click(screen.getByRole("button", {name: "提交反馈"}));
    await waitFor(() => expect(save).toHaveBeenCalledWith({rating: "problem", reason: "other", note: "遗漏引用"}));
  });
  it("recognizes the same-origin feedback login return", () => {
    expect(siteLoginReturn("/feedback")).toBe("/#/feedback");
    expect(safeNextPath("/feedback")).toBe("/feedback");
  });
});
