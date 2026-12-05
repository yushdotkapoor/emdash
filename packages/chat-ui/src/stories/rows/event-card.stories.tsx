/**
 * Event card row stories — host-authored events drawn as bordered cards.
 *
 * Every string on a card is literal prose. Cards with details (or a body longer
 * than three lines) collapse; the action row is visible in both states.
 */

import type { Meta, StoryObj } from 'storybook-solidjs-vite';
import type { ChatEventCard } from '@/model';
import { ChatHost, ChatHostExpanded } from '@/stories/_harness/chat-host';

const meta: Meta = {
  title: 'Rows/EventCard',
  parameters: { layout: 'centered' },
};
export default meta;

type Story = StoryObj;

const logAction = {
  onEventAction: (arg: { itemId: string; actionId: string }) => {
    // eslint-disable-next-line no-console
    console.log('[story] onEventAction', arg);
  },
};

const LONG_BODY = [
  'Reproduced the redirect loop on the login page with an expired session cookie.',
  'The middleware read the return path before the session was refreshed, so the path was lost.',
  'Moved the read after the refresh and added a guard for absolute URLs.',
  'Added three tests: expired cookie, missing cookie, and an absolute return path.',
  'All 42 tests pass locally. The e2e suite was not run because the staging stack is down.',
  'Follow-up: the same pattern exists in the logout handler and should get the same fix.',
].join('\n');

const REPORT_DETAILS = [
  { label: 'Evidence', text: 'pnpm run test: 42 passed\npnpm run typecheck: clean' },
  { label: 'Open questions', text: 'Should the old cookie be cleared on redirect?' },
  { label: 'Artifacts', text: 'src/auth/redirect.ts\nsrc/auth/redirect.test.ts' },
];

const WORKER_ACTIONS = [
  { id: 'open-worker', label: 'Open worker' },
  { id: 'open-team', label: 'Open team' },
];

const TONES: ChatEventCard[] = [
  {
    kind: 'event-card',
    id: 'tone-info',
    tone: 'info',
    icon: 'message',
    title: 'Message from Project Agent',
    subtitle: 'To: Implementer',
    body: 'Please rebase on main before you continue.',
  },
  {
    kind: 'event-card',
    id: 'tone-success',
    tone: 'success',
    icon: 'report',
    title: 'Worker reported: fix login redirect',
    subtitle: 'Implementer · standard · sonnet',
    body: 'Redirect now preserves the return path.',
  },
  {
    kind: 'event-card',
    id: 'tone-warning',
    tone: 'warning',
    icon: 'worker',
    title: 'Worker stopped: update billing copy',
    subtitle: 'Writer · light · haiku',
    body: 'Stopped by the Project Agent after the plan changed.',
  },
  {
    kind: 'event-card',
    id: 'tone-danger',
    tone: 'danger',
    icon: 'issue',
    title: 'Worker failed: migrate settings store',
    subtitle: 'Implementer · heavy · opus',
    body: 'The provider process exited before the first turn completed.',
  },
  {
    kind: 'event-card',
    id: 'tone-neutral',
    tone: 'neutral',
    icon: 'plan',
    title: 'Plan updated: 2 of 7 done',
  },
];

/** One card per tone: title, subtitle and a short body, nothing to disclose. */
export const Tones: Story = {
  render: () => <ChatHost items={TONES} height={560} />,
};

/** Each tone with details and actions, collapsed: the header is the toggle. */
export const WithDetailsAndActions: Story = {
  render: () => (
    <ChatHost
      items={TONES.map((card) => ({
        ...card,
        id: `${card.id}-full`,
        details: REPORT_DETAILS,
        actions: WORKER_ACTIONS,
      }))}
      height={700}
      commands={logAction}
    />
  ),
};

/** Details and actions, opened: labelled sections above the action row. */
export const Expanded: Story = {
  render: () => (
    <ChatHostExpanded
      expandId="expanded"
      items={[
        {
          kind: 'event-card',
          id: 'expanded',
          tone: 'success',
          icon: 'report',
          title: 'Worker reported: fix login redirect',
          subtitle: 'Implementer · standard · sonnet',
          body: 'Redirect now preserves the return path.',
          details: REPORT_DETAILS,
          actions: WORKER_ACTIONS,
        },
      ]}
      height={420}
      commands={logAction}
    />
  ),
};

/** Details without actions, and actions without details (no toggle on the second). */
export const DetailsOrActions: Story = {
  render: () => (
    <ChatHost
      items={[
        {
          kind: 'event-card',
          id: 'details-only',
          tone: 'info',
          icon: 'usage',
          title: 'Usage this week',
          subtitle: 'Claude Code',
          body: '61% of the weekly limit used.',
          details: [{ label: 'Resets', text: 'Monday 09:00' }],
        },
        {
          kind: 'event-card',
          id: 'actions-only',
          tone: 'success',
          icon: 'worker',
          title: 'Worker created: fix login redirect',
          subtitle: 'Implementer · standard · sonnet',
          body: 'Find why the login redirect loses the return path and fix it.',
          actions: [{ id: 'open-worker', label: 'Open worker' }],
        },
      ]}
      height={300}
      commands={logAction}
    />
  ),
};

/** A body longer than three lines: clamped while collapsed, toggle without details. */
export const LongBody: Story = {
  render: () => (
    <ChatHost
      items={[
        {
          kind: 'event-card',
          id: 'long-body',
          tone: 'success',
          icon: 'report',
          title: 'Worker reported: fix login redirect',
          subtitle: 'Implementer · standard · sonnet',
          body: LONG_BODY,
          actions: WORKER_ACTIONS,
        },
      ]}
      height={420}
      commands={logAction}
    />
  ),
};

/** The same long body, opened. */
export const LongBodyExpanded: Story = {
  render: () => (
    <ChatHostExpanded
      expandId="long-body-open"
      items={[
        {
          kind: 'event-card',
          id: 'long-body-open',
          tone: 'success',
          icon: 'report',
          title: 'Worker reported: fix login redirect',
          subtitle: 'Implementer · standard · sonnet',
          body: LONG_BODY,
          details: REPORT_DETAILS,
          actions: WORKER_ACTIONS,
        },
      ]}
      height={560}
      commands={logAction}
    />
  ),
};

/** Markdown and HTML syntax in any field is shown as typed, never rendered. */
export const LiteralText: Story = {
  render: () => (
    <ChatHostExpanded
      expandId="literal"
      items={[
        {
          kind: 'event-card',
          id: 'literal',
          tone: 'neutral',
          icon: 'message',
          title: '**Not bold** <b>not bold either</b>',
          subtitle: '[not a link](https://example.com) `not code`',
          body: '# Not a heading\n- not a list item\n<script>alert(1)</script> @file /usage',
          details: [{ label: '<i>label</i>', text: '> not a quote\n| not | a | table |' }],
          actions: [{ id: 'ok', label: '_Plain_ label' }],
        },
      ]}
      height={360}
      commands={logAction}
    />
  ),
};

/** Title only, and a very long title and subtitle that truncate on one line. */
export const Minimal: Story = {
  render: () => (
    <ChatHost
      items={[
        { kind: 'event-card', id: 'minimal', tone: 'neutral', title: 'Reminder sent' },
        {
          kind: 'event-card',
          id: 'truncated',
          tone: 'info',
          icon: 'worker',
          title: 'Worker created: '.concat('a very long task title '.repeat(8)),
          subtitle: 'Implementer · standard · sonnet · '.concat('extra context '.repeat(12)),
        },
      ]}
      height={200}
    />
  ),
};
