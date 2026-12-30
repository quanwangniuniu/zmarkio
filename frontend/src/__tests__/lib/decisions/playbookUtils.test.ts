import {
  extractRequiredSignalsError,
  formatRequiredSignal,
  formatSignalPeriod,
  missingRequiredSignals,
} from '@/lib/decisions/playbookUtils';

const required = [
  { id: 1, metric: 'CTR', period: 'LAST_7_DAYS' },
  { id: 2, metric: 'ROAS', period: 'LAST_30_DAYS' },
];

describe('formatSignalPeriod', () => {
  it('turns period codes into readable text', () => {
    expect(formatSignalPeriod('LAST_7_DAYS')).toBe('Last 7 days');
    expect(formatSignalPeriod('LAST_24_HOURS')).toBe('Last 24 hours');
    expect(formatSignalPeriod('LAST_1_DAYS')).toBe('Last 1 day');
  });

  it('passes unknown values through unchanged', () => {
    expect(formatSignalPeriod('SINCE_LAUNCH')).toBe('SINCE_LAUNCH');
  });
});

describe('formatRequiredSignal', () => {
  it('joins metric and readable period', () => {
    expect(formatRequiredSignal(required[0])).toBe('CTR \u00b7 Last 7 days');
  });
});

describe('missingRequiredSignals', () => {
  it('returns every required signal when the decision has none', () => {
    expect(missingRequiredSignals(required, [])).toEqual(required);
  });

  it('matches metric and period, ignoring case and spaces', () => {
    const missing = missingRequiredSignals(required, [{ metric: ' ctr ', period: 'last_7_days' }]);
    expect(missing).toEqual([required[1]]);
  });

  it('does not accept the right metric with the wrong period', () => {
    const missing = missingRequiredSignals(required, [
      { metric: 'CTR', period: 'LAST_30_DAYS' },
      { metric: 'ROAS', period: 'LAST_30_DAYS' },
    ]);
    expect(missing).toEqual([required[0]]);
  });

  it('returns an empty list when everything is covered', () => {
    const covered = [
      { metric: 'CTR', period: 'LAST_7_DAYS' },
      { metric: 'ROAS', period: 'LAST_30_DAYS' },
    ];
    expect(missingRequiredSignals(required, covered)).toEqual([]);
  });
});

describe('extractRequiredSignalsError', () => {
  it('reads the required_signals list from a 400 response', () => {
    const err = { response: { data: { required_signals: ['CTR (LAST_7_DAYS)'] } } };
    expect(extractRequiredSignalsError(err)).toEqual(['CTR (LAST_7_DAYS)']);
  });

  it('returns an empty list for other errors', () => {
    expect(extractRequiredSignalsError(new Error('boom'))).toEqual([]);
    expect(extractRequiredSignalsError({ response: { data: { detail: 'x' } } })).toEqual([]);
  });
});
