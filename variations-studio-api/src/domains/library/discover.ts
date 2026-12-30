import { activeProjectIdsForUser } from "@/lib/projects";
import { fetchUrlText, parseExternalUrl } from "@/lib/urlFetch";
import {
  OllamaError,
  callOllamaStructured,
  embedTexts,
  getOllamaErrorMessage,
} from "@/src/ai";
import { ApiError } from "@/src/platform/http";
import { listPlatformIds } from "@/src/platforms";
import {
  countSourceDimensions,
  dimensionCosines,
  findSearchableSources,
  insertSourceOnce,
  saveSourceAnalysis,
  type LibraryRow,
} from "@/src/repo";

import {
  CHOICE_DIMENSIONS,
  DESCRIBED_DIMENSIONS,
  DIMENSION_CHOICES,
  scoreMatch,
  type DescribedDimension,
  type Dimensions,
  type Match,
  type WeightPreset,
} from "./similarity";

export const MIN_ANALYSED_SOURCES = 5;
const MAX_RESULTS = 10;
const MAX_DESCRIPTION_LENGTH = 300;

const ANALYSIS_SYSTEM_PROMPT =
  "You analyse marketing content for a creative team. Describe how the content works, "
  + "not what it literally says. Reply with JSON only.";

function platformChoices(): string[] {
  return [...listPlatformIds(), "other"];
}

function analysisFormat() {
  const choices: Record<string, string[]> = { ...DIMENSION_CHOICES, platform: platformChoices() };
  const properties = Object.fromEntries([
    ...Object.entries(choices).map(([key, values]) => [key, { type: "string", enum: values }]),
    ...DESCRIBED_DIMENSIONS.map((key) => [key, { type: "string" }]),
  ]);
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

function parseDimensions(raw: unknown): Dimensions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new OllamaError("Ollama returned an invalid analysis.", "invalid_output");
  }
  const row = raw as Record<string, unknown>;
  const text = (key: string) => (typeof row[key] === "string" ? (row[key] as string).trim() : "");
  const choice = (key: string, values: string[]) => (values.includes(text(key)) ? text(key) : "other");

  const described = DESCRIBED_DIMENSIONS.map((key) => [key, text(key).slice(0, MAX_DESCRIPTION_LENGTH)] as const);
  const missing = described.filter(([, value]) => !value).map(([key]) => key);
  if (missing.length) {
    throw new OllamaError(`Ollama analysis is missing ${missing.join(", ")}.`, "invalid_output");
  }
  return {
    platform: choice("platform", platformChoices()),
    ...Object.fromEntries(CHOICE_DIMENSIONS.map((key) => [key, choice(key, DIMENSION_CHOICES[key])])),
    ...Object.fromEntries(described),
  } as Dimensions;
}

export function buildAnalysisPrompt(source: LibraryRow, notes: string, pageText: string): string {
  return (
    "Analyse this piece of content on eleven dimensions.\n\n"
    + "Describe these four as general techniques that would also fit other content using the same "
    + "technique. Do not quote the content or name the brand or product.\n"
    + "- hook: how the opening grabs attention\n"
    + "- creative_concept: the big idea the whole piece is built on\n"
    + "- narrative_structure: the order of the beats from start to end\n"
    + "- emotional_mechanism: which feeling it triggers and how, for example aspiration, fear of "
    + "missing out, belonging, relief or amusement\n\n"
    + "Write one short plain sentence each for topic, audience and messaging.\n\n"
    + "Pick exactly one allowed value for each of these. Use other only when none fits:\n"
    + `- platform: ${platformChoices().join(", ")}\n`
    + Object.entries(DIMENSION_CHOICES).map(([key, values]) => `- ${key}: ${values.join(", ")}\n`).join("")
    + "\nWrite every description in English, in at most 25 words, in your own words.\n\n"
    + `URL: ${source.url}\n`
    + `Title: ${(source.title as string) || "(none)"}\n`
    + `Platform given by the user: ${(source.platform as string) || "(none)"}\n`
    + `Notes from the user:\n---\n${notes || "(none)"}\n---\n\n`
    + `Page text:\n---\n${pageText || "(the page could not be read)"}\n---\n\n`
    + "Instruction: return the analysis as JSON."
  );
}

function sourceNotes(source: LibraryRow): string {
  const notes = (source.analysis as Record<string, unknown>)?.notes;
  return typeof notes === "string" ? notes.trim() : "";
}

export function readDimensions(analysis: unknown): Dimensions | null {
  const dimensions = (analysis as Record<string, unknown> | null)?.dimensions;
  if (!dimensions || typeof dimensions !== "object" || Array.isArray(dimensions)) return null;
  return dimensions as Dimensions;
}

async function readPage(url: string): Promise<string> {
  try {
    return (await fetchUrlText(parseExternalUrl(url))).trim();
  } catch {
    return "";
  }
}

function toApiError(err: unknown): unknown {
  if (err instanceof OllamaError) return new ApiError(502, getOllamaErrorMessage(err) ?? err.message);
  return err;
}

