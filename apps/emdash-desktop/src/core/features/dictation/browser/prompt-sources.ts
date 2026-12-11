import type { PromptSources } from '../api/prompt';

const OPEN_PLAN_STATUSES = new Set(['planned', 'in-progress', 'in-review', 'blocked']);
const RECENT_ITEMS = 50;

type TeamLike = {
  agents: ReadonlyArray<{
    conversationId: string;
    plan: ReadonlyArray<{ title: string; status: string }>;
    workers: ReadonlyArray<{ title: string; conversationId: string }>;
  }>;
};

type TurnLike = { items: readonly unknown[] };

function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Paths a transcript item names: a file tool call's `path` and any `locations`. */
function itemPaths(item: unknown): string[] {
  if (typeof item !== 'object' || item === null) return [];
  const { path, locations } = item as { path?: unknown; locations?: unknown };
  const paths = typeof path === 'string' ? [path] : [];
  if (Array.isArray(locations)) {
    for (const location of locations as Array<{ path?: unknown }>) {
      if (typeof location?.path === 'string') paths.push(location.path);
    }
  }
  return paths;
}

/** The words to hint a recording in one chat with, from what that chat already shows. */
export function dictationPromptSources(input: {
  conversationId: string;
  userWords: string[];
  projectName?: string;
  taskName?: string;
  team: TeamLike | undefined;
  turns: readonly TurnLike[];
}): PromptSources {
  const agent = input.team?.agents.find(
    (candidate) =>
      candidate.conversationId === input.conversationId ||
      candidate.workers.some((worker) => worker.conversationId === input.conversationId)
  );
  const items = input.turns.flatMap((turn) => turn.items).slice(-RECENT_ITEMS);
  const files = items
    .reverse()
    .flatMap((item) => itemPaths(item).reverse())
    .map(basename);
  return {
    userWords: input.userWords,
    ...(input.projectName ? { projectName: input.projectName } : {}),
    ...(input.taskName ? { taskName: input.taskName } : {}),
    planItems: agent
      ? agent.plan.filter((item) => OPEN_PLAN_STATUSES.has(item.status)).map((i) => i.title)
      : [],
    workers: agent ? agent.workers.map((worker) => worker.title) : [],
    files,
  };
}
