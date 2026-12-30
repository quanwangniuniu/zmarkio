import type { CopyGenerator } from './types';
import { callOllamaJson, getOllamaConfig, getOllamaErrorMessage, } from './providers/ollama';

export type { CopyGenerator, CopyJson } from './types';

export {
  MAX_BATCH,
  BATCH_CONCURRENCY,
  MODEL_NAME,
  AI_QUOTA_MESSAGE,
  buildExternalUrlPrompt,
  buildUserPrompt,
} from './prompts';

export {
  EMBEDDING_DIMENSIONS,
  OllamaError,
  callOllamaJson,
  callOllamaStructured,
  embedTexts,
  getOllamaConcurrency,
  getOllamaConfig,
  getOllamaErrorMessage,
} from './providers/ollama';

/**
 * Build the default CopyGenerator for Ads Generation.
 * Configuration is read lazily so unrelated endpoints can start even when
 * Ollama has not been configured.
 */
export function createCopyGenerator(): CopyGenerator {
  return {
    get modelName() {
      return getOllamaConfig().model;
    },
    generateCopy: callOllamaJson,
    getErrorMessage: getOllamaErrorMessage,
  };
}

export const defaultCopyGenerator: CopyGenerator = createCopyGenerator();
