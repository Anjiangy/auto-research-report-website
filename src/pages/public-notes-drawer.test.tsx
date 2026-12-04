// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import PublicNotesDrawer from "./PublicNotesDrawer";
import type { PublicSelection } from "./public-content-source";

const mocks = vi.hoisted(() => ({
  listItems: vi.fn(),
  upsertItem: vi.fn(),
  deleteItem: vi.fn(),
  session: { current: null as null | { member: { role: string } } },
}));

vi.mock("./WorkbenchSession", () => ({
  useWorkbenchSession: () => ({
    api: { marker: "test-api" },
    session: mocks.session.current,
    onClearMemory: () => () => {},
  }),
}));

vi.mock("./workbench-notes-api", () => ({
  WorkbenchNotesApi: class {
    listItems = mocks.listItems;
    upsertItem = mocks.upsertItem;
    deleteItem = mocks.deleteItem;
  },
}));

const VERSION = "a".repeat(64);
const IDENTITY = `daily:2026-12-03@${VERSION}`;
const source = { kind: "daily" as const, id: "2026-12-03", version: VERSION };
const ANCHOR = "pub-sel:v1?ptr=%2Fsections%2F0%2Fparagraphs%2F0&s=0&e=4";
const selection: PublicSelection = {
  source,
  target: { dailyReportId: IDENTITY, anchor: ANCHOR },
  highlightText: "原文片段",
  blockPointer: "/sections/0/paragraphs/0",
  start: 0,
  end: 4,
};

function storedNote(overrides: Record<string, unknown> = {}) {
  return {
    operation: "upsert",
    externalNoteId: "note-1",
    sourceApp: "workbench-web",
    version: 1,
    visibility: "private",
    createdAt: "2026-12-03T09:00:00.000Z",
    updatedAt: "2026-12-03T10:00:00.000Z",
    target: { dailyReportId: IDENTITY, anchor: selection.target.anchor },
    highlightText: "原文片段",
    noteMarkdown: "已有笔记",
    tags: ["kv"],
    color: "yellow",
    noteId: "n-1",
    indexState: "indexed",
    ...overrides,
  };
}

function receipt(status: string) {
  return {
    requestId: "r1",
    externalNoteId: "note-1",
    sourceApp: "workbench-web",
    version: 1,
    status,
    noteId: "n-1",
    indexState: "indexed",
  };
}

beforeEach(() => {
  vi.stubEnv("VITE_WORKBENCH_MODE", "enabled");
  mocks.session.current = { member: { role: "researcher" } };
  mocks.listItems.mockReset().mockResolvedValue({ items: [storedNote()], nextCursor: null, hasMore: false });
  mocks.upsertItem.mockReset().mockResolvedValue(receipt("applied"));
  mocks.deleteItem.mockReset().mockResolvedValue(receipt("deleted"));
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("public notes drawer", () => {
  it("lists notes for the current document version", async () => {
    render(<PublicNotesDrawer source={source} selection={null} onSelectionHandled={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "笔记" }));
    expect(await screen.findByText("已有笔记")).toBeTruthy();
    expect(mocks.listItems).toHaveBeenCalledWith(expect.objectContaining({ sourceApp: "workbench-web" }), expect.any(AbortSignal));
    expect(screen.getByText("查看原文")).toBeTruthy();
  });

  it("opens a create editor from a capture and saves a private upsert", async () => {
    const handled = vi.fn();
    render(<PublicNotesDrawer source={source} selection={selection} onSelectionHandled={handled} />);
    fireEvent.change(screen.getByLabelText("自写笔记正文"), { target: { value: "新笔记正文" } });
    fireEvent.click(screen.getByRole("button", { name: "保存笔记" }));
    await waitFor(() => expect(mocks.upsertItem).toHaveBeenCalledTimes(1));
    const [event, options] = mocks.upsertItem.mock.calls[0];
    expect(event).toMatchObject({
      operation: "upsert",
      sourceApp: "workbench-web",
      visibility: "private",
      version: 1,
      noteMarkdown: "新笔记正文",
      target: { dailyReportId: IDENTITY },
    });
    expect(options.idempotencyKey).toMatch(/^pub-note-/);
    await waitFor(() => expect(handled).toHaveBeenCalled());
  });

  it("keeps the editor open and explains a version conflict", async () => {
    mocks.upsertItem.mockResolvedValue(receipt("version_conflict"));
    render(<PublicNotesDrawer source={source} selection={selection} onSelectionHandled={() => {}} />);
    fireEvent.change(screen.getByLabelText("自写笔记正文"), { target: { value: "正文" } });
    fireEvent.click(screen.getByRole("button", { name: "保存笔记" }));
    expect(await screen.findByText(/重新加载最新版本/)).toBeTruthy();
    expect(screen.getByLabelText("自写笔记正文")).toBeTruthy();
  });

  it("lets a signed-out visitor close the drawer and reflow the article", async () => {
    mocks.session.current = null;
    render(<PublicNotesDrawer source={source} selection={null} onSelectionHandled={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "笔记" }));
    expect(await screen.findByText(/后使用笔记/)).toBeTruthy();
    await waitFor(() => expect(document.body.classList.contains("public-notes-open")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "返回阅读" }));
    await waitFor(() => expect(document.body.classList.contains("public-notes-open")).toBe(false));
    expect(screen.getByRole("button", { name: "笔记" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("closes on Escape and keeps the page class in sync", async () => {
    render(<PublicNotesDrawer source={source} selection={null} onSelectionHandled={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "笔记" }));
    await waitFor(() => expect(document.body.classList.contains("public-notes-open")).toBe(true));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(document.body.classList.contains("public-notes-open")).toBe(false));
  });
});
