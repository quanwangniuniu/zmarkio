import type { DecisionPlaybookRequiredSignal } from '@/types/decision';

interface SignalLike {
  metric?: string | null;
  period?: string | null;
}

const norm = (value?: string | null) => (value ?? '').trim().toUpperCase();

/** LAST_7_DAYS -> "Last 7 days", LAST_24_HOURS -> "Last 24 hours". Unknown values pass through. */
export function formatSignalPeriod(period: string): string {
  const match = /^LAST_(\d+)_(HOURS|DAYS)$/.exec(norm(period));
  if (!match) return period;
  const amount = Number(match[1]);
  const unit = match[2] === 'HOURS' ? 'hour' : 'day';
  return `Last ${amount} ${unit}${amount === 1 ? '' : 's'}`;
}

/** Label shown in the checklist, e.g. "CTR · Last 7 days". */
export function formatRequiredSignal(signal: DecisionPlaybookRequiredSignal): string {
  return `${signal.metric} \u00b7 ${formatSignalPeriod(signal.period)}`;
}

/** Required signals that no signal on the decision satisfies (metric + period, case-insensitive). */
export function missingRequiredSignals(
  required: DecisionPlaybookRequiredSignal[],
  signals: SignalLike[],
): DecisionPlaybookRequiredSignal[] {
  return required.filter(
    (req) =>
      !signals.some(
        (signal) =>
          norm(signal.metric) === norm(req.metric) && norm(signal.period) === norm(req.period),
      ),
  );
}

/**
 * The service rejects a commit with 400 {"required_signals": ["CTR (LAST_7_DAYS)"]}
 * when a playbook's required signal is missing. Returns those entries, or [] for any other error.
 */
export function extractRequiredSignalsError(err: unknown): string[] {
  const value = (err as any)?.response?.data?.required_signals;
  return Array.isArray(value) ? value.map(String) : [];
}
