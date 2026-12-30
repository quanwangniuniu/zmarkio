export const DESCRIBED_DIMENSIONS = [
  "topic",
  "audience",
  "creative_concept",
  "hook",
  "narrative_structure",
  "emotional_mechanism",
  "messaging",
] as const;

export const CHOICE_DIMENSIONS = ["content_format", "content_objective", "industry"] as const;

const PATTERN_DIMENSIONS: readonly string[] = ["hook", "creative_concept", "narrative_structure", "emotional_mechanism"];

export type DescribedDimension = (typeof DESCRIBED_DIMENSIONS)[number];
export type ChoiceDimension = (typeof CHOICE_DIMENSIONS)[number];
export type WeightedDimension = DescribedDimension | ChoiceDimension;
export type Dimensions = Record<WeightedDimension | "platform", string>;

export const DIMENSION_CHOICES: Record<ChoiceDimension, string[]> = {
  content_format: ["short_video", "long_video", "image", "carousel", "text", "story", "live", "other"],
  content_objective: ["awareness", "engagement", "consideration", "conversion", "retention", "other"],
  industry: [
    "beauty",
    "fashion",
    "food_and_drink",
    "health_and_fitness",
    "technology",
    "finance",
    "education",
    "travel",
    "home",
    "entertainment",
    "gaming",
    "automotive",
    "retail",
    "b2b_services",
    "nonprofit",
    "other",
  ],
};

export const DIMENSION_LABELS: Record<WeightedDimension | "platform", string> = {
  platform: "Platform",
  content_format: "Content format",
  content_objective: "Content objective",
  industry: "Industry",
  topic: "Topic",
  audience: "Audience",
  creative_concept: "Creative concept",
  hook: "Hook",
  narrative_structure: "Narrative structure",
  emotional_mechanism: "Emotional mechanism",
  messaging: "Messaging",
};

export const WEIGHT_PRESETS = {
  default: {
    hook: 0.2,
    creative_concept: 0.15,
    narrative_structure: 0.15,
    emotional_mechanism: 0.15,
    content_format: 0.1,
    messaging: 0.05,
    topic: 0.05,
    audience: 0.05,
    industry: 0.05,
    content_objective: 0.05,
  },
  market: {
    industry: 0.2,
    topic: 0.15,
    audience: 0.15,
    messaging: 0.1,
    hook: 0.1,
    creative_concept: 0.1,
    narrative_structure: 0.05,
    emotional_mechanism: 0.05,
    content_format: 0.05,
    content_objective: 0.05,
  },
} satisfies Record<string, Record<WeightedDimension, number>>;

export type WeightPreset = keyof typeof WEIGHT_PRESETS;

const COSINE_FLOOR = 0.45;
const COSINE_CEILING = 0.8;
const SHARED_AT = 0.5;
const MIN_SCORE = 0.45;
const MAX_REASONS = 3;
const MAX_DIFFERENCES = 3;

export type DimensionMatch = {
  dimension: WeightedDimension;
  label: string;
  similarity: number;
  source: string;
  match: string;
};

export type Match = {
  score: number;
  summary: string;
  reasons: DimensionMatch[];
  shared_patterns: DimensionMatch[];
  differences: DimensionMatch[];
};

export function isWeightPreset(value: string): value is WeightPreset {
  return Object.prototype.hasOwnProperty.call(WEIGHT_PRESETS, value);
}

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function scaleCosine(cosine: number): number {
  return Math.min(1, Math.max(0, (cosine - COSINE_FLOOR) / (COSINE_CEILING - COSINE_FLOOR)));
}

function known(value: string | undefined): value is string {
  return Boolean(value && value !== "other");
}

function listNames(items: DimensionMatch[]): string {
  const names = items.map((item) => item.label.toLowerCase());
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
}

export function scoreMatch(
  source: Dimensions,
  candidate: Dimensions,
  cosines: Partial<Record<DescribedDimension, number>>,
  preset: WeightPreset,
): Match | null {
  const weights: Record<WeightedDimension, number> = WEIGHT_PRESETS[preset];
  const compared: DimensionMatch[] = [];

  for (const dimension of Object.keys(weights) as WeightedDimension[]) {
    if (!known(source[dimension]) || !known(candidate[dimension])) continue;
    const cosine = cosines[dimension as DescribedDimension];
    const isChoice = (CHOICE_DIMENSIONS as readonly string[]).includes(dimension);
    if (!isChoice && cosine === undefined) continue;
    const similarity = isChoice ? Number(source[dimension] === candidate[dimension]) : scaleCosine(cosine!);
    compared.push({
      dimension,
      label: DIMENSION_LABELS[dimension],
      similarity: round(similarity, 2),
      source: source[dimension],
      match: candidate[dimension],
    });
  }

  const totalWeight = compared.reduce((sum, item) => sum + weights[item.dimension], 0);
  if (totalWeight === 0) return null;
  const score = compared.reduce((sum, item) => sum + weights[item.dimension] * item.similarity, 0) / totalWeight;

  const shared = compared
    .filter((item) => item.similarity >= SHARED_AT)
    .sort((a, b) => weights[b.dimension] * b.similarity - weights[a.dimension] * a.similarity);
  const sharedPatterns = shared.filter((item) => PATTERN_DIMENSIONS.includes(item.dimension));
  const differences = compared
    .filter((item) => item.similarity < SHARED_AT)
    .sort((a, b) => weights[b.dimension] - weights[a.dimension] || a.similarity - b.similarity)
    .slice(0, MAX_DIFFERENCES);

  if (score < MIN_SCORE || !sharedPatterns.length || !differences.length) return null;

  const reasons = shared.slice(0, MAX_REASONS);
  return {
    score: round(score, 3),
    summary: `Shares your ${listNames(reasons)}, but differs on ${listNames(differences.slice(0, 2))}.`,
    reasons,
    shared_patterns: sharedPatterns,
    differences,
  };
}
