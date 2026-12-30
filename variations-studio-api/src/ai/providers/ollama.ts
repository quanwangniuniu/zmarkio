import { AI_QUOTA_MESSAGE, BATCH_CONCURRENCY } from '@/src/ai/prompts';
import type { CopyJson } from '@/src/ai/types';
import { fitExternalUrlPromptToContext } from '@/lib/pageTextBudget';
import type { PlatformSpec } from '@/src/platforms/types';

const DEFAULT_BASE_URL = 'http://localhost:11434';
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_RETRY_DELAYS_MS = '2000,4000';
const DEFAULT_KEEP_ALIVE = '30m';
const DEFAULT_NUM_CTX = 8192;
const DEFAULT_EMBED_MODEL = 'nomic-embed-text';
export const EMBEDDING_DIMENSIONS = 768;
// 429 is a rate limit; Ollama answers 503 when its request queue is full.
const BUSY_STATUSES = [429, 503];

function buildCopySchema(spec: PlatformSpec) {
    const properties = Object.fromEntries(spec.fields.map(({ key, type }) => {
        if (type !== 'string') throw new Error(`Unsupported copy field type for ${spec.id}.${key}`);
        return [key, { type }];
    }));
    return {
        type: 'object',
        properties,
        required: spec.fields.filter(field => field.required).map(field => field.key),
        additionalProperties: false,
    };
}

export type OllamaErrorCode =
    | 'configuration'
    | 'connection'
    | 'model_not_found'
    | 'timeout'
    | 'invalid_output'
    | 'request_failed';

export class OllamaError extends Error {
    constructor(
        message: string,
        readonly code: OllamaErrorCode,
        readonly status?: number
    ) {
        super(message);
        this.name = 'OllamaError';
    }
}

export type OllamaConfig = {
    baseUrl: string;
    model: string;
    numCtx: number;
    timeoutMs: number;
    retryDelaysMs: number[];
    keepAlive: string;
};

export function getOllamaConcurrency(): number {
    const raw = process.env.OLLAMA_CONCURRENCY?.trim();
    const concurrency = raw ? Number(raw) : BATCH_CONCURRENCY;
    if (!Number.isSafeInteger(concurrency) || concurrency <= 0) {
        throw new OllamaError('OLLAMA_CONCURRENCY must be a positive integer.', 'configuration');
    }
    return concurrency;
}

export function getOllamaConfig(): OllamaConfig {
    const baseUrl = (
        process.env.OLLAMA_BASE_URL?.trim() || DEFAULT_BASE_URL
    ).replace(/\/+$/, '');

    const model = process.env.OLLAMA_MODEL?.trim();
    if (!model) {
        throw new OllamaError(
            'OLLAMA_MODEL is not configured.',
            'configuration'
        );
    }

    const numCtxValue = process.env.OLLAMA_NUM_CTX?.trim();
    const numCtx = numCtxValue ? Number(numCtxValue) : DEFAULT_NUM_CTX;

    if (!Number.isSafeInteger(numCtx) || numCtx <= 0) {
        throw new OllamaError(
            'OLLAMA_NUM_CTX must be a positive integer.',
            'configuration'
        );
    }

    const timeoutValue = process.env.OLLAMA_REQUEST_TIMEOUT_MS?.trim();
    const timeoutMs = timeoutValue
        ? Number(timeoutValue)
        : DEFAULT_TIMEOUT_MS;

    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new OllamaError(
            'OLLAMA_REQUEST_TIMEOUT_MS must be a positive number.',
            'configuration'
        );
    }

    const retryDelaysMs = (
        process.env.OLLAMA_RETRY_DELAYS_MS?.trim() || DEFAULT_RETRY_DELAYS_MS
    ).split(',').map((value) => Number(value.trim()));

    if (retryDelaysMs.some((delay) => !Number.isFinite(delay) || delay < 0)) {
        throw new OllamaError(
            'OLLAMA_RETRY_DELAYS_MS must be a comma-separated list of milliseconds.',
            'configuration'
        );
    }

    return {
        baseUrl,
        model,
        numCtx,
        timeoutMs,
        retryDelaysMs,
        keepAlive: process.env.OLLAMA_KEEP_ALIVE?.trim() || DEFAULT_KEEP_ALIVE,
    };
}

function asCopy(raw: unknown, spec: PlatformSpec): CopyJson {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new OllamaError(
            'Ollama returned invalid copy JSON.',
            'invalid_output'
        );
    }

    const row = raw as Record<string, unknown>;
    const entries: [string, string][] = [];
    for (const { key, required } of spec.fields) {
        if (!Object.prototype.hasOwnProperty.call(row, key)) {
            if (!required) continue;
            throw new OllamaError(
                `Ollama output is missing the required "${key}" field.`,
                'invalid_output'
            );
        }
        const value = row[key];
        if (typeof value !== 'string') {
            throw new OllamaError(`Ollama output field "${key}" must be a string.`, 'invalid_output');
        }
        entries.push([key, value]);
    }
    return Object.fromEntries(entries);
}

async function readErrorMessage(response: Response): Promise<string | null> {
    try {
        const body = (await response.json()) as { error?: unknown };
        return typeof body.error === 'string' ? body.error : null;
    } catch {
        return null;
    }
}

export type StructuredOutput<T> = {
    format: Record<string, unknown>;
    parse: (raw: unknown) => T;
    label: string;
    temperature: number;
};

export function callOllamaJson(
    systemPrompt: string,
    userPrompt: string,
    spec: PlatformSpec,
    retryParse = true,
    busyAttempt = 0
): Promise<CopyJson> {
    return callOllamaStructured(systemPrompt, userPrompt, {
        format: buildCopySchema(spec),
        parse: (raw) => asCopy(raw, spec),
        label: 'copy',
        temperature: 0.7,
    }, retryParse, busyAttempt);
}

