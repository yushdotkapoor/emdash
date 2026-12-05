import { CachesContext } from '@components/contexts/CachesContext';
import { ThemeContext } from '@components/contexts/ThemeContext';
import { eventCardUnitDef } from '@components/rows/event-card/event-card.def';
import type { MeasureCtx, RenderCtx } from '@core/define';
import { DEFAULT_THEME } from '@core/theme';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createChatContext } from '@/chat-context';
import { createChatView } from '@/chat-view';
import type { ChatCommands } from '@/commands';
import type { ChatEventCard, ChatTranscriptTurn } from '@/model';
import { createChatState } from '@/state/chat-state';
import { makeContractCtx } from '@/tests/contract';

const LINE_H = DEFAULT_THEME.fonts.body.lineHeight;
const LONG_BODY = Array.from({ length: 9 }, (_, i) => `Body line ${i + 1} of the report.`).join(
  '\n'
);

const paint = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
/** Wait out the collapse/expand tween (~200ms) plus its one-frame clip release. */
const settle = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 300));
  await paint();
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function card(overrides: Partial<ChatEventCard> = {}): ChatEventCard {
  return {
    kind: 'event-card',
    id: 'card',
    tone: 'success',
    icon: 'report',
    title: 'Worker reported: fix login redirect',
    subtitle: 'Implementer · standard · sonnet',
    body: 'Redirect now preserves the return path.',
    details: [
      { label: 'Evidence', text: 'pnpm run test passed with 42 tests.' },
      { label: 'Open questions', text: 'Should the old cookie be cleared?' },
    ],
    actions: [
      { id: 'open-worker', label: 'Open worker' },
      { id: 'open-team', label: 'Open team' },
    ],
    ...overrides,
  };
}

function turnOf(items: ChatEventCard[], withReply = true): ChatTranscriptTurn {
  return {
    id: 'turn',
    seq: 0,
    initiator: 'agent',
    items: [
      ...items,
      ...(withReply
        ? [
            {
              kind: 'message' as const,
              id: 'reply',
              seq: 1,
              role: 'assistant' as const,
              text: 'Follow-up response',
            },
          ]
        : []),
    ],
  };
}

