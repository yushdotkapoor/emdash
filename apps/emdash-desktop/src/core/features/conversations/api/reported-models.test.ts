import type { ProviderConfigOption } from '@emdash/core/runtimes/acp/api/client';
import { describe, expect, it } from 'vitest';
import { modelFamilies, reportedModels } from './reported-models';

const modelOption = (choices: Array<[value: string, name: string]>): ProviderConfigOption => ({
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue: choices[0]?.[0] ?? '',
  options: choices.map(([value, name]) => ({ value, name })),
});
const effortOption: ProviderConfigOption = {
  id: 'reasoning_effort',
  name: 'Effort',
  category: 'thought_level',
  type: 'select',
  currentValue: 'high',
  options: [{ value: 'high', name: 'High' }],
};

describe('reportedModels', () => {
  it("lists the models in the provider's newest report", () => {
    const newest = [
      effortOption,
      modelOption([
        ['gpt-6.3-astra', '6.3 Astra'],
        ['gpt-6-astra', '6 Astra'],
      ]),
    ];
    const older = [
      modelOption([
        ['gpt-5.4', '5.4'],
        ['gpt-6-astra', '6 Astra'],
      ]),
    ];
    expect(reportedModels([newest, older])).toEqual([
      { value: 'gpt-6.3-astra', name: '6.3 Astra' },
      { value: 'gpt-6-astra', name: '6 Astra' },
    ]);
  });

  it('skips reports that carry no model option', () => {
    expect(reportedModels([[effortOption], [modelOption([['gpt-6-sol', '6 Sol']])]])).toEqual([
      { value: 'gpt-6-sol', name: '6 Sol' },
    ]);
  });

  it('flattens grouped choices', () => {
    const grouped: ProviderConfigOption = {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'a',
      options: [{ group: 'g', name: 'G', options: [{ value: 'a', name: 'A', description: 'd' }] }],
    };
    expect(reportedModels([[grouped]])).toEqual([{ value: 'a', name: 'A', description: 'd' }]);
  });

  it('is empty until the provider has reported', () => {
    expect(reportedModels([])).toEqual([]);
  });
});

describe('modelFamilies', () => {
  it('lists each family once', () => {
    const ids = [
      'gpt-6.3-astra',
      'gpt-6.2-astra',
      'gpt-6.2-sol',
      'gpt-6.1-terra',
      'gpt-6-luna',
      'opus[1m]',
    ];
    expect(modelFamilies(ids.map((value) => ({ value, name: value })))).toEqual([
      'astra',
      'sol',
      'terra',
      'luna',
    ]);
  });
});
