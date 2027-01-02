// Pure platform targeting and Xcode-detection rules for Software Factory.

export const PLATFORMS = ["any", "mac", "linux"] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PLATFORM_BY = ["person", "lead", "page", "factory"] as const;
export type PlatformBy = (typeof PLATFORM_BY)[number];

export type StoredTaskPlatform = {
  platform: Platform;
  by: PlatformBy;
  at: string;
};

export type ResolvedPlatform =
  | { platform: Platform; source: PlatformBy | "project" | "repo" }
  | { platform: "undecided"; xcodeDirs: string[] };

const SWIFTPM_PATH = /(^|\/)\.swiftpm(\/|$)/;
const XCODE_BUNDLE_PATH = /(^|\/)[^/]+\.(xcodeproj|xcworkspace)(\/|$)/;
const XCODE_ASSET_PATH = /(^|\/)[^/]*\.xcassets(\/|$)/;
const XCODE_SOURCE_EXT = /\.(swift|xib|storyboard|entitlements|xcconfig)$/i;

function normalizeRepoPath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function cleanXcodeDirs(xcodeDirs: readonly string[]): string[] {
  return [...new Set(
    xcodeDirs
      .map((dir) => {
        const norm = normalizeRepoPath(dir).replace(/\/+$/, "");
        return norm === "" ? "." : norm;
      })
      .filter((dir) => !SWIFTPM_PATH.test(dir)),
  )];
}

/**
 * Resolves the effective platform for a task.
 * Order: task setting, then project setting, then repository inspection.
 */
export function resolvePlatform(
  task: Pick<StoredTaskPlatform, "platform" | "by"> | null | undefined,
  project: Platform | null | undefined,
  xcodeDirs: readonly string[],
): ResolvedPlatform {
  if (task != null) return { platform: task.platform, source: task.by };
  if (project != null) return { platform: project, source: "project" };
  const cleaned = cleanXcodeDirs(xcodeDirs);
  if (cleaned.length > 0) return { platform: "undecided", xcodeDirs: cleaned };
  return { platform: "any", source: "repo" };
}

/**
 * Returns true when changed PR files indicate Xcode/Apple build changes.
 * - Any repository: a file inside `*.xcodeproj/` or `*.xcworkspace/` (ignoring `.swiftpm/`).
 * - Only when `xcodeDirs` is non-empty: a file under any non-root Xcode folder,
 *   a `.swift`, `.xib`, `.storyboard`, `.entitlements`, or `.xcconfig` file,
 *   or a file inside a `.xcassets/` directory.
 */
export function touchesXcode(files: readonly string[], xcodeDirs: readonly string[]): boolean {
  const cleanedDirs = cleanXcodeDirs(xcodeDirs);
  const hasXcodeProject = cleanedDirs.length > 0;
  const nonRootDirs = cleanedDirs.filter((dir) => dir !== ".");
  for (const raw of files) {
    const file = normalizeRepoPath(raw);
    if (file === "" || SWIFTPM_PATH.test(file)) continue;
    if (XCODE_BUNDLE_PATH.test(file)) return true;
    if (!hasXcodeProject) continue;
    if (nonRootDirs.some((dir) => file === dir || file.startsWith(`${dir}/`))) return true;
    if (XCODE_SOURCE_EXT.test(file) || XCODE_ASSET_PATH.test(file)) return true;
  }
  return false;
}

/**
 * Permission rule for changing a task's platform (PR 1 criterion 7):
 * - The person (terminal outside an agent thread) can make any change.
 * - The Lead and the Factory page may change a task's platform unless:
 *   the person set that task, the project is set to `mac` or `linux`,
 *   or the task is already `mac`.
 */
export function mayChangePlatform(args: {
  who: "person" | "lead" | "page";
  task: Pick<StoredTaskPlatform, "platform" | "by"> | null | undefined;
  project: Platform | null | undefined;
  to: Platform | null;
}): boolean {
  if (args.who === "person") return true;
  if (args.task?.by === "person") return false;
  if (args.project === "mac" || args.project === "linux") return false;
  if (args.task?.platform === "mac") return false;
  return true;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const APPLE_KEYWORDS = /\b(?:ios|ipados|macos|xcode|swiftui|simulator)\b/i;

/**
 * Suggests a platform for the `platform_required` error message only.
 * Returns `mac` when the text names a non-root Xcode folder or an Apple keyword; otherwise `any`.
 */
export function suggestPlatform(title: string, description: string, xcodeDirs: readonly string[]): "mac" | "any" {
  const text = `${title}\n${description}`;
  if (APPLE_KEYWORDS.test(text)) return "mac";
  for (const dir of cleanXcodeDirs(xcodeDirs)) {
    if (dir === ".") continue;
    const pattern = new RegExp(`(?:^|[\\s/\`"'(\\[])` + escapeRegExp(dir) + `(?:$|[\\s/\`"'),.:;!?\\]])`, "i");
    if (pattern.test(text)) return "mac";
  }
  return "any";
}
