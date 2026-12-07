import '@emdash/ui/style.css';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { makeAgent } from '@core/features/project-agent/api/browser/testing/fixtures';
import type { PlanItem, PlanItemStatus } from '@core/primitives/project-agent/api/types';
import { ProjectAgentTrailing, type SidebarProjectAgent } from './project-agent-row';

function item(id: string, status: PlanItemStatus): PlanItem {
  return {
    id,
    projectAgentId: 'agent-1',
    title: id,
    detail: '',
    status,
    position: 0,
    workerIds: [],
    note: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

let container: HTMLDivElement;
let root: Root;

function mount(agent: SidebarProjectAgent) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() =>
    root.render(<ProjectAgentTrailing agent={agent} fallback={<span data-fallback>2h</span>} />)
  );
}

afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
});

const count = () => container.querySelector<HTMLElement>('[data-sidebar-plan-progress]');

it('shows the plan progress as a small muted count, dropped items left out', () => {
  mount(
    makeAgent({
      rollup: 'working',
      plan: [
        item('a', 'done'),
        item('b', 'done'),
        item('c', 'done'),
        item('d', 'in-progress'),
        item('e', 'in-review'),
        item('f', 'blocked'),
        item('g', 'planned'),
        item('h', 'dropped'),
      ],
    })
  );
  expect(count()?.textContent).toBe('3/7');
  expect(count()?.getAttribute('aria-label')).toBe('Tasks: 3 of 7 done');
  expect(count()?.className).toContain('text-foreground-passive');
  expect(count()?.className).toContain('text-xs');
  // The rolled-up status still follows it.
  expect(container.querySelector('[data-sidebar-rollup="working"]')).not.toBeNull();
  expect(container.querySelector('[data-fallback]')).toBeNull();
});

it('shows no count for an agent without a plan', () => {
  mount(makeAgent({ rollup: 'working', plan: [] }));
  expect(count()).toBeNull();
  expect(container.querySelector('[data-sidebar-rollup="working"]')).not.toBeNull();
});

it('keeps the ordinary task slot when there is nothing to roll up', () => {
  mount(makeAgent({ rollup: null, plan: [item('a', 'done'), item('b', 'planned')] }));
  expect(count()?.textContent).toBe('1/2');
  expect(container.querySelector('[data-fallback]')).not.toBeNull();
});
