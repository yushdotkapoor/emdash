import { createVar, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '@styles/theme.css';
import { createVariableThemeContract } from '@styles/variable-theme-contract.css';

// ── Runtime geometry contract ─────────────────────────────────────────────────
// Every height below is a number the unit def also adds up in `measure`, so the
// painted card and the reserved row cannot drift apart.

export type EventCardStyleVars = {
  /** Full card height, borders included. Tracks the tween while animating. */
  height: number;
  border: number;
  accent: number;
  padX: number;
  padY: number;
  headerH: number;
  titleH: number;
  subtitleH: number;
  labelH: number;
  gap: number;
  footerH: number;
  actionH: number;
};

export const eventCardVars = createVariableThemeContract<EventCardStyleVars>({
  height: null,
  border: null,
  accent: null,
  padX: null,
  padY: null,
  headerH: null,
  titleH: null,
  subtitleH: null,
  labelH: null,
  gap: null,
  footerH: null,
  actionH: null,
});

// ── Card shell ────────────────────────────────────────────────────────────────

const toneColor = createVar();

/**
 * Bordered shell with the tone accent on the left. A flex column so the action
 * row stays pinned to the bottom edge while the row height animates.
 */
export const eventCard = style({
  display: 'flex',
  flexDirection: 'column',
  boxSizing: 'border-box',
  height: eventCardVars.height,
  overflow: 'hidden',
  borderStyle: 'solid',
  borderColor: vars.border,
  borderWidth: eventCardVars.border,
  borderLeftWidth: eventCardVars.accent,
  borderLeftColor: toneColor,
  borderRadius: vars.radiusLg,
  color: vars.fgBody,
  fontFamily: vars.typeBodyFontFamily,
  fontSize: vars.typeBodyFontSize,
});

/** Tone → existing theme token. chat-ui has no dedicated status palette. */
export const eventCardTone = styleVariants({
  info: { vars: { [toneColor]: vars.link } },
  success: { vars: { [toneColor]: vars.diffAdded } },
  warning: { vars: { [toneColor]: vars.diffModified } },
  danger: { vars: { [toneColor]: vars.fgError } },
  neutral: { vars: { [toneColor]: vars.fgPassive } },
});

// ── Header ────────────────────────────────────────────────────────────────────

/** Static header: a card with nothing to disclose. */
export const eventCardHeader = style({
  display: 'flex',
  flex: 'none',
  alignItems: 'flex-start',
  gap: '8px',
  boxSizing: 'border-box',
  width: '100%',
  height: eventCardVars.headerH,
  margin: 0,
  padding: `${eventCardVars.padY} ${eventCardVars.padX}`,
  border: 0,
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  letterSpacing: 'inherit',
  textAlign: 'left',
});

/** Header as the disclosure button. */
export const eventCardToggle = style([
  eventCardHeader,
  {
    appearance: 'none',
    cursor: 'pointer',
    userSelect: 'none',
    transition: 'background 150ms',
    selectors: {
      '&:hover': { background: vars.bg2 },
      '&:focus-visible': {
        boxShadow: 'inset 0 0 0 2px currentColor',
        outline: '2px solid transparent',
        outlineOffset: '-2px',
      },
    },
  },
]);

/** Icon and chevron sit in a box as tall as the title line, so they centre on it. */
const titleLineBox = style({
  display: 'inline-flex',
  flex: 'none',
  alignItems: 'center',
  justifyContent: 'center',
  height: eventCardVars.titleH,
  color: vars.fgMuted,
});

export const eventCardIcon = style([titleLineBox, { width: '14px' }]);

export const eventCardHeading = style({
  display: 'flex',
  flex: '1 1 auto',
  flexDirection: 'column',
  minWidth: 0,
});

const oneLine = style({
  display: 'block',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const eventCardTitle = style([
  oneLine,
  {
    height: eventCardVars.titleH,
    lineHeight: eventCardVars.titleH,
    color: vars.fg,
    fontWeight: 500,
  },
]);

export const eventCardSubtitle = style([
  oneLine,
  {
    height: eventCardVars.subtitleH,
    lineHeight: eventCardVars.subtitleH,
    color: vars.fgMuted,
    fontSize: '0.75rem',
  },
]);

export const eventCardChevron = style([
  titleLineBox,
  {
    width: '12px',
    fontSize: '12px',
    transition: 'transform 150ms ease-out',
    selectors: {
      '&[data-expanded]': { transform: 'rotate(90deg)' },
    },
  },
]);

// ── Body and details ──────────────────────────────────────────────────────────

/**
 * The variable region between header and actions. It takes whatever height the
 * (possibly animating) card leaves and clips the rest.
 */
export const eventCardContent = style({
  flex: '1 1 auto',
  minHeight: 0,
  overflow: 'hidden',
});

export const eventCardContentInner = style({
  position: 'relative',
  paddingLeft: eventCardVars.padX,
  paddingRight: eventCardVars.padX,
});

export const eventCardSection = style({
  paddingBottom: eventCardVars.gap,
});

export const eventCardBody = style({
  position: 'relative',
  overflow: 'hidden',
});

/** One-line fade over the last visible line of a clamped body. */
export const eventCardBodyFade = style({
  position: 'absolute',
  left: 0,
  right: 0,
  bottom: 0,
  height: eventCardVars.titleH,
  pointerEvents: 'none',
});

export const eventCardDetailLabel = style([
  oneLine,
  {
    height: eventCardVars.labelH,
    lineHeight: eventCardVars.labelH,
    color: vars.fgMuted,
    fontSize: '0.75rem',
    fontWeight: 500,
  },
]);

// ── Actions ───────────────────────────────────────────────────────────────────

export const eventCardActions = style({
  display: 'flex',
  flex: 'none',
  alignItems: 'flex-start',
  gap: '6px',
  boxSizing: 'border-box',
  height: eventCardVars.footerH,
  paddingLeft: eventCardVars.padX,
  paddingRight: eventCardVars.padX,
  overflow: 'hidden',
});

export const eventCardAction = style({
  appearance: 'none',
  flex: '0 1 auto',
  minWidth: 0,
  boxSizing: 'border-box',
  height: eventCardVars.actionH,
  margin: 0,
  padding: '0 10px',
  overflow: 'hidden',
  border: `1px solid ${vars.border}`,
  borderRadius: vars.radiusMd,
  background: vars.bg1,
  color: vars.fg,
  cursor: 'pointer',
  font: 'inherit',
  fontSize: '0.75rem',
  fontWeight: 500,
  lineHeight: 1,
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  transition: 'background 150ms, border-color 150ms',
  userSelect: 'none',
  selectors: {
    '&:hover': { background: vars.bg3, borderColor: vars.userCardBorderHover },
    '&:active': { background: vars.bg2 },
    '&:focus-visible': {
      // Inset: the action row clips anything drawn outside the button.
      boxShadow: `inset 0 0 0 2px ${vars.fgMuted}`,
      outline: '2px solid transparent',
      outlineOffset: '-2px',
    },
  },
});
