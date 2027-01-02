import { useCallback, useEffect, useId, useRef, useState } from "react";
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

import {
  TASK_DESCRIPTION_MAX,
  TASK_PRIORITIES,
  TASK_SHORT_TITLE_MAX,
  TASK_TITLE_MAX,
  type TaskPriority,
} from "./task-limits";

export {
  TASK_DESCRIPTION_MAX,
  TASK_PRIORITIES,
  TASK_SHORT_TITLE_MAX,
  TASK_TITLE_MAX,
  type TaskPriority,
};

export const PRIORITY_OPTIONS: { value: TaskPriority; label: string }[] = [
  { value: "none", label: "None" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "urgent", label: "Urgent" },
];

export const QUICK_ADD_SPLIT_NOTICE = "Added. The full text is in the description.";

function safeSliceCodeUnits(text: string, max: number): string {
  if (text.length <= max) return text;
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    let end = 0;
    for (const part of segmenter.segment(text)) {
      const nextEnd = part.index + part.segment.length;
      if (nextEnd > max) break;
      end = nextEnd;
    }
    if (end > 0) return text.slice(0, end);
  }
  let end = max;
  if (end > 0) {
    const prev = text.charCodeAt(end - 1);
    const curr = text.charCodeAt(end);
    if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
      end -= 1;
    }
  }
  return text.slice(0, end);
}

/**
 * Shorten text to at most `max` UTF-16 code units, preferring the first line
 * and cutting at a sentence or word boundary without splitting grapheme clusters
 * or UTF-16 surrogate pairs.
 */
export function shortenTitle(raw: string, max: number = TASK_SHORT_TITLE_MAX): string {
  const firstLine =
    raw
      .trim()
      .split(/\r?\n/)
      .find((line) => line.trim() !== "")
      ?.trim() ?? "";
  if (firstLine.length <= max) return firstLine;

  const slice = safeSliceCodeUnits(firstLine, max);

  // Prefer the last complete sentence ending within the slice (avoiding tiny prefixes like "1." or "Dr.").
  const sentenceEnds = Array.from(slice.matchAll(/[.!?](?=\s|$)/g));
  const lastSentence = sentenceEnds.at(-1);
  if (lastSentence !== undefined && lastSentence.index !== undefined) {
    const end = lastSentence.index + 1;
    if (end >= Math.min(15, max)) {
      return slice.slice(0, end).trimEnd();
    }
  }

  // If the cut lands directly on whitespace, the slice already ends on a word boundary.
  const nextChar = firstLine[slice.length];
  if (nextChar === undefined || /\s/.test(nextChar)) {
    const trimmedSlice = slice.trimEnd();
    if (trimmedSlice.length > 0) return trimmedSlice;
  }

  // Otherwise back up to the last whitespace inside the slice.
  const lastSpace = slice.search(/\s\S*$/);
  if (lastSpace > 0) {
    return slice.slice(0, lastSpace).trimEnd();
  }

  // Single long word with no spaces: keep the safe code-unit slice.
  return slice.trimEnd();
}

export type QuickAddPlan =
  | { ok: true; title: string; description?: string; split: boolean }
  | { ok: false; error: string };