export async function analyseSource(schema: string, source: LibraryRow): Promise<LibraryRow> {
  const notes = sourceNotes(source);
  const pageText = await readPage(source.url as string);
  if (!pageText && !source.title && !notes) {
    throw new ApiError(422, "The page could not be read. Add a title or notes to this source and try again.");
  }

  let dimensions: Dimensions;
  let vectors: number[][];
  try {
    dimensions = await callOllamaStructured(
      ANALYSIS_SYSTEM_PROMPT,
      buildAnalysisPrompt(source, notes, pageText),
      { format: analysisFormat(), parse: parseDimensions, label: "analysis", temperature: 0 },
    );
    vectors = await embedTexts(DESCRIBED_DIMENSIONS.map((key) => dimensions[key]));
  } catch (err) {
    throw toApiError(err);
  }

  const saved = await saveSourceAnalysis(
    schema,
    source.id,
    { ...(source.analysis as Record<string, unknown>), dimensions },
    DESCRIBED_DIMENSIONS.map((dimension, index) => ({ dimension, vector: vectors[index] })),
  );
  if (!saved) throw new ApiError(404, "Not found.", "detail");
  return saved;
}

function normaliseUrl(url: string): string {
  return url.trim().replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();
}

export type SimilarResult = Match & {
  source: { id: number; project_id: number; project_name: string; url: string; title: string; platform: string };
};

type Candidate = { row: LibraryRow; dimensions: Dimensions };

async function loadCandidates(
  schema: string,
  userId: number,
  source: LibraryRow,
  candidateId?: bigint,
): Promise<{ dimensions: Dimensions; cosines: Map<bigint, Partial<Record<DescribedDimension, number>>>; candidates: Candidate[] }> {
  const dimensions = readDimensions(source.analysis);
  if (!dimensions || (await countSourceDimensions(schema, source.id)) === 0) {
    throw new ApiError(409, "Analyse this source before finding similar content.");
  }

  const projectIds = await activeProjectIdsForUser(schema, userId);
  const cosines = new Map<bigint, Partial<Record<DescribedDimension, number>>>();
  for (const row of await dimensionCosines(schema, source.id, projectIds, candidateId)) {
    const entry = cosines.get(row.candidate_id) ?? {};
    entry[row.dimension as DescribedDimension] = row.cosine;
    cosines.set(row.candidate_id, entry);
  }

  const candidates = (await findSearchableSources(schema, [...cosines.keys()]))
    .map((row) => ({ row, dimensions: readDimensions(row.analysis) }))
    .filter((candidate): candidate is Candidate => candidate.dimensions !== null);
  return { dimensions, cosines, candidates };
}

export async function findSimilar(args: {
  schema: string;
  userId: number;
  source: LibraryRow;
  preset: WeightPreset;
  samePlatform: boolean;
}): Promise<{ results: SimilarResult[]; analysed_count: number; message: string | null }> {
  const { schema, source, preset, samePlatform } = args;
  const { dimensions, cosines, candidates } = await loadCandidates(schema, args.userId, source);

  if (candidates.length < MIN_ANALYSED_SOURCES) {
    const count = candidates.length;
    return {
      results: [],
      analysed_count: count,
      message:
        `Only ${count} other analysed ${count === 1 ? "source is" : "sources are"} in your projects. `
        + `Analyse at least ${MIN_ANALYSED_SOURCES} to find similar content.`,
    };
  }

  const sourceUrl = normaliseUrl(source.url as string);
  const results = candidates
    .filter(({ row }) => normaliseUrl(row.url as string) !== sourceUrl)
    .filter(({ dimensions: other }) => !samePlatform || other.platform === dimensions.platform)
    .flatMap(({ row, dimensions: other }) => {
      const match = scoreMatch(dimensions, other, cosines.get(row.id) ?? {}, preset);
      if (!match) return [];
      return [{
        ...match,
        source: {
          id: Number(row.id),
          project_id: Number(row.project_id),
          project_name: row.project_name as string,
          url: row.url as string,
          title: row.title as string,
          platform: row.platform as string,
        },
      }];
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_RESULTS);

  return {
    results,
    analysed_count: candidates.length,
    message: results.length ? null : "Nothing in your projects works the same way as this source yet.",
  };
}

export async function matchSimilar(args: {
  schema: string;
  userId: number;
  source: LibraryRow;
  candidateId: bigint;
  preset: WeightPreset;
}): Promise<{ row: LibraryRow; match: Match } | null> {
  const { schema, source, candidateId, preset } = args;
  const { dimensions, cosines, candidates } = await loadCandidates(schema, args.userId, source, candidateId);
  const candidate = candidates.find(({ row }) => row.id === candidateId);
  if (!candidate || normaliseUrl(candidate.row.url as string) === normaliseUrl(source.url as string)) return null;
  const match = scoreMatch(dimensions, candidate.dimensions, cosines.get(candidateId) ?? {}, preset);
  return match ? { row: candidate.row, match } : null;
}

export async function promoteSimilar(args: {
  schema: string;
  userId: number;
  similar: LibraryRow;
}): Promise<{ source: LibraryRow; created: boolean; analysisError: string | null }> {
  const { schema, similar } = args;
  const { row: source, created } = await insertSourceOnce(schema, {
    project_id: similar.project_id,
    url: similar.url as string,
    platform: similar.platform,
    title: similar.title,
    analysis: {},
    created_by_id: BigInt(args.userId),
  });
  if (!created) return { source, created: false, analysisError: null };

  try {
    return { source: await analyseSource(schema, source), created: true, analysisError: null };
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    return { source, created: true, analysisError: err.message };
  }
}
