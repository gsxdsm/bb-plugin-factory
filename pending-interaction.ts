// Plain-text, shortened summary of a thread's pending bb interaction for the "Need you" dialog only.
// Commands and questions can contain private text or secrets: never log, comment, or forward this text.

const PROMPT_LIMIT = 140;
const MAX_MASK_INPUT = 2_000;
const REDACTED = "[redacted]";

const AUTH_HEADER_RE =
  /((?:--header|-H)\s+)(["']?)((?:proxy-)?authorization|private-token|x-api-key|x-auth-token|cookie)(\s*:\s*)((?:(?!\2).)*)\2/gi;
const BARE_AUTH_HEADER_RE =
  /\b((?:proxy-)?authorization|private-token|x-api-key|x-auth-token)(\s*:\s*)((?:Bearer|Basic|Token|Digest)\s+[^\s"']+|[^\s"']+)/gi;
const CURL_USER_RE =
  /(\b(?:curl)\b[^\n]*?(?:--user|-u)(?:=|\s+))(["']?)([^:\s"']+):([^\s"']+)\2/gi;
const CLI_FLAG_SECRET_RE =
  /(--(?:[\w-]*?(?:token|password|passwd|pass|secret|api[-_]?key|apikey|private[-_]?key|auth|cookie|bearer)))(?:(=|\s+))(?:"[^"]*"|'[^']*'|[^\s]+)/gi;
const KV_SECRET_RE =
  /\b([A-Za-z_][A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|AUTH_?KEY|CREDENTIAL|COOKIE|SESSION_?ID|CLIENT_?SECRET|BEARER)[A-Za-z0-9_]*|(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|AUTH_?KEY|CREDENTIAL|COOKIE|SESSION_?ID|CLIENT_?SECRET|BEARER)[A-Za-z0-9_]*)(=)(?:"[^"]*"|'[^']*'|[^\s&]+)/gi;
const URL_PASSWORD_RE = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^:\s/@]+:)[^\s/@]+(@)/g;
const URL_QUERY_SECRET_RE =
  /([?&](?:access_?token|auth_?token|token|api_?key|apikey|password|passwd|secret|client_?secret|sig|signature|key)=)[^&\s"']+/gi;
const KNOWN_TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.slice(0, MAX_MASK_INPUT).replace(/\s+/g, " ").trim();
  return trimmed === "" ? null : trimmed;
}

function shorten(value: string, max = PROMPT_LIMIT): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** Mask common credential forms in a command before it is shortened or shown. */
export function maskCommandSecrets(command: string): string {
  return command
    .slice(0, MAX_MASK_INPUT)
    .replace(AUTH_HEADER_RE, (_, flag: string, quote: string, name: string, sep: string) => `${flag}${quote}${name}${sep}${REDACTED}${quote}`)
    .replace(BARE_AUTH_HEADER_RE, (_, name: string, sep: string) => `${name}${sep}${REDACTED}`)
    .replace(CURL_USER_RE, (_, prefix: string, quote: string, user: string) => `${prefix}${quote}${user}:${REDACTED}${quote}`)
    .replace(URL_PASSWORD_RE, `$1${REDACTED}$2`)
    .replace(URL_QUERY_SECRET_RE, `$1${REDACTED}`)
    .replace(CLI_FLAG_SECRET_RE, (_, flag: string, sep: string) => `${flag}${sep}${REDACTED}`)
    .replace(KV_SECRET_RE, (_, key: string, eq: string) => `${key}${eq}${REDACTED}`)
    .replace(KNOWN_TOKEN_RE, REDACTED);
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
        return `Needs your approval to run a command: ${shorten(maskCommandSecrets(command), 100)}`;
      }
      return reason !== null
        ? `Needs your approval to run a command (${shorten(maskCommandSecrets(reason), 80)})`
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
