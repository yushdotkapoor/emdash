/**
 * Event card row — a bordered card for a host-authored event.
 *
 * Layout, top to bottom:
 *   header   icon · title / subtitle · chevron (a button when collapsible)
 *   body     literal text, clamped to three lines while collapsed
 *   details  labelled literal-text sections, expanded only
 *   actions  buttons, in both states
 *
 * All geometry comes from `layoutEventCard`, shared with `measure`.
 */

import { useCommands } from '@components/contexts/CommandsContext';
import { BlockStackView } from '@components/primitives/BlockStackView';
import { clipTrackedHeight } from '@components/primitives/card-clip';
import {
  GenericFileIcon,
  IconMessage,
  IconPlanList,
  IconUsage,
  IconWorker,
  MentionIssueIcon,
} from '@components/primitives/icons';
import type { StackLayout } from '@core/compose';
import type { Measured, RenderCtx } from '@core/define';
import { defineUnit } from '@core/units';
import { pxTokens } from '@styles/px-tokens';
import { assignInlineVars } from '@vanilla-extract/dynamic';
import { For, Match, Show, Switch, createMemo, type JSX } from 'solid-js';
import type { ChatEventCard } from '@/model';
import {
  EVENT_CARD_VARS,
  estimateEventCard,
  layoutEventCard,
  type EventCardLayout,
  type EventCardVars,
} from './event-card-layout';
import {
  eventCard,
  eventCardAction,
  eventCardActions,
  eventCardBody,
  eventCardBodyFade,
  eventCardChevron,
  eventCardContent,
  eventCardContentInner,
  eventCardDetailLabel,
  eventCardHeader,
  eventCardHeading,
  eventCardIcon,
  eventCardSection,
  eventCardSubtitle,
  eventCardTitle,
  eventCardToggle,
  eventCardTone,
  eventCardVars,
  type EventCardStyleVars,
} from './event-card.css';
import { srOnly } from '@components/rows/message/message.css';
import { fadeOverlayBottom } from '@styles/effects.css';

function EventCardIcon(props: { icon: NonNullable<ChatEventCard['icon']> }) {
  return (
    <span class={eventCardIcon} data-event-card-icon={props.icon} aria-hidden="true">
      <Switch>
        <Match when={props.icon === 'worker'}>
          <IconWorker />
        </Match>
        <Match when={props.icon === 'report'}>
          <GenericFileIcon />
        </Match>
        <Match when={props.icon === 'issue'}>
          <MentionIssueIcon />
        </Match>
        <Match when={props.icon === 'message'}>
          <IconMessage />
        </Match>
        <Match when={props.icon === 'plan'}>
          <IconPlanList />
        </Match>
        <Match when={props.icon === 'usage'}>
          <IconUsage />
        </Match>
      </Switch>
    </span>
  );
}

/**
 * Literal text laid out by the shared prose engine. The painted lines are
 * absolutely positioned fragments, so assistive technology reads the plain
 * string instead (same split as the notification row).
 */
function LiteralText(props: { text: string; stack: Measured<StackLayout> }) {
  return (
    <>
      <div class={srOnly}>{props.text}</div>
      <div aria-hidden="true">
        <BlockStackView node={props.stack} />
      </div>
    </>
  );
}

function EventCardHeader(props: { item: ChatEventCard; layout: EventCardLayout }) {
  const content = (): JSX.Element => (
    <>
      <Show when={props.item.icon}>{(icon) => <EventCardIcon icon={icon()} />}</Show>
      <span class={eventCardHeading}>
        <span class={eventCardTitle} data-event-card-title>
          {props.item.title}
        </span>
        <Show when={props.item.subtitle}>
          <span class={eventCardSubtitle} data-event-card-subtitle>
            {props.item.subtitle}
          </span>
        </Show>
      </span>
    </>
  );

  return (
    <Show
      when={props.layout.toggleable}
      fallback={
        <div class={eventCardHeader} data-event-card-header>
          {content()}
        </div>
      }
    >
      {/* data-collapse-id: ChatRoot's click delegation toggles the shared view state. */}
      <button
        type="button"
        class={eventCardToggle}
        data-event-card-header
        data-collapse-id={props.item.id}
        aria-expanded={props.layout.expanded ? 'true' : 'false'}
      >
        {content()}
        <span
          class={eventCardChevron}
          data-event-card-chevron
          data-expanded={props.layout.expanded ? '' : undefined}
          aria-hidden="true"
        >
          ›
        </span>
      </button>
    </Show>
  );
}

