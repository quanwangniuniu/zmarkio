export type { VariationRow, VariationInsert, SqlClient } from './internals';
export { VARIATION_TABLE } from './internals';
export type { BatchSummaryRow } from './batch.repo';

export {
  findVariationBySlug,
  findVariationById,
  findVariationsByIds,
  findVariationsByIdsForUpdate,
  findBatchVariationsByIdsForUpdate,
  findVariationsByIdsAnyProject,
  insertVariation,
  insertVariations,
  updateVariationFields,
  deleteVariationById,
  deleteVariationsByIds,
  deleteVariationsByIdsForProject,
  deleteVariationsForProjects,
  setVariationStatus,
} from './variation.repo';

export {
  findBatchVariations,
  findLatestBatchRow,
  listBatchSummaries,
  countBatchSummaries,
  markReviewed,
  markBatchReviewed,
  deleteUnselectedBatchDrafts,
  lockNextBatchPosition,
} from './batch.repo';

export type { VariationListFilter } from './list.repo';
export { countVariations, listVariations, listVariationsAfter } from './list.repo';
