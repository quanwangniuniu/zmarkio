import { AI_QUOTA_MESSAGE } from '@/src/ai/prompts';
import type { CopyJson } from '@/src/ai/types';
import { log } from '@/lib/logger';
import { metrics } from '@/lib/metrics';
import { fitExternalUrlPromptToContext } from '@/lib/pageTextBudget';
import type { PlatformSpec } from '@/src/platforms/types';

const DEFAULT_BASE_URL = 'http://localhost:11434';
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_RETRY_DELAYS_MS = '2000,4000';
const DEFAULT_KEEP_ALIVE = '30m';
const DEFAULT_NUM_CTX = 8192;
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

export async function callOllamaJson(
    systemPrompt: string,
    userPrompt: string,
    spec: PlatformSpec
): Promise<CopyJson> {
    try {
        return await requestCopy(systemPrompt, userPrompt, spec);
    } catch (error) {
        metrics.generateFailures.inc({
            code: error instanceof OllamaError ? error.code : 'unknown',
        });
        throw error;
    }
}

async function requestCopy(
    systemPrompt: string,
    userPrompt: string,
    spec: PlatformSpec,
    retryParse = true,
    busyAttempt = 0
): Promise<CopyJson> {
    const config = getOllamaConfig();
    const budgetedUserPrompt = fitExternalUrlPromptToContext(systemPrompt, userPrompt, config.numCtx);
    const format = buildCopySchema(spec);

    let response: Response;
    const stopTimer = metrics.ollamaDuration.startTimer();
    metrics.ollamaInFlight.inc();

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
                format,
                options: {
                    temperature: 0.7,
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
    } finally {
        metrics.ollamaInFlight.dec();
        stopTimer();
    }

    if (
        BUSY_STATUSES.includes(response.status) &&
        busyAttempt < config.retryDelaysMs.length
    ) {
        await new Promise((resolve) => {
            setTimeout(resolve, config.retryDelaysMs[busyAttempt]);
        });
        return requestCopy(systemPrompt, userPrompt, spec, retryParse, busyAttempt + 1);
    }

    if (!response.ok) {
        const detail = await readErrorMessage(response);
        log('error', 'Ollama request failed', {
            status: response.status,
            error: detail,
        });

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

        return asCopy(JSON.parse(content), spec);
    } catch (error) {
        if (retryParse) {
            return requestCopy(systemPrompt, userPrompt, spec, false);
        }

        if (error instanceof OllamaError) {
            throw error;
        }

        throw new OllamaError(
            'Ollama returned malformed copy JSON.',
            'invalid_output'
        );
    }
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