function EventCardRender(props: { data: ChatEventCard; ctx: RenderCtx; vars: EventCardVars }) {
  const commands = useCommands();

  const layout = createMemo((): EventCardLayout | null => {
    const ctx = props.ctx.measureCtx?.();
    return ctx ? layoutEventCard(props.data, ctx, props.vars) : null;
  });

  // While the row tween runs, follow the animated edge so the bottom border and
  // the action row stay in view instead of being clipped by the row wrapper.
  const cardH = clipTrackedHeight(props.ctx, () => layout()?.height ?? 0);

  const styleVars = (l: EventCardLayout): EventCardStyleVars => ({
    height: cardH(),
    border: props.vars.border,
    accent: props.vars.accent,
    padX: props.vars.padX,
    padY: props.vars.padY,
    headerH: l.headerH,
    titleH: l.titleH,
    subtitleH: props.vars.subtitleH,
    labelH: props.vars.labelH,
    gap: props.vars.gap,
    footerH: l.footerH,
    actionH: props.vars.actionH,
  });

  const runAction = (actionId: string) => {
    commands().onEventAction?.({ itemId: props.data.id, actionId });
  };

  return (
    <Show when={layout()}>
      {(l) => (
        <div
          class={`${eventCard} ${eventCardTone[props.data.tone] ?? eventCardTone.neutral}`}
          style={assignInlineVars(eventCardVars, pxTokens(styleVars(l())))}
          data-event-card={props.data.id}
          data-tone={props.data.tone}
        >
          <EventCardHeader item={props.data} layout={l()} />
          <div class={eventCardContent} data-event-card-content>
            <div class={eventCardContentInner}>
              <Show when={l().body}>
                {(body) => (
                  <div class={eventCardSection}>
                    <div class={srOnly}>{props.data.body}</div>
                    <div
                      class={eventCardBody}
                      style={{ height: `${l().bodyH}px` }}
                      data-event-card-body
                      aria-hidden="true"
                    >
                      <BlockStackView node={body()} />
                      <Show when={l().bodyClamped}>
                        <div class={`${fadeOverlayBottom} ${eventCardBodyFade}`} />
                      </Show>
                    </div>
                  </div>
                )}
              </Show>
              <For each={l().details}>
                {(detail) => (
                  <div class={eventCardSection} data-event-card-detail>
                    <div class={eventCardDetailLabel} data-event-card-detail-label>
                      {detail.label}
                    </div>
                    <LiteralText text={detail.text} stack={detail.stack} />
                  </div>
                )}
              </For>
            </div>
          </div>
          <Show when={props.data.actions?.length}>
            <div class={eventCardActions} data-event-card-actions>
              <For each={props.data.actions}>
                {(action) => (
                  <button
                    type="button"
                    class={eventCardAction}
                    data-event-action={action.id}
                    onClick={() => runAction(action.id)}
                  >
                    {action.label}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}

export const eventCardUnitDef = defineUnit<ChatEventCard, EventCardVars>({
  kind: 'event-card',
  margin: { top: 8, bottom: 8 },
  vars: EVENT_CARD_VARS,

  estimate: estimateEventCard,

  measure(item, ctx, vars): number {
    return layoutEventCard(item, ctx, vars).height;
  },

  Render: EventCardRender,
});
