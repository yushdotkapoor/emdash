/**
 * event-card-layout — the single geometry model for the event card row.
 *
 * `layoutEventCard` is called by both `measure` (logical state) and `Render`
 * (display state), so the reserved row height and the painted card are always
 * the same arithmetic over the same laid-out text.
 */

import type { StackLayout } from '@core/compose';
import type { Measured, MeasureCtx } from '@core/define';
import { layoutBlockStack } from '@core/layout/block-stack';
import type { InlineRun, ProseBlock } from '@core/markdown/document';
import type { ChatEventCard } from '@/model';

export type EventCardVars = {
  /** Card border (px) on the top, right and bottom edges. */
  border: number;
  /** Tone accent (px): the left border. */
  accent: number;
  /** Horizontal padding (px) inside the card, each side. */
  padX: number;
  /** Vertical padding (px) of the header, and below the action row. */
  padY: number;
  /** Height (px) of the one-line subtitle. */
  subtitleH: number;
  /** Height (px) of a detail section's one-line label. */
  labelH: number;
  /** Space (px) below the body and below each detail section. */
  gap: number;
  /** Body lines shown while collapsed. */
  clampLines: number;
  /** Height (px) of an action button. */
  actionH: number;
};

export const EVENT_CARD_VARS: EventCardVars = {
  border: 1,
  accent: 3,
  padX: 10,
  padY: 8,
  subtitleH: 18,
  labelH: 18,
  gap: 8,
  clampLines: 3,
  actionH: 24,
};

export type EventCardDetailLayout = {
  label: string;
  text: string;
  /** Laid-out detail text; zero height when the text is empty. */
  stack: Measured<StackLayout>;
};

export type EventCardLayout = {
  /** Full card height (px), borders included. */
  height: number;
  /** Height (px) of the title line. */
  titleH: number;
  headerH: number;
  /** Laid-out body text, or null when the card has no body. */
  body: Measured<StackLayout> | null;
  /** Visible height (px) of the body: clamped while collapsed. */
  bodyH: number;
  /** True when the body is cut short in the current state. */
  bodyClamped: boolean;
  /** Detail sections painted in the current state (empty while collapsed). */
  details: EventCardDetailLayout[];
  /** Height (px) of the action row; 0 without actions. */
  footerH: number;
  /** True when the card has something to disclose, so the header is a button. */
  toggleable: boolean;
  /** Resolved disclosure state; always false when not toggleable. */
  expanded: boolean;
};

// ── Literal prose ─────────────────────────────────────────────────────────────

/**
 * Build a prose block straight from text, one plain run per line. The text
 * never goes through the Markdown parser, so it cannot produce links, mentions,
 * inline code, HTML elements or any other markup: it paints as typed.
 */
function literalBlock(id: string, text: string): ProseBlock {
  const runs: InlineRun[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) runs.push({ kind: 'break' });
    if (lines[i].length > 0) runs.push({ kind: 'text', text: lines[i] });
  }
  return { kind: 'prose', id, variant: 'body', runs };
}

type CardBlocks = {
  bodyText: string | undefined;
  body: ProseBlock | null;
  details: { label: string; text: string; block: ProseBlock }[];
};

// Block identity is what the per-block measure memo keys on, so keep the blocks
// of an unchanged card stable across measure and render passes. Keyed by the
// item object; an in-place update of a live item is caught by comparing text.
const blockCache = new WeakMap<ChatEventCard, CardBlocks>();

function sameDetails(blocks: CardBlocks, item: ChatEventCard): boolean {
  const details = item.details ?? [];
  if (details.length !== blocks.details.length) return false;
  return details.every(
    (detail, i) =>
      detail.label === blocks.details[i].label && detail.text === blocks.details[i].text
  );
}

function cardBlocks(item: ChatEventCard): CardBlocks {
  const cached = blockCache.get(item);
  if (cached && cached.bodyText === item.body && sameDetails(cached, item)) return cached;
  const blocks: CardBlocks = {
    bodyText: item.body,
    body: item.body?.trim() ? literalBlock(`${item.id}#body`, item.body) : null,
    details: (item.details ?? []).map((detail, i) => ({
      label: detail.label,
      text: detail.text,
      block: literalBlock(`${item.id}#detail-${i}`, detail.text),
    })),
  };
  blockCache.set(item, blocks);
  return blocks;
}

// ── Geometry ──────────────────────────────────────────────────────────────────

/** Width (px) available to body and detail text inside the card. */
function textWidth(ctx: MeasureCtx, vars: EventCardVars): number {
  return Math.max(1, ctx.width - vars.accent - vars.border - 2 * vars.padX);
}

function headerHeight(item: ChatEventCard, titleH: number, vars: EventCardVars): number {
  return 2 * vars.padY + titleH + (item.subtitle ? vars.subtitleH : 0);
}

function footerHeight(item: ChatEventCard, vars: EventCardVars): number {
  return item.actions?.length ? vars.actionH + vars.padY : 0;
}

export function layoutEventCard(
  item: ChatEventCard,
  ctx: MeasureCtx,
  vars: EventCardVars
): EventCardLayout {
  const titleH = ctx.theme.fonts.body.lineHeight;
  const textCtx: MeasureCtx = { ...ctx, width: textWidth(ctx, vars) };
  const blocks = cardBlocks(item);

  const body = blocks.body ? layoutBlockStack([blocks.body], textCtx) : null;
  const bodyFullH = body?.height ?? 0;
  const clampH = vars.clampLines * titleH;

  const toggleable = blocks.details.length > 0 || bodyFullH > clampH;
  const expanded = toggleable && ctx.expanded(item.id);

  const bodyH = expanded ? bodyFullH : Math.min(bodyFullH, clampH);
  const details: EventCardDetailLayout[] = expanded
    ? blocks.details.map((detail) => ({
        label: detail.label,
        text: detail.text,
        stack: layoutBlockStack([detail.block], textCtx),
      }))
    : [];

  const headerH = headerHeight(item, titleH, vars);
  const footerH = footerHeight(item, vars);
  const bodySectionH = body ? bodyH + vars.gap : 0;
  const detailsH = details.reduce(
    (sum, detail) => sum + vars.labelH + detail.stack.height + vars.gap,
    0
  );

  return {
    height: 2 * vars.border + headerH + bodySectionH + detailsH + footerH,
    titleH,
    headerH,
    body,
    bodyH,
    bodyClamped: bodyH < bodyFullH,
    details,
    footerH,
    toggleable,
    expanded,
  };
}

/** O(1)-ish height guess for off-screen cards: no text layout. */
export function estimateEventCard(
  item: ChatEventCard,
  ctx: MeasureCtx,
  vars: EventCardVars
): number {
  const lineH = ctx.theme.fonts.body.lineHeight;
  const charsPerLine = Math.max(20, Math.floor(textWidth(ctx, vars) / 7));
  const linesOf = (text: string) =>
    text
      .split('\n')
      .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);

  const hasDetails = (item.details?.length ?? 0) > 0;
  const bodyLines = item.body?.trim() ? linesOf(item.body) : 0;
  const expanded = (hasDetails || bodyLines > vars.clampLines) && ctx.expanded(item.id);

  let height = 2 * vars.border + headerHeight(item, lineH, vars) + footerHeight(item, vars);
  if (bodyLines > 0) {
    height += (expanded ? bodyLines : Math.min(bodyLines, vars.clampLines)) * lineH + vars.gap;
  }
  if (expanded) {
    for (const detail of item.details ?? []) {
      height += vars.labelH + (detail.text ? linesOf(detail.text) * lineH : 0) + vars.gap;
    }
  }
  return height;
}
