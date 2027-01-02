import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";

const rpcCallMock = vi.fn();
const rpcClient = {
  call: (name: string, payload?: unknown) => rpcCallMock(name, payload),
};

vi.mock("@get-bb/plugin-sdk/app", () => ({
  useRpc: () => rpcClient,
}));

vi.mock("@/components/ui/icon", () => ({
  Icon: ({ name }: { name: string }) => <span data-testid={`icon-${name}`} aria-hidden="true" />,
}));

import {
  NewTaskDialog,
  QUICK_ADD_SPLIT_NOTICE,
  QuickAdd,
  TASK_DESCRIPTION_MAX,
  TASK_SHORT_TITLE_MAX,
  TASK_TITLE_MAX,
  formatTaskCreateError,
  planQuickAdd,
  shortenTitle,
} from "./NewTaskDialog";

const createdTask = (over: Record<string, unknown> = {}) => ({
  id: "task_1",
  key: "DEMO-1",
  title: "Ship it",
  status: "backlog",
  column: "backlog",
  priority: "none",
  updatedAt: "2027-01-02T00:00:00.000Z",
  pr: null,
  track: null,
  exploration: null,
  clearedBlockers: null,
  design: null,
  holdouts: null,
  ...over,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  rpcCallMock.mockReset();
  // jsdom lacks matchMedia; desktop dialog path matches (min-width: 768px).
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
});

