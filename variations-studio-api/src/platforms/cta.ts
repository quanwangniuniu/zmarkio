import type { CtaPolicy } from './types';

/** Report a fallback only when neither the original nor the normalized value is allowed. */
export function resolveCtaPolicy(policy: CtaPolicy, raw: string) {
  if (policy.kind !== 'enum') return { value: raw, usedFallback: false };

  const value = policy.normalization === 'exact' ? raw : raw.trim();
  if (policy.values.includes(value)) return { value, usedFallback: false };

  const normalized = policy.normalization === 'trim-uppercase-underscores'
    ? value.toUpperCase().replace(/\s+/g, '_')
    : value;
  return policy.values.includes(normalized)
    ? { value: normalized, usedFallback: false }
    : { value: policy.fallback, usedFallback: true };
}

/** Apply a registered policy; free-text and absent CTA policies leave text alone. */
export function applyCtaPolicy(policy: CtaPolicy, raw: string): string {
  return resolveCtaPolicy(policy, raw).value;
}
