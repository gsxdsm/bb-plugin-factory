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
  QuickAdd,
  TASK_DESCRIPTION_MAX,
  TASK_TITLE_MAX,
  formatTaskCreateError,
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
    expect(button).toBeDisabled();
  });

  it("submits once on Enter and clears the input", async () => {
    const onCreated = vi.fn();
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "Fix mobile add" }));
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
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("submits once when tapping the visible Add button", async () => {
    const onCreated = vi.fn();
    rpcCallMock.mockResolvedValueOnce(createdTask({ title: "Button add" }));
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    const button = screen.getByRole("button", { name: "Add task" });
    await userEvent.type(input, "Button add");
    expect(button).toBeEnabled();
    await userEvent.click(button);

    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledTimes(1);
    });
    expect(rpcCallMock).toHaveBeenCalledWith("task_create", { prefix: "DEMO", title: "Button add" });
    await waitFor(() => expect(input).toHaveValue(""));
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("prevents duplicate creates on rapid double tap or double Enter", async () => {
    const pending = deferred<ReturnType<typeof createdTask>>();
    rpcCallMock.mockReturnValueOnce(pending.promise);
    const onCreated = vi.fn();
    render(<QuickAdd prefix="DEMO" onCreated={onCreated} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    const form = input.closest("form")!;
    fireEvent.change(input, { target: { value: "Single task" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.submit(form);
    fireEvent.keyDown(input, { key: "Enter" });

    expect(rpcCallMock).toHaveBeenCalledTimes(1);
    pending.resolve(createdTask({ title: "Single task" }));
    await waitFor(() => expect(input).toHaveValue(""));
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("ignores Enter while IME composition is active", () => {
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: "Composing" } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(rpcCallMock).not.toHaveBeenCalled();

    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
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
    expect(input).toHaveValue("Fails to save");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(onCreated).not.toHaveBeenCalled();

    await userEvent.type(input, "!");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a clear message and keeps the text when title exceeds 200 characters", async () => {
    const longTitle = "a".repeat(TASK_TITLE_MAX + 12);
    render(<QuickAdd prefix="DEMO" onCreated={vi.fn()} />);

    const input = screen.getByRole("textbox", { name: "New task title" });
    fireEvent.change(input, { target: { value: longTitle } });
    fireEvent.keyDown(input, { key: "Enter" });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(`${TASK_TITLE_MAX} characters or fewer`);
    expect(input).toHaveValue(longTitle);
    expect(rpcCallMock).not.toHaveBeenCalled();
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
    expect(titleInput).toHaveAttribute("required");
    expect(screen.getByLabelText("Description")).toBeInTheDocument();
    expect(screen.getByLabelText("Priority")).toHaveValue("none");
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

  it("rejects titles over 200 characters and descriptions over the max without discarding text", async () => {
    render(
      <NewTaskDialog
        open
        prefix="DEMO"
        projectName="Demo Project"
        onCreated={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const tooLongTitle = "x".repeat(TASK_TITLE_MAX + 5);
    fireEvent.change(screen.getByLabelText(/Title/i), { target: { value: tooLongTitle } });
    await userEvent.click(screen.getByRole("button", { name: "Create task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(`${TASK_TITLE_MAX} characters or fewer`);
    expect(screen.getByLabelText(/Title/i)).toHaveValue(tooLongTitle);
    expect(rpcCallMock).not.toHaveBeenCalled();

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

describe("formatTaskCreateError", () => {
  it("explains generic rpc input validation failures clearly", () => {
    expect(formatTaskCreateError(new Error("rpc input validation failed"))).toMatch(/1–200 characters/);
    expect(formatTaskCreateError(new Error("boom"))).toBe("boom");
    expect(formatTaskCreateError(new Error(""))).toMatch(/Could not create the task/);
  });
});