export async function callOllamaStructured<T>(
    systemPrompt: string,
    userPrompt: string,
    output: StructuredOutput<T>,
    retryParse = true,
    busyAttempt = 0
): Promise<T> {
    const config = getOllamaConfig();
    const budgetedUserPrompt = fitExternalUrlPromptToContext(systemPrompt, userPrompt, config.numCtx);

    let response: Response;

    try {
        response = await fetch(`${config.baseUrl}/api/chat`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model: config.model,
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: budgetedUserPrompt },
                ],
                stream: false,
                think: false,
                keep_alive: config.keepAlive,
                format: output.format,
                options: {
                    temperature: output.temperature,
                    num_ctx: config.numCtx,
                },
            }),
            signal: AbortSignal.timeout(config.timeoutMs),
        });
    } catch (error) {
        if (
            error instanceof Error &&
            (error.name === 'TimeoutError' || error.name === 'AbortError')
        ) {
            throw new OllamaError(
                `Ollama request timed out after ${config.timeoutMs} ms.`,
                'timeout'
            );
        }

        throw new OllamaError(
            `Unable to connect to Ollama at ${config.baseUrl}.`,
            'connection'
        );
    }

    if (
        BUSY_STATUSES.includes(response.status) &&
        busyAttempt < config.retryDelaysMs.length
    ) {
        await new Promise((resolve) => {
            setTimeout(resolve, config.retryDelaysMs[busyAttempt]);
        });
        return callOllamaStructured(systemPrompt, userPrompt, output, retryParse, busyAttempt + 1);
    }

    if (!response.ok) {
        const detail = await readErrorMessage(response);
        console.error(
            'Ollama request failed status=%s error=%s',
            response.status,
            detail
        );

        if (response.status === 404) {
            throw new OllamaError(
                `The configured Ollama model "${config.model}" is not available.`,
                'model_not_found',
                response.status
            );
        }

        throw new OllamaError(
            detail
                ? `Ollama request failed: ${detail}`
                : `Ollama request failed with HTTP ${response.status}.`,
            'request_failed',
            response.status
        );
    }

    let payload: unknown;

    try {
        payload = await response.json();
    } catch {
        throw new OllamaError(
            'Ollama returned an invalid response.',
            'invalid_output'
        );
    }

    const content =
        payload &&
            typeof payload === 'object' &&
            !Array.isArray(payload) &&
            typeof (payload as { message?: { content?: unknown } }).message
                ?.content === 'string'
            ? (payload as { message: { content: string } }).message.content
            : null;

    try {
        if (!content) {
            throw new OllamaError(
                'Ollama returned an empty response.',
                'invalid_output'
            );
        }

        return output.parse(JSON.parse(content));
    } catch (error) {
        if (retryParse) {
            return callOllamaStructured(systemPrompt, userPrompt, output, false);
        }

        if (error instanceof OllamaError) {
            throw error;
        }

        throw new OllamaError(
            `Ollama returned malformed ${output.label} JSON.`,
            'invalid_output'
        );
    }
}

export async function embedTexts(texts: string[], busyAttempt = 0): Promise<number[][]> {
    const config = getOllamaConfig();
    const model = process.env.OLLAMA_EMBED_MODEL?.trim() || DEFAULT_EMBED_MODEL;

    let response: Response;
    try {
        response = await fetch(`${config.baseUrl}/api/embed`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, input: texts, keep_alive: config.keepAlive }),
            signal: AbortSignal.timeout(config.timeoutMs),
        });
    } catch (error) {
        if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
            throw new OllamaError(`Ollama request timed out after ${config.timeoutMs} ms.`, 'timeout');
        }
        throw new OllamaError(`Unable to connect to Ollama at ${config.baseUrl}.`, 'connection');
    }

    if (BUSY_STATUSES.includes(response.status) && busyAttempt < config.retryDelaysMs.length) {
        await new Promise((resolve) => {
            setTimeout(resolve, config.retryDelaysMs[busyAttempt]);
        });
        return embedTexts(texts, busyAttempt + 1);
    }

    if (!response.ok) {
        const detail = await readErrorMessage(response);
        if (response.status === 404) {
            throw new OllamaError(
                `The configured Ollama embedding model "${model}" is not available.`,
                'model_not_found',
                response.status
            );
        }
        throw new OllamaError(
            detail ? `Ollama request failed: ${detail}` : `Ollama request failed with HTTP ${response.status}.`,
            'request_failed',
            response.status
        );
    }

    const payload = (await response.json().catch(() => null)) as { embeddings?: unknown } | null;
    const embeddings = payload?.embeddings;
    const valid = Array.isArray(embeddings)
        && embeddings.length === texts.length
        && embeddings.every((vector) => Array.isArray(vector)
            && vector.length === EMBEDDING_DIMENSIONS
            && vector.every((value) => typeof value === 'number' && Number.isFinite(value)));
    if (!valid) {
        throw new OllamaError(
            `Ollama returned invalid embeddings. The embedding model must produce ${EMBEDDING_DIMENSIONS} dimensions.`,
            'invalid_output'
        );
    }
    return embeddings as number[][];
}

export function getOllamaErrorMessage(error: unknown): string | null {
    if (
        error instanceof OllamaError &&
        error.status !== undefined &&
        BUSY_STATUSES.includes(error.status)
    ) {
        return AI_QUOTA_MESSAGE;
    }
    return error instanceof OllamaError ? error.message : null;
}
