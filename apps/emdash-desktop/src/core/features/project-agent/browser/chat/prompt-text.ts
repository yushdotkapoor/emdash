/**
 * Reads the prompts emdash writes (`primitives/project-agent/api/prompts.ts`) for display.
 * A prompt is what the agent reads; a card shows it without the markers that fence
 * agent-written text and without the lines addressed to the agent only. Nothing here grants
 * anything: the result is shown as plain text.
 */

const FENCES = {
  'Message from': 'End of message',
  'Worker report from': 'End of worker report',
  'Assignment from': 'End of assignment',
} as const;

type FenceKind = keyof typeof FENCES;

const OPEN_LINE = /^\[(Message from|Worker report from|Assignment from) (.*) #([0-9a-f]{8})\]$/;

export type FencedText = {
  kind: FenceKind;
  /** Who the header names, for example `Fix login (implementer)`. */
  from: string;
  /** The fenced text, exactly as written. */
  inner: string;
  before: string;
  after: string;
};

type FenceLines = { kind: FenceKind; from: string; open: number; close: number };

function findFenceLines(lines: readonly string[], start: number): FenceLines | null {
  for (let open = start; open < lines.length; open++) {
    const match = OPEN_LINE.exec(lines[open] ?? '');
    if (!match) continue;
    const kind = match[1] as FenceKind;
    const close = lines.indexOf(`[${FENCES[kind]} #${match[3]}]`, open + 1);
    if (close !== -1) return { kind, from: match[2] ?? '', open, close };
  }
  return null;
}

/** The first fenced section of a prompt: a header and the end line carrying the same id. */
export function findFence(text: string): FencedText | null {
  const lines = text.split('\n');
  const fence = findFenceLines(lines, 0);
  if (!fence) return null;
  return {
    kind: fence.kind,
    from: fence.from,
    inner: lines.slice(fence.open + 1, fence.close).join('\n'),
    before: lines.slice(0, fence.open).join('\n'),
    after: lines.slice(fence.close + 1).join('\n'),
  };
}

/** The text without the header and end lines of its fences; what they fence is kept. */
export function stripFenceLines(text: string): string {
  const lines = text.split('\n');
  const kept: string[] = [];
  let at = 0;
  for (;;) {
    const fence = findFenceLines(lines, at);
    if (!fence) break;
    kept.push(...lines.slice(at, fence.open), ...lines.slice(fence.open + 1, fence.close));
    at = fence.close + 1;
  }
  kept.push(...lines.slice(at));
  return kept.join('\n');
}

const NOTICE_PREFIX = 'emdash notice: ';

/** A notice as shown on a card: no "emdash notice:" lead-in, no fence lines. */
export function noticeText(body: string): string {
  const text = body.startsWith(NOTICE_PREFIX) ? body.slice(NOTICE_PREFIX.length) : body;
  return stripFenceLines(text).trim();
}

const FAILED_MARK = ') failed: ';
const FAILED_TAIL =
  ' Its transcript and worktree are kept. Decide whether to replace it or tell the user.';

/**
 * The reason in a "worker failed" notice as emdash writes it (`failWorker` in the
 * orchestrator's session observer), or undefined when the notice has another shape or
 * names none.
 */
export function failureReason(body: string): string | undefined {
  const text = noticeText(body);
  const at = text.indexOf(FAILED_MARK);
  if (at === -1) return undefined;
  let reason = text.slice(at + FAILED_MARK.length);
  if (reason.endsWith(FAILED_TAIL.trim())) {
    reason = reason.slice(0, reason.length - FAILED_TAIL.trim().length);
  }
  reason = reason.trim();
  return reason === '' ? undefined : reason;
}

const OUTCOMES = ['done', 'blocked', 'failed', 'needs-decision'] as const;
export type NoticeOutcome = (typeof OUTCOMES)[number];

export type FindingNoticeText = {
  /** True when emdash captured the worker's last message instead of a report. */
  captured: boolean;
  outcome?: NoticeOutcome;
  summary: string;
  evidence?: string;
  openQuestions?: string;
  artifacts?: string;
};

const CAPTURED_LEAD = 'The worker ended its turn without calling report_findings.';
const SECTION_HEADERS = ['Evidence:', 'Open questions:', 'Artifacts:'] as const;

/**
 * Splits the fenced text of a worker report notice (`composeFindingNotice`) into its parts.
 * Best effort: the summary is model-written and may itself contain a header line, so this is
 * only the fallback for a report whose stored finding cannot be read.
 */
export function parseFindingNotice(inner: string): FindingNoticeText {
  let lines = inner.split('\n');
  const captured = (lines[0] ?? '').startsWith(CAPTURED_LEAD);
  if (captured) lines = lines.slice(1);
  let outcome: NoticeOutcome | undefined;
  const outcomeMatch = /^Outcome: (.+)$/.exec(lines[0] ?? '');
  const named = OUTCOMES.find((candidate) => candidate === outcomeMatch?.[1]);
  if (named) {
    outcome = named;
    lines = lines.slice(1);
  }
  const summaryAt = lines.indexOf('Summary:');
  if (summaryAt === -1) {
    return { captured, ...(outcome ? { outcome } : {}), summary: lines.join('\n').trim() };
  }
  const sections: Array<{ header: string; at: number }> = [];
  let from = summaryAt + 1;
  for (const header of SECTION_HEADERS) {
    const at = lines.findIndex(
      (line, index) => index >= from && line === header && lines[index - 1] === ''
    );
    if (at === -1) continue;
    sections.push({ header, at });
    from = at + 1;
  }
  const end = (index: number) => sections[index + 1]?.at ?? lines.length;
  const text = (start: number, stop: number) => lines.slice(start, stop).join('\n').trim();
  const section = (header: string) => {
    const index = sections.findIndex((candidate) => candidate.header === header);
    const found = sections[index];
    return found ? text(found.at + 1, end(index)) : undefined;
  };
  const evidence = section('Evidence:');
  const openQuestions = section('Open questions:');
  const artifacts = section('Artifacts:');
  return {
    captured,
    ...(outcome ? { outcome } : {}),
    summary: text(summaryAt + 1, sections[0]?.at ?? lines.length),
    ...(evidence ? { evidence } : {}),
    ...(openQuestions ? { openQuestions } : {}),
    ...(artifacts ? { artifacts } : {}),
  };
}
