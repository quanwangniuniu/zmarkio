import { getEAW } from 'meaw';
import type { PlatformSpec } from './types';

const violationUnits = { max_words: 'words', max_chars: 'characters' } as const;

export type CopyViolation = {
  field: string;
  rule: keyof typeof violationUnits;
  actual: number;
  limit: number;
};

export type CopyWarning = {
  field: string;
  rule: 'cta_fallback';
  replacement: string;
};

export function formatCopyViolation({ field, rule, actual, limit }: CopyViolation): string {
  return `${field}: ${actual} ${violationUnits[rule]} (maximum ${limit})`;
}

/** In Studio's double-width policy, Unicode Wide (W) and Fullwidth (F) code points count twice. */
function doubleWidthLength(value: string): number {
  let length = 0;
  for (const character of value) {
    const width = getEAW(character);
    length += width === 'W' || width === 'F' ? 2 : 1;
  }
  return length;
}

export class UnsupportedCopyRulesError extends Error {
  constructor(platform: string, field: string) {
    super(`Unsupported copy validation rules for ${platform}.${field}`);
    this.name = 'UnsupportedCopyRulesError';
  }
}

/** Count whitespace-delimited words and apply each supplied field's character-counting policy. */
export function validateCopy(
  spec: PlatformSpec,
  copy: Readonly<Record<string, string | undefined>>
): CopyViolation[] {
  const violations: CopyViolation[] = [];
  for (const field of spec.fields) {
    const value = copy[field.key];
    if (value === undefined) continue;
    const limits = field.type === 'string' ? field.limits : undefined;
    const characterCounting = limits?.characterCounting ?? 'unicode-code-points';
    if (!limits || (characterCounting !== 'unicode-code-points' && characterCounting !== 'double-width')) {
      throw new UnsupportedCopyRulesError(spec.id, field.key);
    }

    const { maxWords, maxChars } = limits;
    if (maxWords !== undefined) {
      const actual = value.match(/\S+/g)?.length ?? 0;
      if (actual > maxWords) {
        violations.push({ field: field.key, rule: 'max_words', actual, limit: maxWords });
      }
    }
    if (maxChars !== undefined) {
      const actual = characterCounting === 'double-width' ? doubleWidthLength(value) : Array.from(value).length;
      if (actual > maxChars) {
        violations.push({ field: field.key, rule: 'max_chars', actual, limit: maxChars });
      }
    }
  }
  return violations;
}