export function planQuickAdd(raw: string): QuickAddPlan {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: false, error: "Title is required." };
  const hasMultipleLines = /[\r\n]/.test(trimmed);
  if (!hasMultipleLines && trimmed.length <= TASK_TITLE_MAX) {
    return { ok: true, title: trimmed, split: false };
  }
  if (raw.length > TASK_DESCRIPTION_MAX) {
    return {
      ok: false,
      error: `Text must be ${TASK_DESCRIPTION_MAX.toLocaleString()} characters or fewer (${raw.length.toLocaleString()} entered).`,
    };
  }
  return {
    ok: true,
    title: shortenTitle(raw, TASK_SHORT_TITLE_MAX),
    description: raw,
    split: true,
  };
}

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
  const [notice, setNotice] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const titleRef = useRef(title);
  titleRef.current = title;
  const inFlightRef = useRef(false);
  // Set synchronously on a successful save and cleared only on the next edit,
  // so a second tap arriving after a fast RPC resolves (before React commits
  // title="") can never submit the same text twice.
  const clearedUntilEditRef = useRef(false);
  const composingRef = useRef(false);
  const submittedWhileComposingRef = useRef<string | null>(null);
  const pendingPrefixStripRef = useRef<string | null>(null);
  const pendingSelectionRef = useRef<{ start: number; end: number } | null>(null);
  // Track real hardware Shift presses: iOS Safari reports shiftKey=true on Enter
  // whenever auto-capitalization lights the on-screen Shift key (e.g. after ". ").
  const shiftKeyDownRef = useRef(false);
  const allowLineBreakRef = useRef(false);
  const suppressBreakRef = useRef(false);
  const submitRef = useRef<() => Promise<void>>(async () => {});
  const errorId = useId();
  const noticeId = useId();
  const feedbackRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (error !== null || notice !== null) {
      feedbackRef.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [error, notice]);

  useEffect(() => {
    if (!pending) inFlightRef.current = false;
  }, [pending]);

  useEffect(() => {
    const sel = pendingSelectionRef.current;
    const el = textareaRef.current;
    if (sel === null || el === null) return;
    pendingSelectionRef.current = null;
    if (document.activeElement === el) {
      el.setSelectionRange(sel.start, sel.end);
    }
  }, [title]);

  const stripPrefixKeepCursor = (submittedText: string, el: HTMLTextAreaElement | null) => {
    const liveText = el?.value ?? titleRef.current;
    if (!liveText.startsWith(submittedText)) return;
    const remainder = liveText.slice(submittedText.length);
    const start = el?.selectionStart ?? liveText.length;
    const end = el?.selectionEnd ?? liveText.length;
    pendingSelectionRef.current = {
      start: Math.max(0, start - submittedText.length),
      end: Math.max(0, end - submittedText.length),
    };
    if (el !== null) el.value = remainder;
    titleRef.current = remainder;
    setTitle(remainder);
  };

  const submit = async () => {
    if (clearedUntilEditRef.current || inFlightRef.current) return;
    const currentText = textareaRef.current?.value ?? titleRef.current;
    const deferredPrefix = pendingPrefixStripRef.current;
    const textToSend =
      deferredPrefix !== null && currentText.startsWith(deferredPrefix)
        ? currentText.slice(deferredPrefix.length)
        : currentText;
    if (textToSend.trim() === "") return;
    const plan = planQuickAdd(textToSend);
    if (!plan.ok) {
      setNotice(null);
      setError(plan.error);
      return;
    }
    inFlightRef.current = true;
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const payload =
        plan.description === undefined
          ? { prefix, title: plan.title }
          : { prefix, title: plan.title, description: plan.description };
      const created = await rpc.call("task_create", payload);
      const el = textareaRef.current;
      const liveText = el?.value ?? titleRef.current;
      if (liveText === currentText) {
        // Tapping Add keeps focus (mousedown prevented), so Chrome may drop an open
        // composition without firing compositionend. Reset composingRef here and
        // remember the submitted text so a late compositionend cannot restore it.
        if (composingRef.current) {
          submittedWhileComposingRef.current = currentText;
        }
        composingRef.current = false;
        pendingPrefixStripRef.current = null;
        clearedUntilEditRef.current = true;
        if (el !== null) el.value = "";
        titleRef.current = "";
        setTitle("");
      } else if (liveText.startsWith(currentText)) {
        if (composingRef.current) {
          // Defer stripping until composition ends so IME state is not corrupted.
          pendingPrefixStripRef.current = currentText;
        } else {
          stripPrefixKeepCursor(currentText, el);
        }
      }
      if (plan.split) setNotice(QUICK_ADD_SPLIT_NOTICE);
      onCreated(created);
    } catch (cause) {
      setError(formatTaskCreateError(cause));
    } finally {
      setPending(false);
    }
  };
  submitRef.current = submit;

  useEffect(() => {
    const el = textareaRef.current;
    if (el === null) return;
    const handleBeforeInput = (event: InputEvent) => {
      const isLineBreak =
        event.inputType === "insertLineBreak" ||
        event.inputType === "insertParagraph" ||
        (event.inputType === "insertText" && event.data === "\n");
      if (!isLineBreak) return;
      if (allowLineBreakRef.current) {
        allowLineBreakRef.current = false;
        return;
      }
      if (suppressBreakRef.current) {
        suppressBreakRef.current = false;
        event.preventDefault();
        return;
      }
      if (composingRef.current || event.isComposing) return;
      event.preventDefault();
      void submitRef.current();
    };
    el.addEventListener("beforeinput", handleBeforeInput);
    return () => el.removeEventListener("beforeinput", handleBeforeInput);
  }, []);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Shift") {
      shiftKeyDownRef.current = true;
      return;
    }
    if (event.key !== "Enter") {
      allowLineBreakRef.current = false;
      suppressBreakRef.current = false;
      return;
    }
    // Real hardware Shift+Enter and Mac Option+Return insert a newline.
    if ((event.shiftKey && shiftKeyDownRef.current) || event.altKey) {
      allowLineBreakRef.current = true;
      suppressBreakRef.current = false;
      return;
    }
    if (event.ctrlKey || event.metaKey) return;
    if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    allowLineBreakRef.current = false;
    suppressBreakRef.current = true;
    event.preventDefault();
    void submit();
  };

  const handleKeyUp = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Shift") {
      shiftKeyDownRef.current = false;
      allowLineBreakRef.current = false;
      return;
    }
    if (event.key === "Enter") {
      suppressBreakRef.current = false;
      allowLineBreakRef.current = false;
    }
  };

  const handleBlur = () => {
    composingRef.current = false;
    submittedWhileComposingRef.current = null;
    const deferredPrefix = pendingPrefixStripRef.current;
    if (deferredPrefix !== null) {
      pendingPrefixStripRef.current = null;
      stripPrefixKeepCursor(deferredPrefix, textareaRef.current);
    }
    shiftKeyDownRef.current = false;
    allowLineBreakRef.current = false;
    suppressBreakRef.current = false;
  };

  const handleCompositionStart = (_event: CompositionEvent<HTMLTextAreaElement>) => {
    submittedWhileComposingRef.current = null;
    composingRef.current = true;
  };
  const handleCompositionEnd = (event: CompositionEvent<HTMLTextAreaElement>) => {
    composingRef.current = false;
    const stale = submittedWhileComposingRef.current;
    if (stale !== null) {
      submittedWhileComposingRef.current = null;
      if (event.data === stale || event.currentTarget.value === stale) {
        setTitle("");
      }
      return;
    }
    const deferredPrefix = pendingPrefixStripRef.current;
    if (deferredPrefix !== null) {
      pendingPrefixStripRef.current = null;
      stripPrefixKeepCursor(deferredPrefix, event.currentTarget);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-1.5" noValidate>
      {error === null ? null : (
        <p ref={feedbackRef} id={errorId} role="alert" className="break-words text-[11px] leading-snug text-destructive">
          {error}
        </p>
      )}
      {notice === null ? null : (
        <p ref={feedbackRef} id={noticeId} role="status" aria-live="polite" className="break-words text-[11px] leading-snug text-muted-foreground">
          {notice}
        </p>
      )}
      <div className="flex items-start gap-1 sm:gap-1.5">
        <textarea
          ref={textareaRef}
          rows={1}
          value={title}
          onChange={(event) => {
            if (submittedWhileComposingRef.current !== null) {
              if (event.target.value === submittedWhileComposingRef.current) return;
              submittedWhileComposingRef.current = null;
            }
            clearedUntilEditRef.current = false;
            titleRef.current = event.target.value;
            setTitle(event.target.value);
            if (error !== null) setError(null);
            if (notice !== null) setNotice(null);
          }}
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
          onBlur={handleBlur}
          onCompositionStart={handleCompositionStart}
          onCompositionEnd={handleCompositionEnd}
          placeholder="Add a task"
          aria-label="New task title"
          aria-invalid={error !== null || undefined}
          aria-describedby={error !== null ? errorId : notice !== null ? noticeId : undefined}
          aria-busy={pending || undefined}
          enterKeyHint="done"
          autoComplete="off"
          className={cn(
            "h-8 min-h-8 w-full min-w-0 flex-1 resize-none rounded-md border border-input bg-transparent px-2 py-1.5 text-xs leading-[18px] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 max-md:pointer-coarse:h-10 max-md:pointer-coarse:min-h-10 max-md:pointer-coarse:px-2 max-md:pointer-coarse:py-2 max-md:pointer-coarse:text-base max-md:pointer-coarse:leading-[22px]",
            /[\r\n]/.test(title)
              ? "overflow-y-auto whitespace-pre"
              : title === ""
                ? "overflow-hidden whitespace-nowrap"
                : "overflow-x-auto overflow-y-hidden whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          )}
        />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          // Use aria-disabled instead of HTML disabled: disabled buttons do not
          // dispatch mousedown in iOS Safari, so a tap on an empty field or the
          // second tap of a double tap blurs the textarea and closes the keyboard.
          aria-disabled={pending || title.trim() === "" || undefined}
          aria-label="Add task"
          // Prevent mousedown from blurring the textarea before click fires:
          // on iOS Safari with a short board, closing the keyboard shifts the
          // button away mid-tap so click misses it.
          onMouseDown={(event) => event.preventDefault()}
          className="h-8 shrink-0 px-2.5 text-xs aria-disabled:cursor-not-allowed aria-disabled:opacity-50 max-md:pointer-coarse:h-10 max-md:pointer-coarse:px-2"
        >
          {pending ? "Adding…" : "Add"}
        </Button>
      </div>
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
  const submittedDialogRef = useRef(false);
  const shouldFocusTitleRef = useRef(false);
  const focusAfterErrorRef = useRef(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const errorRef = useRef<HTMLDivElement | null>(null);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const titleErrorId = useId();
  const descriptionId = useId();
  const priorityId = useId();

  const focusTitleIfReady = useCallback((el: HTMLInputElement | null) => {
    if (el === null || !shouldFocusTitleRef.current) return;
    if (!el.isConnected || el.closest('[aria-hidden="true"], [inert]') !== null) return;
    shouldFocusTitleRef.current = false;
    el.focus();
  }, []);

  const setTitleInputEl = useCallback(
    (el: HTMLInputElement | null) => {
      titleInputRef.current = el;
      if (el !== null && shouldFocusTitleRef.current) {
        // Run after PersistentResponsiveDrawerShell's useLayoutEffect focuses the drawer panel.
        queueMicrotask(() => focusTitleIfReady(el));
      }
    },
    [focusTitleIfReady],
  );

  const isDirty = title.trim() !== "" || description.trim() !== "" || priority !== "none";
  const trimmedTitleLength = title.trim().length;
  const titleTooLong = trimmedTitleLength > TASK_TITLE_MAX;

  const reset = () => {
    setTitle("");
    setDescription("");
    setPriority("none");
    setError(null);
    setConfirmDiscard(false);
    focusAfterErrorRef.current = false;
  };

  useEffect(() => {
    if (!open) {
      shouldFocusTitleRef.current = false;
      reset();
      return;
    }
    submittedDialogRef.current = false;
    shouldFocusTitleRef.current = true;
    const frame = requestAnimationFrame(() => focusTitleIfReady(titleInputRef.current));
    focusTitleIfReady(titleInputRef.current);
    return () => cancelAnimationFrame(frame);
  }, [open, focusTitleIfReady]);

  useEffect(() => {
    if (!pending) inFlightRef.current = false;
  }, [pending]);

  useEffect(() => {
    if (!pending && error !== null && focusAfterErrorRef.current) {
      focusAfterErrorRef.current = false;
      titleInputRef.current?.focus();
    }
  }, [pending, error]);

  useEffect(() => {
    if (error !== null) {
      errorRef.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [error]);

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

  const moveTitleToDescription = () => {
    const nextDescription = description.trim() === "" ? title : `${title}\n\n${description}`;
    if (nextDescription.length > TASK_DESCRIPTION_MAX) {
      setError(`Description must be ${TASK_DESCRIPTION_MAX.toLocaleString()} characters or fewer.`);
      return;
    }
    setTitle(shortenTitle(title, TASK_SHORT_TITLE_MAX));
    setDescription(nextDescription);
    setError(null);
    titleInputRef.current?.focus();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlightRef.current || submittedDialogRef.current) return;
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
      submittedDialogRef.current = true;
      reset();
      onCreated(created);
      onClose();
    } catch (cause) {
      focusAfterErrorRef.current = true;
      setError(formatTaskCreateError(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : requestClose())}>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-lg max-md:max-h-full max-md:gap-2 max-md:pt-1.5 max-md:pb-0"
        onEscapeKeyDown={handleEscape}
        onPointerDownOutside={handleOutsideInteract}
        onInteractOutside={handleOutsideInteract}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          titleInputRef.current?.focus();
        }}
      >
        <DialogHeader className="max-md:space-y-0.5">
          <DialogTitle>New task</DialogTitle>
          <DialogDescription>
            Adds a task to <span className="font-medium text-foreground">{projectName}</span>{" "}
            (<span className="font-mono">{prefix}</span>) Backlog.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="min-w-0 space-y-2.5 sm:space-y-3" noValidate>
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={titleId} className="text-sm font-medium">
                Title <span className="text-destructive" aria-hidden="true">*</span>
              </label>
              {trimmedTitleLength >= TASK_TITLE_MAX - 40 ? (
                <span
                  className={cn(
                    "text-[11px] tabular-nums",
                    titleTooLong ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {trimmedTitleLength}/{TASK_TITLE_MAX}
                </span>
              ) : null}
            </div>
            <Input
              ref={setTitleInputEl}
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

          {error === null ? null : (
            <div
              ref={errorRef}
              id={titleErrorId}
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 break-words rounded-md border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
            >
              <p className="min-w-0 flex-1">{error}</p>
              {titleTooLong && !pending ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={moveTitleToDescription}
                  className="h-7 shrink-0 bg-background px-2.5 text-xs text-foreground"
                >
                  Move to description
                </Button>
              ) : null}
            </div>
          )}

          <div className="flex min-w-0 items-center gap-3">
            <label htmlFor={priorityId} className="shrink-0 text-sm font-medium">
              Priority
            </label>
            <select
              id={priorityId}
              value={priority}
              onChange={(event) => setPriority(event.target.value as TaskPriority)}
              disabled={pending}
              className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 max-md:pointer-coarse:h-10 max-md:pointer-coarse:text-base"
            >
              {PRIORITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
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
              rows={2}
              className="min-h-[3.5rem] w-full min-w-0 resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm sm:min-h-[4.5rem] max-md:pointer-coarse:text-base placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            />
          </div>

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
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setConfirmDiscard(false);
                    titleInputRef.current?.focus();
                  }}
                >
                  Keep editing
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={forceClose}
                >
                  Discard
                </Button>
              </div>
            </div>
          )}

          <DialogFooter className="sticky bottom-0 flex-row justify-end gap-2 border-t border-border/60 bg-background pt-2 pb-3 sm:static sm:border-0 sm:pt-1 sm:pb-0">
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onMouseDown={(event) => event.preventDefault()}
              onClick={requestClose}
              className="flex-1 sm:flex-none"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={pending}
              onMouseDown={(event) => event.preventDefault()}
              className="flex-1 sm:flex-none"
            >
              {pending ? "Creating…" : "Create task"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