describe("QuickAdd", () => {
  it("renders a visible Add submit button with enterKeyHint=done", () => {
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "New task title" });
    const button = screen.getByRole("button", { name: "Add task" });
    expect(input).toHaveAttribute("enterkeyhint", "done");
    expect(button).toBeVisible();
    expect(button).toHaveAttribute("type", "submit");
    expect(button).toHaveAttribute("aria-disabled", "true");
    // Tapping Add while empty must still prevent mousedown blur so the keyboard stays up.
    input.focus();
    const emptyDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button.dispatchEvent(emptyDown);
    expect(emptyDown.defaultPrevented).toBe(true);
    expect(input).toHaveFocus();
    fireEvent.click(button);
    expect(rpcCallMock).not.toHaveBeenCalled();
  });

  it("submits once on Enter and clears the input while keeping focus", async () => {
    const onCreated = vi.fn();
    rpcCallMock
      .mockResolvedValueOnce(createdTask({ title: "Fix mobile add" }))
      .mockResolvedValueOnce(createdTask({ title: "Second quick task" }));
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    await userEvent.type(input, "  Fix mobile add  ");
    await userEvent.keyboard("{Enter}");

    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledTimes(1);
    });
    expect(rpcCallMock).toHaveBeenCalledWith("task_create", { prefix: "DEMO", title: "Fix mobile add" });
    await waitFor(() => {
      expect(input).toHaveValue("");
    });
    expect(input).toHaveFocus();
    expect(onCreated).toHaveBeenCalledTimes(1);

    await userEvent.keyboard("Second quick task{Enter}");
    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(2));
    expect(rpcCallMock).toHaveBeenLastCalledWith("task_create", { prefix: "DEMO", title: "Second quick task" });
    expect(input).toHaveFocus();
  });

  it("submits once when tapping the visible Add button", async () => {
    const onCreated = vi.fn();
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "Button add" }));
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    const button = screen.getByRole("button", { name: "Add task" });
    await userEvent.type(input, "Button add");
    expect(button).not.toHaveAttribute("aria-disabled");
    expect(input).toHaveFocus();

    // iOS Safari closes the keyboard and shifts the button mid-tap if mousedown blurs the field.
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(input).toHaveFocus();

    await userEvent.click(button);

    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledTimes(1);
    });
    expect(rpcCallMock).toHaveBeenCalledWith("task_create", { prefix: "DEMO", title: "Button add" });
    await waitFor(() => expect(input).toHaveValue(""));
    expect(input).toHaveFocus();
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("prevents duplicate creates on rapid double tap or double Enter", async () => {
    const pending = deferred<ReturnType<typeof createdTask>>();
    rpcCallMock.mockReturnValueOnce(pending.promise);
    const onCreated = vi.fn();
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    const button = screen.getByRole("button", { name: "Add task" });
    const form = input.closest("form")!;
    input.focus();
    fireEvent.change(input, { target: { value: "Single task" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.submit(form);
    fireEvent.keyDown(input, { key: "Enter" });
    // Second tap on Add while saving must prevent mousedown blur and not submit twice.
    expect(button).toHaveAttribute("aria-disabled", "true");
    const secondTap = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button.dispatchEvent(secondTap);
    expect(secondTap.defaultPrevented).toBe(true);
    expect(input).toHaveFocus();
    fireEvent.click(button);

    expect(rpcCallMock).toHaveBeenCalledTimes(1);
    pending.resolve(createdTask({ title: "Single task" }));
    await waitFor(() => expect(input).toHaveValue(""));
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("creates only one task on double tap when the save finishes at once, and allows re-typing the same text", async () => {
    const onCreated = vi.fn();
    rpcCallMock.mockResolvedValue(createdTask({ title: "Same task" }));
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    const button = screen.getByRole("button", { name: "Add task" });
    fireEvent.change(input, { target: { value: "Same task" } });

    fireEvent.click(button);
    // Allow a fast RPC to resolve and clear inFlightRef before the second tap lands.
    await Promise.resolve();
    await Promise.resolve();
    fireEvent.click(button);

    await waitFor(() => expect(input).toHaveValue(""));
    expect(rpcCallMock).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledTimes(1);

    // Typing the exact same text again after success creates a second task.
    fireEvent.change(input, { target: { value: "Same task" } });
    fireEvent.click(button);
    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(2));
    expect(onCreated).toHaveBeenCalledTimes(2);
  });

  it("creates only one task on double tap when the save takes a second", async () => {
    const pending = deferred<ReturnType<typeof createdTask>>();
    rpcCallMock.mockReturnValueOnce(pending.promise);
    const onCreated = vi.fn();
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    const button = screen.getByRole("button", { name: "Add task" });
    fireEvent.change(input, { target: { value: "Slow task" } });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(rpcCallMock).toHaveBeenCalledTimes(1);
    expect(input).not.toHaveAttribute("readonly");

    pending.resolve(createdTask({ title: "Slow task" }));
    await waitFor(() => expect(input).toHaveValue(""));
    expect(rpcCallMock).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("keeps the textarea editable while saving, strips exact saved prefix, and preserves cursor", async () => {
    const first = deferred<ReturnType<typeof createdTask>>();
    rpcCallMock
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(createdTask({ title: "Second task" }));
    const onCreated = vi.fn();
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" }) as HTMLTextAreaElement;
    input.focus();
    fireEvent.change(input, { target: { value: "First in flight" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).not.toHaveAttribute("readonly");

    // User keeps typing after the sent text while the first save is still pending.
    fireEvent.change(input, { target: { value: "First in flightSecond task" } });
    input.setSelectionRange(21, 21); // cursor inside "Second"
    first.resolve(createdTask({ title: "First in flight" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input).toHaveValue("Second task"));
    // Cursor shifts back by length of stripped prefix ("First in flight" = 15): 21 - 15 = 6.
    expect(input.selectionStart).toBe(6);
    expect(input.selectionEnd).toBe(6);

    // After the first save settles, Enter submits only the remaining second task.
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(2));
    expect(rpcCallMock).toHaveBeenLastCalledWith("task_create", {
      prefix: "DEMO",
      title: "Second task",
    });
    await waitFor(() => expect(input).toHaveValue(""));
  });

  it("leaves the field alone after a slow save if the user edited the saved prefix", async () => {
    const first = deferred<ReturnType<typeof createdTask>>();
    rpcCallMock.mockReturnValueOnce(first.promise);
    const onCreated = vi.fn();
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: "First in flight" } });
    fireEvent.keyDown(input, { key: "Enter" });

    // User edits the start so it no longer begins with the sent text.
    fireEvent.change(input, { target: { value: "Edited first task" } });
    first.resolve(createdTask({ title: "First in flight" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(input).toHaveValue("Edited first task");
  });

  it("defers stripping the saved prefix until IME composition ends", async () => {
    const first = deferred<ReturnType<typeof createdTask>>();
    rpcCallMock.mockReturnValueOnce(first.promise);
    const onCreated = vi.fn();
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: "First " } });
    fireEvent.keyDown(input, { key: "Enter" });

    // Start composing the next word before the first save resolves.
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "First nihon" } });
    first.resolve(createdTask({ title: "First" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    // Field must not be mutated mid-composition.
    expect(input).toHaveValue("First nihon");

    // Once composition ends, the exact sent prefix is stripped cleanly.
    fireEvent.compositionEnd(input, { data: "日本" });
    expect(input).toHaveValue("nihon");
  });

  it("sends only the suffix when tapping Add with a deferred prefix strip still pending and empty suffix sends nothing", async () => {
    const first = deferred<ReturnType<typeof createdTask>>();
    rpcCallMock
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(createdTask({ title: "Bob" }));
    const onCreated = vi.fn();
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    const addBtn = screen.getByRole("button", { name: "Add task" });
    fireEvent.change(input, { target: { value: "Buy milk" } });
    fireEvent.click(addBtn);

    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "Buy milkBob" } });
    first.resolve(createdTask({ title: "Buy milk" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(addBtn).not.toHaveAttribute("aria-busy"));

    // Tap Add while "Bob" is still composing (no compositionend): must send only "Bob".
    fireEvent.click(addBtn);
    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(2));
    expect(rpcCallMock.mock.calls.map((c) => (c[1] as { title: string }).title)).toEqual([
      "Buy milk",
      "Bob",
    ]);
    await waitFor(() => expect(input).toHaveValue(""));

    // If nothing remains after removing the deferred prefix, tapping Add sends nothing.
    const second = deferred<ReturnType<typeof createdTask>>();
    rpcCallMock.mockReturnValueOnce(second.promise);
    fireEvent.change(input, { target: { value: "Only" } });
    fireEvent.click(addBtn);
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "Only   " } });
    second.resolve(createdTask({ title: "Only" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(input).not.toHaveAttribute("aria-busy"));
    expect(rpcCallMock).toHaveBeenCalledTimes(3);
    fireEvent.click(addBtn);
    expect(rpcCallMock).toHaveBeenCalledTimes(3);
  });

  type SubmitTrigger = "enter" | "beforeinput" | "add";
  type SubmitState = "idle" | "saving" | "deferred_strip" | "failed";
  const MATRIX_CASES: Array<{
    state: SubmitState;
    composing: boolean;
    trigger: SubmitTrigger;
    expectedTitles: string[];
  }> = [
    // idle
    { state: "idle", composing: false, trigger: "enter", expectedTitles: ["hello"] },
    { state: "idle", composing: false, trigger: "beforeinput", expectedTitles: ["hello"] },
    { state: "idle", composing: false, trigger: "add", expectedTitles: ["hello"] },
    { state: "idle", composing: true, trigger: "enter", expectedTitles: [] },
    { state: "idle", composing: true, trigger: "beforeinput", expectedTitles: [] },
    { state: "idle", composing: true, trigger: "add", expectedTitles: ["hello"] },
    // saving (first save in flight)
    { state: "saving", composing: false, trigger: "enter", expectedTitles: ["first"] },
    { state: "saving", composing: false, trigger: "beforeinput", expectedTitles: ["first"] },
    { state: "saving", composing: false, trigger: "add", expectedTitles: ["first"] },
    { state: "saving", composing: true, trigger: "enter", expectedTitles: ["first"] },
    { state: "saving", composing: true, trigger: "beforeinput", expectedTitles: ["first"] },
    { state: "saving", composing: true, trigger: "add", expectedTitles: ["first"] },
    // deferred_strip (first save finished while composing; composing=false ends composition first)
    { state: "deferred_strip", composing: false, trigger: "enter", expectedTitles: ["Buy milk", "Bob"] },
    { state: "deferred_strip", composing: false, trigger: "beforeinput", expectedTitles: ["Buy milk", "Bob"] },
    { state: "deferred_strip", composing: false, trigger: "add", expectedTitles: ["Buy milk", "Bob"] },
    { state: "deferred_strip", composing: true, trigger: "enter", expectedTitles: ["Buy milk"] },
    { state: "deferred_strip", composing: true, trigger: "beforeinput", expectedTitles: ["Buy milk"] },
    { state: "deferred_strip", composing: true, trigger: "add", expectedTitles: ["Buy milk", "Bob"] },
    // failed (first save rejected, field keeps text)
    { state: "failed", composing: false, trigger: "enter", expectedTitles: ["retry", "retry"] },
    { state: "failed", composing: false, trigger: "beforeinput", expectedTitles: ["retry", "retry"] },
    { state: "failed", composing: false, trigger: "add", expectedTitles: ["retry", "retry"] },
    { state: "failed", composing: true, trigger: "enter", expectedTitles: ["retry"] },
    { state: "failed", composing: true, trigger: "beforeinput", expectedTitles: ["retry"] },
    { state: "failed", composing: true, trigger: "add", expectedTitles: ["retry", "retry"] },
  ];

  it.each(MATRIX_CASES)(
    "submit matrix: state=$state composing=$composing trigger=$trigger -> $expectedTitles",
    async ({ state, composing, trigger, expectedTitles }) => {
      const onCreated = vi.fn();
      render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);
      const input = screen.getByRole("textbox", { name: "New task title" });
      const addBtn = screen.getByRole("button", { name: "Add task" });

      const fireTrigger = () => {
        if (trigger === "enter") {
          fireEvent.keyDown(input, { key: "Enter" });
        } else if (trigger === "beforeinput") {
          input.dispatchEvent(
            new InputEvent("beforeinput", {
              inputType: "insertLineBreak",
              isComposing: composing,
              bubbles: true,
              cancelable: true,
            }),
          );
        } else {
          fireEvent.click(addBtn);
        }
      };

      if (state === "idle") {
        rpcCallMock.mockResolvedValueOnce(createdTask({ title: "hello" }));
        if (composing) fireEvent.compositionStart(input);
        fireEvent.change(input, { target: { value: "hello" } });
      } else if (state === "saving") {
        const pending = deferred<ReturnType<typeof createdTask>>();
        rpcCallMock.mockReturnValueOnce(pending.promise);
        fireEvent.change(input, { target: { value: "first" } });
        fireEvent.click(addBtn);
        expect(rpcCallMock).toHaveBeenCalledTimes(1);
        if (composing) fireEvent.compositionStart(input);
        fireEvent.change(input, { target: { value: "first more" } });
      } else if (state === "deferred_strip") {
        const first = deferred<ReturnType<typeof createdTask>>();
        rpcCallMock
          .mockReturnValueOnce(first.promise)
          .mockResolvedValueOnce(createdTask({ title: "Bob" }));
        fireEvent.change(input, { target: { value: "Buy milk" } });
        fireEvent.click(addBtn);
        fireEvent.compositionStart(input);
        fireEvent.change(input, { target: { value: "Buy milkBob" } });
        first.resolve(createdTask({ title: "Buy milk" }));
        await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
        // Let React commit pending=false and release inFlightRef before firing the trigger.
        await waitFor(() => expect(input).not.toHaveAttribute("aria-busy"));
        if (!composing) {
          fireEvent.compositionEnd(input, { data: "Bob" });
          await waitFor(() => expect(input).toHaveValue("Bob"));
        }
      } else {
        rpcCallMock
          .mockRejectedValueOnce(new Error("boom"))
          .mockResolvedValueOnce(createdTask({ title: "retry" }));
        fireEvent.change(input, { target: { value: "retry" } });
        fireEvent.click(addBtn);
        expect(await screen.findByRole("alert")).toHaveTextContent("boom");
        await waitFor(() => expect(input).not.toHaveAttribute("aria-busy"));
        if (composing) fireEvent.compositionStart(input);
      }

      fireTrigger();
      // Give any async submit microtask/state update a chance to settle.
      await waitFor(() => {
        const titles = rpcCallMock.mock.calls.map((c) => (c[1] as { title: string }).title);
        expect(titles).toEqual(expectedTitles);
      });
    },
  );

  it("creates only one task on double tap when the save fails, and keeps the text for retry", async () => {
    rpcCallMock.mockRejectedValueOnce(new Error("Tracker down"));
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    const button = screen.getByRole("button", { name: "Add task" });
    fireEvent.change(input, { target: { value: "Retry me" } });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(rpcCallMock).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("alert")).toHaveTextContent("Tracker down");
    expect(input).toHaveValue("Retry me");

    // Explicit retry after failure succeeds.
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "Retry me" }));
    fireEvent.click(button);
    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(input).toHaveValue(""));
  });

  it("creates only one task when Enter and a tap on Add happen together", async () => {
    const onCreated = vi.fn();
    rpcCallMock.mockResolvedValue(createdTask({ title: "Enter plus tap" }));
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    const button = screen.getByRole("button", { name: "Add task" });
    fireEvent.change(input, { target: { value: "Enter plus tap" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await Promise.resolve();
    fireEvent.click(button);

    await waitFor(() => expect(input).toHaveValue(""));
    expect(rpcCallMock).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("ignores Enter while IME composition is active", () => {
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: "Composing" } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(rpcCallMock).not.toHaveBeenCalled();

    const breakWhileComposing = new InputEvent("beforeinput", {
      inputType: "insertLineBreak",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(breakWhileComposing);
    expect(rpcCallMock).not.toHaveBeenCalled();

    // Ending composition with Enter/229 commits the word without submitting the task.
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(rpcCallMock).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    expect(rpcCallMock).not.toHaveBeenCalled();

    // A subsequent Enter after composition ends submits once.
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "Composing" }));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(rpcCallMock).toHaveBeenCalledTimes(1);
    expect(rpcCallMock).toHaveBeenCalledWith("task_create", { prefix: "DEMO", title: "Composing" });
  });

  it("resets composition state when tapping Add without compositionend so the next Enter adds", async () => {
    rpcCallMock
      .mockResolvedValueOnce(createdTask({ title: "hello" }))
      .mockResolvedValueOnce(createdTask({ title: "next" }));
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    const addBtn = screen.getByRole("button", { name: "Add task" });
    fireEvent.focus(input);
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "hello" } });
    // Click Add with composition still open (no compositionend).
    await userEvent.click(addBtn);

    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(1));
    expect(rpcCallMock).toHaveBeenCalledWith("task_create", { prefix: "DEMO", title: "hello" });
    await waitFor(() => expect(input).toHaveValue(""));

    // Late compositionend carrying the already-submitted word must not restore it.
    fireEvent.compositionEnd(input, { data: "hello" });
    expect(input).toHaveValue("");

    // Plain Enter now submits the next task instead of inserting a line break.
    fireEvent.change(input, { target: { value: "next" } });
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(2));
    expect(rpcCallMock).toHaveBeenLastCalledWith("task_create", { prefix: "DEMO", title: "next" });
  });

  it("resets composition state on blur so refocus + Enter submits", async () => {
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "after blur" }));
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "after blur" } });
    fireEvent.blur(input);
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(1));
    expect(rpcCallMock).toHaveBeenCalledWith("task_create", { prefix: "DEMO", title: "after blur" });
  });

  it("submits once on Android keyCode 229 / Unidentified followed by beforeinput insertLineBreak", async () => {
    const onCreated = vi.fn();
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "Android task" }));
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: "Android task" } });
    fireEvent.keyDown(input, { key: "Unidentified", keyCode: 229 });
    expect(rpcCallMock).not.toHaveBeenCalled();

    const ev = new InputEvent("beforeinput", {
      inputType: "insertLineBreak",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(1));
    expect(rpcCallMock).toHaveBeenCalledWith("task_create", { prefix: "DEMO", title: "Android task" });
    await waitFor(() => expect(input).toHaveValue(""));
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("submits once on beforeinput insertParagraph and bare insertText newline", async () => {
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "Paragraph task" }));
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: "Paragraph task" } });
    const paragraph = new InputEvent("beforeinput", {
      inputType: "insertParagraph",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(paragraph);
    expect(paragraph.defaultPrevented).toBe(true);
    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input).toHaveValue(""));

    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "Newline text task" }));
    fireEvent.change(input, { target: { value: "Newline text task" } });
    const bareNewline = new InputEvent("beforeinput", {
      inputType: "insertText",
      data: "\n",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(bareNewline);
    expect(bareNewline.defaultPrevented).toBe(true);
    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(2));
  });

  it("submits only once when both Enter keydown and beforeinput insertLineBreak fire", async () => {
    const onCreated = vi.fn();
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "Both events" }));
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: "Both events" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const ev = new InputEvent("beforeinput", {
      inputType: "insertLineBreak",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    fireEvent.keyUp(input, { key: "Enter" });

    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input).toHaveValue(""));
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("submits on iOS auto-caps Enter (shiftKey=true without hardware Shift keydown)", async () => {
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "fix this." }));
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: "fix this. " } });
    const enterEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      keyCode: 13,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(enterEvent);
    expect(enterEvent.defaultPrevented).toBe(true);
    const followUp = new InputEvent("beforeinput", {
      inputType: "insertLineBreak",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(followUp);
    expect(followUp.defaultPrevented).toBe(true);

    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(1));
    expect(rpcCallMock).toHaveBeenCalledWith("task_create", { prefix: "DEMO", title: "fix this." });
    await waitFor(() => expect(input).toHaveValue(""));

    // Also handles keyCode 229 with shiftKey=true followed by insertLineBreak.
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "Next sentence." }));
    fireEvent.change(input, { target: { value: "Next sentence. " } });
    fireEvent.keyDown(input, { key: "Unidentified", keyCode: 229, shiftKey: true });
    const androidBreak = new InputEvent("beforeinput", {
      inputType: "insertLineBreak",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(androidBreak);
    expect(androidBreak.defaultPrevented).toBe(true);
    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(2));
  });

  it("does not submit on real hardware Shift+Enter beforeinput or multi-line paste beforeinput", async () => {
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: "Line 1" } });

    // Hardware Shift key held down -> Shift+Enter inserts a newline.
    fireEvent.keyDown(input, { key: "Shift", shiftKey: true });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    const shiftBreak = new InputEvent("beforeinput", {
      inputType: "insertLineBreak",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(shiftBreak);
    expect(shiftBreak.defaultPrevented).toBe(false);
    expect(rpcCallMock).not.toHaveBeenCalled();
    fireEvent.keyUp(input, { key: "Shift", shiftKey: false });

    const paste = new InputEvent("beforeinput", {
      inputType: "insertFromPaste",
      data: "Line 1\nLine 2\nLine 3",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(false);
    expect(rpcCallMock).not.toHaveBeenCalled();

    // Blur clears a stuck Shift state so the next Enter with shiftKey=true submits.
    fireEvent.keyDown(input, { key: "Shift", shiftKey: true });
    fireEvent.blur(input);
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "Line 1" }));
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(1));
  });

  it("allows Option+Return on Mac to insert a newline without beforeinput submitting", () => {
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: "Line 1" } });

    fireEvent.keyDown(input, { key: "Enter", altKey: true });
    const altBreak = new InputEvent("beforeinput", {
      inputType: "insertLineBreak",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(altBreak);
    expect(altBreak.defaultPrevented).toBe(false);
    expect(rpcCallMock).not.toHaveBeenCalled();
  });

  it("ignores whitespace-only submissions", () => {
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "New task title" });
    const form = input.closest("form")!;
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.submit(form);
    expect(rpcCallMock).not.toHaveBeenCalled();
  });

  it("shows an error and keeps the text when task_create fails", async () => {
    const onCreated = vi.fn();
    rpcCallMock.mockRejectedValueOnce(new Error("rpc input validation failed"));
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    await userEvent.type(input, "Fails to save");
    await userEvent.keyboard("{Enter}");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Could not create the task/i);
    // Error renders above the field so it stays visible above mobile keyboard bars.
    expect(alert.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(input).toHaveValue("Fails to save");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveFocus();
    expect(onCreated).not.toHaveBeenCalled();

    await userEvent.type(input, "!");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("splits text over 500 characters into a short title (<=200) and full description with a notice", async () => {
    const onCreated = vi.fn();
    const longText = `${"word ".repeat(35)}End of first sentence. ${"more words ".repeat(40)}tail`;
    expect(longText.length).toBeGreaterThan(TASK_TITLE_MAX);
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "short" }));
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: longText } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(1));
    const [, sent] = rpcCallMock.mock.calls[0] as [string, { prefix: string; title: string; description: string }];
    expect(sent.prefix).toBe("DEMO");
    expect(sent.title.length).toBeLessThanOrEqual(TASK_SHORT_TITLE_MAX);
    expect(sent.title.endsWith("End of first sentence.")).toBe(true);
    expect(sent.description).toBe(longText);
    await waitFor(() => expect(input).toHaveValue(""));
    expect(await screen.findByRole("status")).toHaveTextContent(QUICK_ADD_SPLIT_NOTICE);
    expect(onCreated).toHaveBeenCalledTimes(1);

    // Editing clears the notice.
    fireEvent.change(input, { target: { value: "Next" } });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("splits multi-line text into first line title and full unchanged description", async () => {
    const multiLine = "First line summary\nSecond line details\nThird line";
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "First line summary" }));
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: multiLine } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(1));
    expect(rpcCallMock).toHaveBeenCalledWith("task_create", {
      prefix: "DEMO",
      title: "First line summary",
      description: multiLine,
    });
    expect(await screen.findByRole("status")).toHaveTextContent(QUICK_ADD_SPLIT_NOTICE);
  });

  it("shows an error and keeps the text when QuickAdd exceeds the description limit", async () => {
    const huge = "x".repeat(TASK_DESCRIPTION_MAX + 1);
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: huge } });
    fireEvent.keyDown(input, { key: "Enter" });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(`${TASK_DESCRIPTION_MAX.toLocaleString()} characters or fewer`);
    expect(input).toHaveValue(huge);
    expect(rpcCallMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});

