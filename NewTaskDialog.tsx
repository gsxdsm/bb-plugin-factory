import { useEffect, useId, useRef, useState } from "react";
import type { CompositionEvent, FormEvent, KeyboardEvent } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { BoardTask, rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export const TASK_TITLE_MAX = 200;
export const TASK_DESCRIPTION_MAX = 30_000;

export const TASK_PRIORITIES = ["none", "low", "medium", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const PRIORITY_OPTIONS: { value: TaskPriority; label: string }[] = [
  { value: "none", label: "None" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "urgent", label: "Urgent" },
];

export function formatTaskCreateError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const trimmed = raw.trim();
  if (trimmed === "") return "Could not create the task. Please try again.";
  if (trimmed === "rpc input validation failed") {
    return `Could not create the task. Check that the title is 1–${TASK_TITLE_MAX} characters and the description is at most ${TASK_DESCRIPTION_MAX.toLocaleString()} characters.`;
  }
  return trimmed;
}

export function validateTaskTitle(raw: string): string | null {
  const next = raw.trim();
  if (next === "") return "Title is required.";
  if (next.length > TASK_TITLE_MAX) {
    return `Title must be ${TASK_TITLE_MAX} characters or fewer (${next.length} entered).`;
  }
  return null;
}

export function QuickAdd({ prefix, onCreated }: { prefix: string; onCreated: (task: BoardTask) => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const [title, setTitle] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const composingRef = useRef(false);
  const errorId = useId();

  const submit = async () => {
    const next = title.trim();
    if (next === "" || inFlightRef.current) return;
    const titleError = validateTaskTitle(next);
    if (titleError !== null) {
      setError(titleError);
      return;
    }
    inFlightRef.current = true;
    setPending(true);
    setError(null);
    try {
      const created = await rpc.call("task_create", { prefix, title: next });
      setTitle("");
      onCreated(created);
    } catch (cause) {
      setError(formatTaskCreateError(cause));
    } finally {
      inFlightRef.current = false;
      setPending(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void submit();
  };

  const handleCompositionStart = (_event: CompositionEvent<HTMLInputElement>) => {
    composingRef.current = true;
  };
  const handleCompositionEnd = (_event: CompositionEvent<HTMLInputElement>) => {
    composingRef.current = false;
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-1.5" noValidate>
      <div className="flex items-center gap-1.5">
        <Input
          type="text"
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
            if (error !== null) setError(null);
          }}
          onKeyDown={handleKeyDown}
          onCompositionStart={handleCompositionStart}
          onCompositionEnd={handleCompositionEnd}
          placeholder="+ Add a task"
          aria-label="New task title"
          aria-invalid={error !== null || undefined}
          aria-describedby={error === null ? undefined : errorId}
          enterKeyHint="done"
          autoComplete="off"
          disabled={pending}
          className="h-8 min-w-0 flex-1 text-xs"
        />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          disabled={pending || title.trim() === ""}
          aria-label="Add task"
          className="h-8 shrink-0 px-2.5 text-xs max-md:pointer-coarse:h-10 max-md:pointer-coarse:px-3"
        >
          {pending ? "Adding…" : "Add"}
        </Button>
      </div>
      {error === null ? null : (
        <p id={errorId} role="alert" className="break-words text-[11px] leading-snug text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

export function NewTaskDialog({
  open,
  prefix,
  projectName,
  onCreated,
  onClose,
}: {
  open: boolean;
  prefix: string;
  projectName: string;
  onCreated: (task: BoardTask) => void;
  onClose: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("none");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const inFlightRef = useRef(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const titleErrorId = useId();
  const descriptionId = useId();
  const priorityId = useId();

  const isDirty = title.trim() !== "" || description.trim() !== "" || priority !== "none";
  const trimmedTitleLength = title.trim().length;

  const reset = () => {
    setTitle("");
    setDescription("");
    setPriority("none");
    setError(null);
    setConfirmDiscard(false);
  };

  useEffect(() => {
    if (!open) {
      reset();
      return;
    }
    const frame = requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (confirmDiscard) {
      keepEditingRef.current?.focus();
    }
  }, [confirmDiscard]);

  const forceClose = () => {
    reset();
    onClose();
  };

  const requestClose = () => {
    if (inFlightRef.current) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    forceClose();
  };

  const handleEscape = (event: KeyboardEvent | globalThis.KeyboardEvent) => {
    if (inFlightRef.current) {
      event.preventDefault();
      return;
    }
    if (confirmDiscard) {
      event.preventDefault();
      setConfirmDiscard(false);
      titleInputRef.current?.focus();
      return;
    }
    if (isDirty) {
      event.preventDefault();
      setConfirmDiscard(true);
    }
  };

  const handleOutsideInteract = (event: { preventDefault: () => void }) => {
    if (inFlightRef.current) {
      event.preventDefault();
      return;
    }
    if (isDirty) {
      event.preventDefault();
      setConfirmDiscard(true);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlightRef.current) return;
    const titleError = validateTaskTitle(title);
    if (titleError !== null) {
      setError(titleError);
      titleInputRef.current?.focus();
      return;
    }
    if (description.length > TASK_DESCRIPTION_MAX) {
      setError(`Description must be ${TASK_DESCRIPTION_MAX.toLocaleString()} characters or fewer.`);
      return;
    }
    inFlightRef.current = true;
    setPending(true);
    setError(null);
    setConfirmDiscard(false);
    try {
      const created = await rpc.call("task_create", {
        prefix,
        title: title.trim(),
        description,
        priority,
      });
      reset();
      onCreated(created);
      onClose();
    } catch (cause) {
      setError(formatTaskCreateError(cause));
    } finally {
      inFlightRef.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : requestClose())}>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-lg max-md:max-h-full max-md:gap-3"
        onEscapeKeyDown={handleEscape}
        onPointerDownOutside={handleOutsideInteract}
        onInteractOutside={handleOutsideInteract}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          titleInputRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>New task</DialogTitle>
          <DialogDescription>
            Adds a task to <span className="font-medium text-foreground">{projectName}</span>{" "}
            (<span className="font-mono">{prefix}</span>) Backlog.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="min-w-0 space-y-3" noValidate>
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={titleId} className="text-sm font-medium">
                Title <span className="text-destructive" aria-hidden="true">*</span>
              </label>
              {trimmedTitleLength >= TASK_TITLE_MAX - 40 ? (
                <span
                  className={cn(
                    "text-[11px] tabular-nums",
                    trimmedTitleLength > TASK_TITLE_MAX ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {trimmedTitleLength}/{TASK_TITLE_MAX}
                </span>
              ) : null}
            </div>
            <Input
              ref={titleInputRef}
              id={titleId}
              type="text"
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                if (error !== null) setError(null);
              }}
              placeholder="Short, clear title"
              required
              aria-required="true"
              aria-invalid={error !== null && validateTaskTitle(title) !== null ? true : undefined}
              aria-describedby={error === null ? undefined : titleErrorId}
              disabled={pending}
              enterKeyHint="done"
              autoComplete="off"
              className="min-w-0"
            />
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor={descriptionId} className="text-sm font-medium">
              Description
            </label>
            <textarea
              id={descriptionId}
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
                if (error !== null) setError(null);
              }}
              placeholder="What needs to happen, acceptance criteria, or context"
              disabled={pending}
              rows={4}
              className="min-h-24 w-full min-w-0 resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm max-md:pointer-coarse:text-base placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            />
          </div>

          <div className="min-w-0 space-y-1.5">
            <label htmlFor={priorityId} className="text-sm font-medium">
              Priority
            </label>
            <select
              id={priorityId}
              value={priority}
              onChange={(event) => setPriority(event.target.value as TaskPriority)}
              disabled={pending}
              className="h-9 max-md:pointer-coarse:h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm max-md:pointer-coarse:text-base focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              {PRIORITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          {error === null ? null : (
            <div
              id={titleErrorId}
              role="alert"
              className="break-words rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {error}
            </div>
          )}

          {!confirmDiscard ? null : (
            <div
              role="alert"
              aria-label="Discard draft?"
              className="space-y-2 rounded-md border border-border bg-muted/40 px-3 py-2.5 text-xs"
            >
              <p className="font-medium text-foreground">Discard this task?</p>
              <p className="text-muted-foreground">What you entered has not been saved.</p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  ref={keepEditingRef}
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setConfirmDiscard(false);
                    titleInputRef.current?.focus();
                  }}
                >
                  Keep editing
                </Button>
                <Button type="button" size="sm" variant="destructive" onClick={forceClose}>
                  Discard
                </Button>
              </div>
            </div>
          )}

          <DialogFooter className="sticky bottom-0 border-t border-border/60 bg-background pt-3 sm:static sm:border-0 sm:pt-1">
            <Button type="button" variant="outline" disabled={pending} onClick={requestClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Creating…" : "Create task"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
