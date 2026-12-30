import type { CopyWarning } from './adCopyVariation';

export type LibraryKind = 'sources' | 'patterns' | 'similar' | 'contents';

interface LibraryBase {
  id: number;
  project_id: number;
  created_by_id: number | null;
  created_at: string;
  updated_at: string;
}

export type DimensionKey =
  | 'platform'
  | 'content_format'
  | 'content_objective'
  | 'industry'
  | 'topic'
  | 'audience'
  | 'creative_concept'
  | 'hook'
  | 'narrative_structure'
  | 'emotional_mechanism'
  | 'messaging';

export type SourceDimensions = Record<DimensionKey, string>;

export interface DimensionMatch {
  dimension: DimensionKey;
  label: string;
  similarity: number;
  source: string;
  match: string;
}

export interface SimilarMatch {
  summary: string;
  reasons: DimensionMatch[];
  shared_patterns: DimensionMatch[];
  differences: DimensionMatch[];
}

export interface SimilarResult extends SimilarMatch {
  score: number;
  source: { id: number; project_id: number; project_name: string; url: string; title: string; platform: string };
}

export interface FindSimilarResponse {
  results: SimilarResult[];
  analysed_count: number;
  message: string | null;
}

export type WeightPreset = 'default' | 'market';

export interface LibrarySource extends LibraryBase {
  url: string;
  platform: string;
  title: string;
  analysis: { notes?: string; dimensions?: SourceDimensions } & Record<string, unknown>;
  created?: boolean;
  analysis_error?: string | null;
  patterns?: LibraryPattern[];
  similar_content?: LibrarySimilar[];
}

export interface LibraryPattern extends LibraryBase {
  source_id: number;
  name: string;
  description: string;
  tags: string[];
  source?: LibrarySource | null;
  contents?: LibraryContent[];
}

export interface LibrarySimilar extends LibraryBase {
  source_id: number;
  url: string;
  platform: string;
  title: string;
  similarity: number | null;
  match: SimilarMatch | null;
  source?: LibrarySource | null;
}

export interface LibraryContent extends LibraryBase {
  pattern_id: number;
  parent_id: number | null;
  brief: string;
  platform: string;
  body: Record<string, string>;
  readonly validation_warning?: CopyWarning | null;
  score: number | null;
  evaluation: ({ notes?: string } & Record<string, unknown>) | null;
  model_name: string;
  pattern?: LibraryPattern | null;
  source?: LibrarySource | null;
  parent?: LibraryContent | null;
  versions?: LibraryContent[];
}

export interface LibraryItemByKind {
  sources: LibrarySource;
  patterns: LibraryPattern;
  similar: LibrarySimilar;
  contents: LibraryContent;
}

export type LibraryItem = LibraryItemByKind[LibraryKind];

export interface LibraryListParams {
  project_id: number | string;
  q?: string;
  platform?: string;
  tag?: string;
  page?: number;
  page_size?: number;
}

export interface LibraryListResult<K extends LibraryKind> {
  count: number;
  page: number;
  page_size: number;
  results: LibraryItemByKind[K][];
}
