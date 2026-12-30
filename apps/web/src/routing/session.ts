import { resetOrigin } from "./origin.ts";
import type { SectionId } from "./routes.ts";

/**
 * Navigation state for this session (UX-09@PoC items 6 and 10):
 * - the last L2 page opened in each section, kept in sessionStorage so it lasts for the tab;
 * - the page the import wizard was opened from, so «×» in focus mode leads there.
 */
const LAST_PAGE_KEY = "ws-nav-last-page";

function readLast(): Partial<Record<SectionId, string>> {
  try {
    const raw = window.sessionStorage.getItem(LAST_PAGE_KEY);
    return raw ? (JSON.parse(raw) as Partial<Record<SectionId, string>>) : {};
  } catch {
    return {};
  }
}

let memory: Partial<Record<SectionId, string>> | null = null;
let visited: string[] = [];

export function lastPageOf(section: SectionId): string | undefined {
  memory ??= readLast();
  return memory[section];
}

export function rememberPage(section: SectionId, path: string): void {
  memory = { ...(memory ?? readLast()), [section]: path };
  try {
    window.sessionStorage.setItem(LAST_PAGE_KEY, JSON.stringify(memory));
  } catch {
    // Without storage the memory lasts for this page view only.
  }
}

/** Records the shown path (after `/` and section paths are resolved). */
export function recordVisit(path: string): void {
  if (visited[visited.length - 1] !== path) visited = [...visited, path];
}

/**
 * The page the wizard was opened from (IMP-08@main-flows FR 2): the last visited path that is not a step of the
 * import wizard, so «×» on any step leads there and not to the previous step. `null` when the wizard was opened directly.
 */
export function pageBeforeWizard(): string | null {
  for (let i = visited.length - 1; i >= 0; i--) {
    const path = visited[i]!;
    if (path !== "/import" && !path.startsWith("/import/")) return path;
  }
  return null;
}

/** Tests only. */
export function resetNavigationSession(): void {
  memory = null;
  visited = [];
  resetOrigin();
}