describe("NewTaskDialog", () => {
  it("labels all fields, names the target project, and focuses the title input", async () => {
    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const dialog = await screen.findByRole("dialog", { name: "New task" });
    expect(dialog).toHaveTextContent("Demo Project");
    expect(dialog).toHaveTextContent("DEMO");

    const titleInput = screen.getByLabelText(/Title/i);
    const prioritySelect = screen.getByLabelText("Priority");
    const descriptionInput = screen.getByLabelText("Description");
    expect(titleInput).toHaveAttribute("required");
    expect(prioritySelect).toHaveValue("none");
    expect(descriptionInput).toBeInTheDocument();
    // Priority appears right below Title, before Description, so it stays visible above mobile keyboards.
    expect(prioritySelect.compareDocumentPosition(descriptionInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(titleInput).toHaveFocus());
  });

  it("validates required title and keeps dialog open", async () => {
    const onClose = vi.fn();
    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={vi.fn()}
        onClose={onClose}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Create task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Title is required.");
    expect(rpcCallMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("creates a task with title, description, and priority and closes on success", async () => {
    const task = createdTask({ title: "Add dialog", priority: "high" });
    rpcCallMock.mockResolvedValueOnce(task);
    const onCreated = vi.fn();
    const onClose = vi.fn();

    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={onCreated}
        onClose={onClose}
      />,
    );

    await userEvent.type(screen.getByLabelText(/Title/i), "  Add dialog  ");
    await userEvent.type(screen.getByLabelText("Description"), "Detailed acceptance criteria");
    await userEvent.selectOptions(screen.getByLabelText("Priority"), "high");
    await userEvent.click(screen.getByRole("button", { name: "Create task" }));

    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledTimes(1);
    });
    expect(rpcCallMock).toHaveBeenCalledWith("task_create", {
      prefix: "DEMO",
      title: "Add dialog",
      description: "Detailed acceptance criteria",
      priority: "high",
    });
    expect(onCreated).toHaveBeenCalledWith(task);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("submits from the Title field on auto-caps Enter (shiftKey=true)", async () => {
    const task = createdTask({ title: "Fix this." });
    rpcCallMock.mockResolvedValueOnce(task);
    const onCreated = vi.fn();
    const onClose = vi.fn();

    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={onCreated}
        onClose={onClose}
      />,
    );

    const title = await screen.findByLabelText(/Title/i);
    fireEvent.change(title, { target: { value: "Fix this. " } });
    fireEvent.keyDown(title, { key: "Enter", shiftKey: true });
    fireEvent.submit(title.closest("form")!);

    await waitFor(() => expect(rpcCallMock).toHaveBeenCalledTimes(1));
    expect(rpcCallMock).toHaveBeenCalledWith("task_create", {
      prefix: "DEMO",
      title: "Fix this.",
      description: "",
      priority: "none",
    });
    expect(onCreated).toHaveBeenCalledWith(task);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the dialog open and preserves all fields when save fails", async () => {
    rpcCallMock.mockRejectedValueOnce(new Error("Tracker unavailable"));
    const onClose = vi.fn();

    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={vi.fn()}
        onClose={onClose}
      />,
    );

    await userEvent.type(screen.getByLabelText(/Title/i), "Keep my work");
    await userEvent.type(screen.getByLabelText("Description"), "Important notes");
    await userEvent.selectOptions(screen.getByLabelText("Priority"), "urgent");
    await userEvent.click(screen.getByRole("button", { name: "Create task" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Tracker unavailable");
    expect(screen.getByLabelText(/Title/i)).toHaveValue("Keep my work");
    expect(screen.getByLabelText("Description")).toHaveValue("Important notes");
    expect(screen.getByLabelText("Priority")).toHaveValue("urgent");
    await waitFor(() => expect(screen.getByLabelText(/Title/i)).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("prevents duplicate task creates while a request is in flight", async () => {
    const pending = deferred<ReturnType<typeof createdTask>>();
    rpcCallMock.mockReturnValueOnce(pending.promise);
    const onClose = vi.fn();

    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={vi.fn()}
        onClose={onClose}
      />,
    );

    const title = screen.getByLabelText(/Title/i);
    const form = title.closest("form")!;
    fireEvent.change(title, { target: { value: "Once only" } });
    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(rpcCallMock).toHaveBeenCalledTimes(1);
    pending.resolve(createdTask({ title: "Once only" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("creates only one task on double click of Create task when save finishes at once, slows down, or fails", async () => {
    const onClose = vi.fn();
    const onCreated = vi.fn();
    rpcCallMock.mockResolvedValue(createdTask({ title: "Instant dialog task" }));

    const { rerender } = render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={onCreated}
        onClose={onClose}
      />,
    );

    const title = screen.getByLabelText(/Title/i);
    const createBtn = screen.getByRole("button", { name: "Create task" });
    fireEvent.change(title, { target: { value: "Instant dialog task" } });
    fireEvent.click(createBtn);
    await Promise.resolve();
    await Promise.resolve();
    fireEvent.click(createBtn);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(rpcCallMock).toHaveBeenCalledTimes(1);

    // Reopen with the exact same text: must save a second task.
    rerender(
      <NewTaskDialog open={false} prefix="DEMO" projectName="Demo Project" onCreated={onCreated} onClose={onClose} />,
    );
    rerender(
      <NewTaskDialog open prefix="DEMO" projectName="Demo Project" onCreated={onCreated} onClose={onClose} />,
    );
    const slow = deferred<ReturnType<typeof createdTask>>();
    rpcCallMock.mockReturnValueOnce(slow.promise);
    const slowTitle = screen.getByLabelText(/Title/i);
    const slowBtn = screen.getByRole("button", { name: "Create task" });
    fireEvent.change(slowTitle, { target: { value: "Instant dialog task" } });
    fireEvent.click(slowBtn);
    fireEvent.click(slowBtn);
    expect(rpcCallMock).toHaveBeenCalledTimes(2);
    slow.resolve(createdTask({ title: "Instant dialog task" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));

    // Reopen and double click on a failing save: one call, keeps draft for retry.
    rerender(
      <NewTaskDialog open={false} prefix="DEMO" projectName="Demo Project" onCreated={onCreated} onClose={onClose} />,
    );
    rerender(
      <NewTaskDialog open prefix="DEMO" projectName="Demo Project" onCreated={onCreated} onClose={onClose} />,
    );
    rpcCallMock.mockRejectedValueOnce(new Error("Save boom"));
    const failTitle = screen.getByLabelText(/Title/i);
    const failBtn = screen.getByRole("button", { name: "Create task" });
    fireEvent.change(failTitle, { target: { value: "Fail twice tap" } });
    fireEvent.click(failBtn);
    fireEvent.click(failBtn);
    expect(rpcCallMock).toHaveBeenCalledTimes(3);
    expect(await screen.findByRole("alert")).toHaveTextContent("Save boom");
    expect(screen.getByLabelText(/Title/i)).toHaveValue("Fail twice tap");
  });

  it("rejects titles over 500 characters with a Move to description button that preserves all text", async () => {
    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const existingDescription = "Existing context";
    const tooLongTitle = `${"Fix the login flow ".repeat(30)}extra details`;
    expect(tooLongTitle.length).toBeGreaterThan(TASK_TITLE_MAX);
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: existingDescription } });
    fireEvent.change(screen.getByLabelText(/Title/i), { target: { value: tooLongTitle } });
    await userEvent.click(screen.getByRole("button", { name: "Create task" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(`${TASK_TITLE_MAX} characters or fewer`);
    // Error and Move to description render directly below Title, before Priority/Description.
    expect(screen.getByLabelText(/Title/i).compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(alert.compareDocumentPosition(screen.getByLabelText("Priority")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByLabelText(/Title/i)).toHaveValue(tooLongTitle);
    expect(rpcCallMock).not.toHaveBeenCalled();

    const moveButton = screen.getByRole("button", { name: "Move to description" });
    const moveDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    moveButton.dispatchEvent(moveDown);
    expect(moveDown.defaultPrevented).toBe(true);
    await userEvent.click(moveButton);

    const shortened = (screen.getByLabelText(/Title/i) as HTMLInputElement).value;
    expect(shortened.length).toBeLessThanOrEqual(TASK_SHORT_TITLE_MAX);
    expect(shortened.length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Description")).toHaveValue(`${tooLongTitle}\n\n${existingDescription}`);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Title/i), { target: { value: "Valid title" } });
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "d".repeat(TASK_DESCRIPTION_MAX + 1) } });
    await userEvent.click(screen.getByRole("button", { name: "Create task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(`${TASK_DESCRIPTION_MAX.toLocaleString()} characters or fewer`);
    expect(rpcCallMock).not.toHaveBeenCalled();
  });

  it("closes immediately when clean", async () => {
    const onClose = vi.fn();
    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={vi.fn()}
        onClose={onClose}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("asks before discarding dirty changes on Cancel and Escape", async () => {
    const onClose = vi.fn();
    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={vi.fn()}
        onClose={onClose}
      />,
    );

    await userEvent.type(screen.getByLabelText(/Title/i), "Draft title");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert", { name: "Discard draft?" })).toBeInTheDocument();

    // Pressing Escape while confirming cancels the confirmation and keeps editing.
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert", { name: "Discard draft?" })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Title/i)).toHaveValue("Draft title");

    // Pressing Escape again while dirty asks before discarding.
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert", { name: "Discard draft?" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("alert", { name: "Discard draft?" })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Title/i)).toHaveValue("Draft title");

    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(await screen.findByRole("alert", { name: "Discard draft?" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("treats changed description or priority as dirty", async () => {
    const onClose = vi.fn();
    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={vi.fn()}
        onClose={onClose}
      />,
    );

    await userEvent.selectOptions(screen.getByLabelText("Priority"), "medium");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert", { name: "Discard draft?" })).toBeInTheDocument();
  });
});

describe("shortenTitle and planQuickAdd", () => {
  it("keeps 500 characters intact and splits 501 and 1,000 characters with a 200-char title cap", () => {
    const exact500 = "a".repeat(500);
    const plan500 = planQuickAdd(exact500);
    expect(plan500).toEqual({ ok: true, title: exact500, split: false });

    const exact501 = "a".repeat(501);
    const plan501 = planQuickAdd(exact501);
    expect(plan501.ok).toBe(true);
    if (plan501.ok) {
      expect(plan501.split).toBe(true);
      expect(plan501.title.length).toBe(TASK_SHORT_TITLE_MAX);
      expect(plan501.description).toBe(exact501);
    }

    const thousand = `${"alpha beta gamma delta epsilon ".repeat(35)}end`.slice(0, 1000);
    expect(thousand.length).toBe(1000);
    const plan1000 = planQuickAdd(thousand);
    expect(plan1000.ok).toBe(true);
    if (plan1000.ok) {
      expect(plan1000.split).toBe(true);
      expect(plan1000.title.length).toBeLessThanOrEqual(TASK_SHORT_TITLE_MAX);
      expect(thousand.startsWith(plan1000.title)).toBe(true);
      expect(plan1000.description).toBe(thousand);
    }
  });

  it("cuts at a sentence boundary when one exists and at a word boundary otherwise", () => {
    const sentence = `When adding a task on mobile it drops long text. ${"Additional context ".repeat(30)}`;
    expect(shortenTitle(sentence, TASK_SHORT_TITLE_MAX)).toBe("When adding a task on mobile it drops long text.");

    const wordsOnly = "alpha ".repeat(100).trim();
    const cut = shortenTitle(wordsOnly, TASK_SHORT_TITLE_MAX);
    expect(cut.length).toBeLessThanOrEqual(TASK_SHORT_TITLE_MAX);
    expect(cut.endsWith("alpha")).toBe(true);
  });

  it("splits multi-line input and preserves the exact raw text", () => {
    const raw = "  Line one title\nLine two details\nLine three  ";
    const plan = planQuickAdd(raw);
    expect(plan).toEqual({
      ok: true,
      title: "Line one title",
      description: raw,
      split: true,
    });
  });

  it("cuts a single long word without spaces cleanly within 200 characters", () => {
    const oneWord = "z".repeat(650);
    const plan = planQuickAdd(oneWord);
    expect(plan).toEqual({
      ok: true,
      title: "z".repeat(TASK_SHORT_TITLE_MAX),
      description: oneWord,
      split: true,
    });
  });

  it("does not split emoji surrogate pairs or ZWJ emoji sequences at the 200-code-unit cut", () => {
    // 😀 is 2 UTF-16 code units; at index 199..201 cutting at 200 would split it.
    const withBoundaryEmoji = `${"a".repeat(199)}😀${"b".repeat(320)}`;
    expect(withBoundaryEmoji.length).toBeGreaterThan(TASK_TITLE_MAX);
    const plan = planQuickAdd(withBoundaryEmoji);
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.title).toBe("a".repeat(199));
      expect(plan.title.length).toBe(199);
      expect(plan.description).toBe(withBoundaryEmoji);
    }

    // Whole emoji ending exactly at code unit 200 is kept intact.
    const fittingEmoji = `${"a".repeat(198)}😀${"b".repeat(320)}`;
    expect(fittingEmoji.length).toBeGreaterThan(TASK_TITLE_MAX);
    const fitPlan = planQuickAdd(fittingEmoji);
    expect(fitPlan.ok).toBe(true);
    if (fitPlan.ok) {
      expect(fitPlan.title).toBe(`${"a".repeat(198)}😀`);
      expect(fitPlan.title.length).toBe(200);
      expect(fitPlan.description).toBe(fittingEmoji);
    }

    // ZWJ family emoji straddling the boundary is kept whole or excluded cleanly.
    const family = "👨‍👩‍👧‍👦";
    const withZwj = `${"x".repeat(196)}${family}${"t".repeat(320)}`;
    expect(withZwj.length).toBeGreaterThan(TASK_TITLE_MAX);
    const zwjPlan = planQuickAdd(withZwj);
    expect(zwjPlan.ok).toBe(true);
    if (zwjPlan.ok) {
      expect(zwjPlan.title.length).toBeLessThanOrEqual(TASK_SHORT_TITLE_MAX);
      expect(zwjPlan.title).toBe("x".repeat(196));
      expect(zwjPlan.description).toBe(withZwj);
    }
  });

  it("rejects text exceeding the description limit without truncating", () => {
    const over = "q".repeat(TASK_DESCRIPTION_MAX + 1);
    const plan = planQuickAdd(over);
    expect(plan.ok).toBe(false);
    if (!plan.ok) {
      expect(plan.error).toMatch(/30,000 characters or fewer/);
    }
  });
});

describe("Phone layout (compact viewport)", () => {
  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("max-width"),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    if (typeof PointerEvent === "undefined") {
      Object.defineProperty(globalThis, "PointerEvent", {
        writable: true,
        value: class FakePointerEvent extends MouseEvent {
          pointerId: number;
          constructor(type: string, init: PointerEventInit = {}) {
            super(type, init);
            this.pointerId = init.pointerId ?? 1;
          }
        },
      });
    }
  });

  function swipeHandleDown() {
    const handle = document.querySelector("[data-persistent-drawer-handle]") as HTMLElement;
    expect(handle).not.toBeNull();
    const panel = document.querySelector("[data-persistent-drawer-content]") as HTMLElement;
    Object.defineProperty(panel, "clientHeight", { value: 500, configurable: true });
    handle.setPointerCapture = vi.fn();
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientY: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, button: 0, clientY: 400 });
    fireEvent.pointerUp(handle, { pointerId: 1, button: 0, clientY: 400 });
    return {
      panel,
      backdrop: document.querySelector("[data-persistent-drawer-backdrop]") as HTMLElement,
    };
  }

  it("focuses the Title input on first open in the phone drawer", async () => {
    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const titleInput = await screen.findByLabelText(/Title/i);
    await waitFor(() => expect(titleInput).toHaveFocus());
  });

  it("restores the drawer and backdrop when swiped down with an unsaved draft", async () => {
    const onClose = vi.fn();
    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={vi.fn()}
        onClose={onClose}
      />,
    );

    const titleInput = await screen.findByLabelText(/Title/i);
    await waitFor(() => expect(titleInput).toHaveFocus());

    // Action buttons must prevent mousedown blur so the drawer doesn't shift mid-tap under an open keyboard.
    for (const name of ["Cancel", "Create task"]) {
      const btn = screen.getByRole("button", { name });
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      btn.dispatchEvent(down);
      expect(down.defaultPrevented, `${name} must preventDefault on mousedown`).toBe(true);
    }

    fireEvent.change(titleInput, { target: { value: "Unsaved mobile draft" } });

    const { panel, backdrop } = swipeHandleDown();

    expect(onClose).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert", { name: "Discard draft?" })).toBeInTheDocument();
    for (const name of ["Keep editing", "Discard"]) {
      const btn = screen.getByRole("button", { name });
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      btn.dispatchEvent(down);
      expect(down.defaultPrevented, `${name} must preventDefault on mousedown`).toBe(true);
    }
    expect(panel.style.transform).toBe("translate3d(0px, 0px, 0px)");
    expect(backdrop.style.opacity).toBe("1");
  });

  it("restores the drawer and backdrop when swiped down while a save is pending", async () => {
    const pending = deferred<ReturnType<typeof createdTask>>();
    rpcCallMock.mockReturnValueOnce(pending.promise);
    const onClose = vi.fn();
    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={vi.fn()}
        onClose={onClose}
      />,
    );

    const titleInput = await screen.findByLabelText(/Title/i);
    fireEvent.change(titleInput, { target: { value: "Saving draft" } });
    fireEvent.submit(titleInput.closest("form")!);

    const { panel, backdrop } = swipeHandleDown();

    expect(onClose).not.toHaveBeenCalled();
    expect(panel.style.transform).toBe("translate3d(0px, 0px, 0px)");
    expect(backdrop.style.opacity).toBe("1");

    pending.reject(new Error("Network dropped"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Network dropped");
    expect(titleInput).toHaveValue("Saving draft");
    await waitFor(() => expect(titleInput).toHaveFocus());
  });

  it("closes immediately when swiped down on a clean phone drawer", async () => {
    const onClose = vi.fn();
    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={vi.fn()}
        onClose={onClose}
      />,
    );

    await screen.findByLabelText(/Title/i);
    swipeHandleDown();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("formatTaskCreateError", () => {
  it("explains generic rpc input validation failures clearly", () => {
    expect(formatTaskCreateError(new Error("rpc input validation failed"))).toMatch(/1–500 characters/);
    expect(formatTaskCreateError(new Error("boom"))).toBe("boom");
    expect(formatTaskCreateError(new Error(""))).toMatch(/Could not create the task/);
  });
});
