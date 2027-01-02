// Plain-text, shortened summary of a thread's pending bb interaction for the "Need you" dialog only.
// Commands and questions can contain private text or secrets: never log, comment, or forward this text.

const PROMPT_LIMIT = 140;

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed === "" ? null : trimmed;
}

function shorten(value: string, max = PROMPT_LIMIT): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function describePendingInteraction(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const data = payload as Record<string, unknown>;

  if (data.kind === "user_question") {
    const questions = Array.isArray(data.questions) ? data.questions : [];
    const prompts = questions
      .map((entry) =>
        typeof entry === "object" && entry !== null ? cleanText((entry as Record<string, unknown>).prompt) : null,
      )
      .filter((prompt): prompt is string => prompt !== null);
    if (prompts.length === 0) return "Open the thread to answer the agent's question";
    if (prompts.length === 1) return shorten(prompts[0]!);
    return `${shorten(prompts[0]!, 110)} (+${prompts.length - 1} more)`;
  }

  if (data.kind === "approval") {
    const subject =
      typeof data.subject === "object" && data.subject !== null
        ? (data.subject as Record<string, unknown>)
        : null;
    const reason = cleanText(data.reason);
    if (subject?.kind === "command") {
      const command = cleanText(subject.command);
      if (command !== null) {
        return `Needs your approval to run a command: ${shorten(command, 100)}`;
      }
      return reason !== null
        ? `Needs your approval to run a command (${shorten(reason, 80)})`
        : "Needs your approval to run a command";
    }
    if (subject?.kind === "file_change") return "Needs your approval to change files";
    if (subject?.kind === "permission_grant") {
      const toolName = cleanText(subject.toolName);
      return toolName !== null
        ? `Needs your approval for permissions (${shorten(toolName, 60)})`
        : "Needs your approval for permissions";
    }
    if (subject?.kind === "plan") return "Needs your approval for a plan";
    if (subject?.kind === "tool_use") {
      const presentation =
        typeof subject.presentation === "object" && subject.presentation !== null
          ? (subject.presentation as Record<string, unknown>)
          : null;
      const title = cleanText(presentation?.title) ?? cleanText(subject.tool);
      return title !== null
        ? `Needs your approval to use ${shorten(title, 80)}`
        : "Needs your approval to use a tool";
    }
    return "Needs your approval";
  }

  const title = cleanText(data.title);
  if (title !== null) return shorten(title);

  return null;
}
