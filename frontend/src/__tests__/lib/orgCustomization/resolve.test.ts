import { resolveOrderedSurfaces, resolveSurface, type SurfaceSpec } from '@/lib/orgCustomization/resolve';
import type { OptionConfig } from '@/types/orgCustomization';

const option = (value: string, overrides: Partial<OptionConfig> = {}): OptionConfig => ({
  field: 'manage', value, default_label: value, label: null, color: null, enabled: true, order: 0, is_default: false, editable: [], ...overrides,
});

const CAMPAIGNS: SurfaceSpec = { key: 'manage.campaigns', label: 'Campaigns', order: 0 };
const TASKS: SurfaceSpec = { key: 'manage.tasks', label: 'Tasks', order: 1 };
const DECISIONS: SurfaceSpec = { key: 'manage.decisions', label: 'Decisions', order: 2 };
const SPECS = [DECISIONS, CAMPAIGNS, TASKS];

const orderedKeys = (...options: OptionConfig[]) =>
  resolveOrderedSurfaces('manage', { options }, SPECS).map(({ key }) => key);

describe('resolveSurface', () => {
  it.each([
    ['null config', null],
    ['missing key', { options: [option('campaigns', { label: 'Other', enabled: false })] }],
  ])('uses the fallback for a %s', (_, config) => {
    expect(resolveSurface(TASKS.key, config, TASKS)).toEqual({ ...TASKS, visible: true });
  });

  it('applies the configured label, order and visibility', () => {
    const config = { options: [option('tasks', { label: 'Jobs', order: 5, enabled: false })] };
    expect(resolveSurface(TASKS.key, config, TASKS)).toEqual({ key: TASKS.key, label: 'Jobs', order: 5, visible: false });
  });
});

describe('resolveOrderedSurfaces', () => {
  it('returns every fallback in default order for a null config', () => {
    expect(resolveOrderedSurfaces('manage', null, SPECS).map(({ key }) => key))
      .toEqual([CAMPAIGNS.key, TASKS.key, DECISIONS.key]);
  });

  it('sorts by configured order', () => {
    expect(orderedKeys(option('decisions', { order: 0 }), option('tasks', { order: 1 }), option('campaigns', { order: 2 })))
      .toEqual([DECISIONS.key, TASKS.key, CAMPAIGNS.key]);
  });

  it('breaks equal orders by default order', () => {
    expect(orderedKeys(option('decisions'), option('tasks'), option('campaigns')))
      .toEqual([CAMPAIGNS.key, TASKS.key, DECISIONS.key]);
  });

  it('drops hidden surfaces', () => {
    expect(orderedKeys(option('tasks', { enabled: false }))).toEqual([CAMPAIGNS.key, DECISIONS.key]);
  });

  it('returns an empty list when everything is hidden', () => {
    expect(orderedKeys(...['campaigns', 'tasks', 'decisions'].map((value) => option(value, { enabled: false })))).toEqual([]);
  });

  it('matches the whole prefix', () => {
    const specs: SurfaceSpec[] = [
      { key: 'filter.status', label: 'Status', order: 0 },
      { key: 'filter_status.DRAFT', label: 'Draft', order: 0 },
    ];
    expect(resolveOrderedSurfaces('filter', null, specs).map(({ key }) => key)).toEqual(['filter.status']);
  });
});
