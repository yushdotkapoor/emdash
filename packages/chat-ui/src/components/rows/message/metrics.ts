export type MessageVars = {
  cardBorder: number;
  collapsedMaxH: number;
  expandedMaxH: number;
  userCardPadX: number;
  userCardPadY: number;
  attachThumb: number;
  attachGap: number;
  footerH: number;
};

/** Subset of MessageVars projected into CSS via the VE contract. */
export type MessageStyleVars = {
  userCardPadX: number;
  userCardPadY: number;
  cardBorder: number;
  attachThumb: number;
  attachGap: number;
};

/** The share of the row a user message may take; it sits against the right edge. */
const USER_CARD_MAX_RATIO = 0.8;
/** Below this row width the card takes the whole row, so text is not squeezed. */
const USER_CARD_FULL_ROW_BELOW = 360;

/** The widest the user card gets in a row of `ctxWidth`. Shorter text makes it narrower. */
export function userCardMaxWidth(ctxWidth: number): number {
  if (ctxWidth < USER_CARD_FULL_ROW_BELOW) return Math.max(1, ctxWidth);
  return Math.round(ctxWidth * USER_CARD_MAX_RATIO);
}

/** Available width for block layout inside the user card. */
export function userInnerWidth(ctxWidth: number, vars: MessageVars): number {
  return Math.max(1, userCardMaxWidth(ctxWidth) - 2 * vars.userCardPadX - 2 * vars.cardBorder);
}

/**
 * Total height consumed by the attachment strip (including the bottom gap that
 * separates it from the text block). Returns 0 when there are no attachments.
 */
export function attachStripHeight(count: number, innerW: number, vars: MessageVars): number {
  if (count <= 0) return 0;
  const { attachThumb: thumb, attachGap: gap } = vars;
  const perRow = Math.max(1, Math.floor((innerW + gap) / (thumb + gap)));
  const rows = Math.ceil(count / perRow);
  return rows * thumb + (rows - 1) * gap + gap;
}
