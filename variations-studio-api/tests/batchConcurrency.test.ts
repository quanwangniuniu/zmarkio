import { setImmediate } from 'node:timers/promises';
import { generateCopies } from '@/src/domains/generate/orchestrator';
import { testTextSpec } from './support/textPlatform';

describe('generation concurrency per batch', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    { value: undefined, count: 8, peak: 5 },
    { value: '1', count: 4, peak: 1 },
    { value: ' 2 ', count: 7, peak: 2 },
    { value: '7', count: 8, peak: 7 },
    { value: '8', count: 3, peak: 3 },
  ])('runs up to $peak copies at once for $count items with OLLAMA_CONCURRENCY=$value', async ({ value, count, peak }) => {
    jest.replaceProperty(process, 'env', { ...process.env, OLLAMA_CONCURRENCY: value });
    let active = 0;
    let maxActive = 0;
    const generateCopy = jest.fn(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await setImmediate();
      active--;
      return { ad_text: 'Offer', action: 'SKIP' };
    });

    const { copies } = await generateCopies(testTextSpec, 'prompt', count, {
      modelName: 'test-model', generateCopy, getErrorMessage: () => null,
    });

    expect(maxActive).toBe(peak);
    expect(generateCopy).toHaveBeenCalledTimes(count);
    expect(copies).toHaveLength(count);
  });

  it.each(['0', '-1', '1.5', 'invalid'])('rejects OLLAMA_CONCURRENCY=%s before calling the model', async value => {
    jest.replaceProperty(process, 'env', { ...process.env, OLLAMA_CONCURRENCY: value });
    const generateCopy = jest.fn();

    await expect(generateCopies(testTextSpec, 'prompt', 2, {
      modelName: 'test-model', generateCopy, getErrorMessage: () => null,
    })).rejects.toThrow('OLLAMA_CONCURRENCY must be a positive integer.');
    expect(generateCopy).not.toHaveBeenCalled();
  });
});