function mount(items: ChatEventCard[], commands: ChatCommands = {}, width = 800) {
  const context = createChatContext();
  const state = createChatState(context, { uri: 'event-cards' });
  state.transcript.history.seed([turnOf(items)]);
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;top:0;left:0;width:${width}px;height:600px;`;
  document.body.append(host);
  const makeView = () => createChatView({ context, state, parent: host, commands });
  let view = makeView();
  cleanups.push(() => {
    view.dispose();
    state.dispose();
    context.dispose();
    host.remove();
  });
  return {
    host,
    state,
    get view() {
      return view;
    },
    remount() {
      view.dispose();
      view = makeView();
    },
  };
}

function parts(host: HTMLElement, id = 'card') {
  const root = host.querySelector<HTMLElement>(`[data-event-card="${id}"]`);
  if (!root) throw new Error(`Event card "${id}" did not render`);
  const q = (selector: string) => root.querySelector<HTMLElement>(selector);
  return {
    root,
    header: q('[data-event-card-header]')!,
    toggle: q('button[data-collapse-id]'),
    title: q('[data-event-card-title]'),
    subtitle: q('[data-event-card-subtitle]'),
    body: q('[data-event-card-body]'),
    details: Array.from(root.querySelectorAll<HTMLElement>('[data-event-card-detail]')),
    footer: q('[data-event-card-actions]'),
    action: (actionId: string) => q(`button[data-event-action="${actionId}"]`),
  };
}

/**
 * Mount the unit's Render directly (no ChatRoot) and compare what `measure`
 * reserves against what is painted: the root height, and the natural height of
 * the content inside the card's variable region.
 */
function mountUnit(item: ChatEventCard, opts: { width?: number; expanded?: boolean } = {}) {
  const expanded = () => opts.expanded ?? false;
  const ctx = makeContractCtx({ width: opts.width ?? 640, isCollapsed: expanded });
  const measureCtx: MeasureCtx = { ...ctx, expanded };
  const vars = eventCardUnitDef.vars!;
  const computed = eventCardUnitDef.measure(item, measureCtx, vars);
  const renderCtx: RenderCtx = {
    viewState: { isCollapsed: expanded },
    measureCtx: () => measureCtx,
  };
  const host = document.createElement('div');
  host.style.width = `${ctx.width}px`;
  document.body.append(host);
  const Comp = eventCardUnitDef.Render;
  const dispose = render(
    () => (
      <ThemeContext.Provider value={() => ctx.theme}>
        <CachesContext.Provider value={ctx.caches}>
          <Comp data={item} ctx={renderCtx} vars={vars} />
        </CachesContext.Provider>
      </ThemeContext.Provider>
    ),
    host
  );
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  const root = host.firstElementChild as HTMLElement;
  const region = root.querySelector<HTMLElement>('[data-event-card-content]')!;
  return { ...parts(host, item.id), computed, host, root, region };
}

/** The card paints exactly what measure reserved: no clipped content, no slack. */
function expectMeasureMatchesPaint(m: ReturnType<typeof mountUnit>) {
  expect(m.root.offsetHeight).toBe(m.computed);
  const natural = m.region.firstElementChild as HTMLElement | null;
  expect(natural?.offsetHeight ?? 0).toBe(m.region.clientHeight);
  expect(m.region.scrollHeight).toBe(m.region.clientHeight);
  const last = m.root.lastElementChild as HTMLElement;
  expect(Math.round(last.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    Math.round(m.root.getBoundingClientRect().bottom)
  );
}

describe('event card presentation', () => {
  it('renders the title, subtitle, body, icon and actions while collapsed', async () => {
    const h = mount([card()]);
    await paint();
    const p = parts(h.host);
    expect(p.root.dataset.tone).toBe('success');
    expect(p.root.querySelector('[data-event-card-icon="report"] svg')).not.toBeNull();
    expect(p.title?.textContent).toBe('Worker reported: fix login redirect');
    expect(p.subtitle?.textContent).toBe('Implementer · standard · sonnet');
    expect(p.body?.textContent).toContain('Redirect now preserves the return path.');
    expect(p.action('open-worker')?.textContent).toBe('Open worker');
    expect(p.action('open-team')?.textContent).toBe('Open team');
    // Details are disclosed only when expanded.
    expect(p.details).toHaveLength(0);
    expect(p.root.textContent).not.toContain('Evidence');
    expect(p.toggle?.getAttribute('aria-expanded')).toBe('false');
  });

  it('renders labelled detail sections when expanded', async () => {
    const h = mount([card()]);
    await paint();
    parts(h.host).toggle!.click();
    await settle();
    const p = parts(h.host);
    expect(p.toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(p.details).toHaveLength(2);
    expect(p.details[0].querySelector('[data-event-card-detail-label]')?.textContent).toBe(
      'Evidence'
    );
    expect(p.details[0].textContent).toContain('pnpm run test passed with 42 tests.');
    expect(p.details[1].querySelector('[data-event-card-detail-label]')?.textContent).toBe(
      'Open questions'
    );
    expect(p.details[1].textContent).toContain('Should the old cookie be cleared?');
  });

  it.each(['info', 'success', 'warning', 'danger', 'neutral'] as const)(
    'draws a 1px card border with a 3px %s accent on the left',
    async (tone) => {
      const h = mount([card({ tone }), card({ id: 'other', tone: 'neutral' })]);
      await paint();
      const style = getComputedStyle(parts(h.host).root);
      expect(style.borderLeftWidth).toBe('3px');
      expect(style.borderTopWidth).toBe('1px');
      expect(style.borderRightWidth).toBe('1px');
      expect(style.borderBottomWidth).toBe('1px');
      expect(style.borderLeftColor).not.toBe(style.borderTopColor);
      const other = getComputedStyle(parts(h.host, 'other').root);
      if (tone !== 'neutral') expect(style.borderLeftColor).not.toBe(other.borderLeftColor);
    }
  );

  it.each(['worker', 'report', 'issue', 'message', 'plan', 'usage'] as const)(
    'draws an icon for "%s"',
    async (icon) => {
      const h = mount([card({ icon })]);
      await paint();
      expect(
        parts(h.host).root.querySelector(`[data-event-card-icon="${icon}"] svg`)
      ).not.toBeNull();
    }
  );

  it('renders only the title when every optional field is absent', async () => {
    const h = mount([{ kind: 'event-card', id: 'card', tone: 'neutral', title: 'Reminder sent' }]);
    await paint();
    const p = parts(h.host);
    expect(p.title?.textContent).toBe('Reminder sent');
    expect(p.subtitle).toBeNull();
    expect(p.body).toBeNull();
    expect(p.footer).toBeNull();
    expect(p.root.querySelector('[data-event-card-icon]')).toBeNull();
    expect(p.root.querySelector('button')).toBeNull();
  });

  it('keeps the subtitle on one line with an ellipsis', async () => {
    const h = mount([card({ subtitle: 'role and tier and model '.repeat(30) })], {}, 360);
    await paint();
    const subtitle = parts(h.host).subtitle!;
    const style = getComputedStyle(subtitle);
    expect(style.whiteSpace).toBe('nowrap');
    expect(style.textOverflow).toBe('ellipsis');
    expect(subtitle.scrollWidth).toBeGreaterThan(subtitle.clientWidth);
    expect(subtitle.getBoundingClientRect().height).toBeLessThanOrEqual(LINE_H);
  });

  it('draws the title in medium weight', async () => {
    const h = mount([card()]);
    await paint();
    expect(getComputedStyle(parts(h.host).title!).fontWeight).toBe('500');
  });
});

describe('event card literal text', () => {
  it('shows markdown and HTML syntax exactly as typed in every text field', async () => {
    const h = mount([
      card({
        title: '<img src=x onerror=danger()> **title**',
        subtitle: '[sub](https://example.com) <b>bold</b>',
        body: '<script>danger()</script>\n**literal** [link](https://example.com) @file /usage',
        details: [
          { label: '<i>label</i> # one', text: '# heading\n- item `code` <a href="x">x</a>' },
        ],
        actions: [{ id: 'go', label: '<u>Go</u> **now**' }],
      }),
    ]);
    await paint();
    parts(h.host).toggle!.click();
    await settle();
    const p = parts(h.host);
    expect(p.title?.textContent).toBe('<img src=x onerror=danger()> **title**');
    expect(p.subtitle?.textContent).toBe('[sub](https://example.com) <b>bold</b>');
    expect(p.body?.textContent).toContain('<script>danger()</script>');
    expect(p.body?.textContent).toContain('**literal** [link](https://example.com) @file /usage');
    expect(p.details[0].querySelector('[data-event-card-detail-label]')?.textContent).toBe(
      '<i>label</i> # one'
    );
    expect(p.details[0].textContent).toContain('# heading');
    expect(p.details[0].textContent).toContain('- item `code` <a href="x">x</a>');
    expect(p.action('go')?.textContent).toBe('<u>Go</u> **now**');
    expect(
      p.root.querySelector('script,img,a,b,i,u,em,strong,code,h1,h2,h3,ul,li,[data-mention]')
    ).toBeNull();
    // The only interactive elements are the header toggle and the action button.
    expect(p.root.querySelectorAll('button')).toHaveLength(2);
  });
});

describe('event card measured layout', () => {
  const cases: Array<[string, ChatEventCard]> = [
    ['title only', { kind: 'event-card', id: 'card', tone: 'neutral', title: 'Reminder sent' }],
    ['title and subtitle', card({ body: undefined, details: undefined, actions: undefined })],
    ['short body', card({ details: undefined, actions: undefined })],
    ['actions only', card({ body: undefined, details: undefined })],
    ['details without body', card({ body: undefined })],
    ['every field', card()],
    ['long body', card({ body: LONG_BODY, details: undefined })],
    ['long body with details', card({ body: LONG_BODY })],
    ['wrapping body', card({ body: 'A sentence that has to wrap at narrow widths. '.repeat(12) })],
    ['blank lines', card({ body: 'First\n\nSecond\n', details: [{ label: 'Notes', text: '' }] })],
  ];

  for (const [name, item] of cases) {
    for (const width of [320, 640]) {
      for (const expanded of [false, true]) {
        it(`paints what it measures: ${name}, ${width}px, ${expanded ? 'expanded' : 'collapsed'}`, async () => {
          const m = mountUnit(item, { width, expanded });
          await paint();
          expectMeasureMatchesPaint(m);
        });
      }
    }
  }

  it('clamps a long body to three lines while collapsed and shows all of it when expanded', async () => {
    const item = card({ body: LONG_BODY, details: undefined });
    const collapsed = mountUnit(item, { expanded: false });
    await paint();
    expect(collapsed.body!.clientHeight).toBe(3 * LINE_H);
    expect(collapsed.body!.scrollHeight).toBeGreaterThan(collapsed.body!.clientHeight);

    const expanded = mountUnit(item, { expanded: true });
    await paint();
    expect(expanded.body!.clientHeight).toBe(9 * LINE_H);
    expect(expanded.body!.scrollHeight).toBe(expanded.body!.clientHeight);
    expect(expanded.computed - collapsed.computed).toBe(6 * LINE_H);
  });

  it('grows by exactly the disclosed details when expanded', async () => {
    const collapsed = mountUnit(card(), { expanded: false });
    const expanded = mountUnit(card(), { expanded: true });
    await paint();
    expect(expanded.computed).toBeGreaterThan(collapsed.computed);
    const detailsH = expanded.details.reduce(
      (sum, detail) => sum + detail.getBoundingClientRect().height,
      0
    );
    expect(detailsH).toBeGreaterThan(0);
    expect(expanded.root.offsetHeight - collapsed.root.offsetHeight).toBeGreaterThanOrEqual(
      Math.round(detailsH)
    );
  });

  it('keeps the action row visible in both states', async () => {
    for (const expanded of [false, true]) {
      const m = mountUnit(card({ body: LONG_BODY }), { expanded });
      await paint();
      const footer = m.footer!.getBoundingClientRect();
      const root = m.root.getBoundingClientRect();
      expect(footer.height).toBeGreaterThan(0);
      expect(footer.bottom).toBeLessThanOrEqual(root.bottom);
      expect(footer.top).toBeGreaterThanOrEqual(m.header.getBoundingClientRect().bottom);
    }
  });
});

describe('event card disclosure', () => {
  it('has no toggle when there are no details and the body is short', async () => {
    const h = mount([card({ details: undefined })]);
    await paint();
    const p = parts(h.host);
    expect(p.toggle).toBeNull();
    expect(p.root.querySelector('[data-collapse-id]')).toBeNull();
    expect(p.root.querySelector('[aria-expanded]')).toBeNull();
    expect(p.header.tagName).not.toBe('BUTTON');
    expect(p.root.querySelector('[data-event-card-chevron]')).toBeNull();
    const before = p.root.getBoundingClientRect().height;
    p.header.click();
    await settle();
    expect(parts(h.host).root.getBoundingClientRect().height).toBe(before);
  });

  it('treats an empty details list like no details', async () => {
    const h = mount([card({ details: [] })]);
    await paint();
    expect(parts(h.host).toggle).toBeNull();
  });

  it('offers a toggle for a long body even without details', async () => {
    const h = mount([card({ body: LONG_BODY, details: undefined })]);
    await paint();
    const p = parts(h.host);
    expect(p.toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(p.body!.clientHeight).toBe(3 * LINE_H);
    p.toggle!.click();
    await settle();
    expect(parts(h.host).body!.clientHeight).toBe(9 * LINE_H);
  });

  it('expands and collapses from the header, keeping the next row below the card', async () => {
    const h = mount([card()]);
    await paint();
    const reply = () => h.host.querySelector<HTMLElement>('[data-block-id="reply#0"]')!;
    const collapsed = parts(h.host);
    expect(collapsed.toggle!.tagName).toBe('BUTTON');
    expect(collapsed.toggle!.querySelector('[data-event-card-chevron]')).not.toBeNull();
    const collapsedH = collapsed.root.getBoundingClientRect().height;
    const replyTop = reply().getBoundingClientRect().top;
    expect(replyTop).toBeGreaterThanOrEqual(collapsed.root.getBoundingClientRect().bottom);

    collapsed.toggle!.click();
    await settle();
    const expanded = parts(h.host);
    const expandedH = expanded.root.getBoundingClientRect().height;
    expect(expanded.toggle!.getAttribute('aria-expanded')).toBe('true');
    expect(expanded.details).toHaveLength(2);
    expect(expandedH).toBeGreaterThan(collapsedH);
    // The row below moved down by exactly the growth of the card.
    expect(reply().getBoundingClientRect().top - replyTop).toBe(expandedH - collapsedH);
    expect(reply().getBoundingClientRect().top).toBeGreaterThanOrEqual(
      expanded.root.getBoundingClientRect().bottom
    );

    expanded.toggle!.click();
    await settle();
    const again = parts(h.host);
    expect(again.toggle!.getAttribute('aria-expanded')).toBe('false');
    expect(again.details).toHaveLength(0);
    expect(again.root.getBoundingClientRect().height).toBe(collapsedH);
    expect(reply().getBoundingClientRect().top).toBe(replyTop);
  });

  it('keeps the expanded state in the shared disclosure store across a remount', async () => {
    const h = mount([card()]);
    await paint();
    parts(h.host).toggle!.click();
    await settle();
    expect(h.state.viewState.isCollapsed('card')).toBe(true);
    h.remount();
    await paint();
    const p = parts(h.host);
    expect(p.toggle!.getAttribute('aria-expanded')).toBe('true');
    expect(p.details).toHaveLength(2);
  });

  it('follows the disclosure store when toggled through the view', async () => {
    const h = mount([card()]);
    await paint();
    h.view.toggleCollapsed('card');
    await settle();
    expect(parts(h.host).toggle!.getAttribute('aria-expanded')).toBe('true');
    expect(parts(h.host).details).toHaveLength(2);
  });

  it('looks interactive: pointer cursor plus hover and focus-visible feedback', async () => {
    const h = mount([card()]);
    await paint();
    const p = parts(h.host);
    const action = p.action('open-worker')!;
    expect(getComputedStyle(p.toggle!).cursor).toBe('pointer');
    expect(getComputedStyle(action).cursor).toBe('pointer');

    const headerBg = getComputedStyle(p.toggle!).backgroundColor;
    await userEvent.hover(p.toggle!);
    await settle();
    expect(getComputedStyle(p.toggle!).backgroundColor).not.toBe(headerBg);

    const actionBg = getComputedStyle(action).backgroundColor;
    await userEvent.hover(action);
    await settle();
    expect(getComputedStyle(action).backgroundColor).not.toBe(actionBg);

    await userEvent.unhover(action);
    await userEvent.tab();
    expect(document.activeElement).toBe(p.toggle);
    expect(p.toggle!.matches(':focus-visible')).toBe(true);
    expect(getComputedStyle(p.toggle!).boxShadow).not.toBe('none');
    await userEvent.tab();
    expect(document.activeElement).toBe(action);
    expect(getComputedStyle(action).boxShadow).not.toBe('none');
  });
});

describe('event card actions', () => {
  it('calls onEventAction with the item and action ids and does not toggle the card', async () => {
    const onEventAction = vi.fn();
    const h = mount([card()], { onEventAction });
    await paint();
    const before = parts(h.host);
    const height = before.root.getBoundingClientRect().height;

    await userEvent.click(before.action('open-team')!);
    await settle();
    expect(onEventAction).toHaveBeenCalledTimes(1);
    expect(onEventAction).toHaveBeenCalledWith({ itemId: 'card', actionId: 'open-team' });
    const after = parts(h.host);
    expect(after.toggle!.getAttribute('aria-expanded')).toBe('false');
    expect(h.state.viewState.isCollapsed('card')).toBe(false);
    expect(after.root.getBoundingClientRect().height).toBe(height);

    // Same while expanded: the action fires and the card stays open.
    after.toggle!.click();
    await settle();
    await userEvent.click(parts(h.host).action('open-worker')!);
    await settle();
    expect(onEventAction).toHaveBeenLastCalledWith({ itemId: 'card', actionId: 'open-worker' });
    expect(parts(h.host).toggle!.getAttribute('aria-expanded')).toBe('true');
  });

  it('uses the commands current at click time', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const h = mount([card()], { onEventAction: first });
    await paint();
    h.view.setCommands({ onEventAction: second });
    await paint();
    parts(h.host).action('open-worker')!.click();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith({ itemId: 'card', actionId: 'open-worker' });
  });

  it('is inert without a host callback', async () => {
    const h = mount([card()]);
    await paint();
    parts(h.host).action('open-worker')!.click();
    await settle();
    expect(parts(h.host).toggle!.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('event card keyboard operation', () => {
  it('reaches the header and each action in order with Tab', async () => {
    const h = mount([card()]);
    await paint();
    const p = parts(h.host);
    await userEvent.tab();
    expect(document.activeElement).toBe(p.toggle);
    await userEvent.tab();
    expect(document.activeElement).toBe(p.action('open-worker'));
    await userEvent.tab();
    expect(document.activeElement).toBe(p.action('open-team'));
  });

  it.each(['{Enter}', ' '])('toggles from the focused header with key "%s"', async (key) => {
    const h = mount([card()]);
    await paint();
    await userEvent.tab();
    expect(document.activeElement).toBe(parts(h.host).toggle);
    await userEvent.keyboard(key);
    await settle();
    expect(parts(h.host).toggle!.getAttribute('aria-expanded')).toBe('true');
    expect(parts(h.host).details).toHaveLength(2);
    await userEvent.keyboard(key);
    await settle();
    expect(parts(h.host).toggle!.getAttribute('aria-expanded')).toBe('false');
  });

  it.each(['{Enter}', ' '])('runs a focused action with key "%s" without toggling', async (key) => {
    const onEventAction = vi.fn();
    const h = mount([card()], { onEventAction });
    await paint();
    await userEvent.tab();
    await userEvent.tab();
    expect(document.activeElement).toBe(parts(h.host).action('open-worker'));
    await userEvent.keyboard(key);
    await settle();
    expect(onEventAction).toHaveBeenCalledTimes(1);
    expect(onEventAction).toHaveBeenCalledWith({ itemId: 'card', actionId: 'open-worker' });
    expect(parts(h.host).toggle!.getAttribute('aria-expanded')).toBe('false');
  });
});
