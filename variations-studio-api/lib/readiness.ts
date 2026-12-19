import { prisma } from '@/lib/prisma';
import { getOllamaConfig } from '@/src/ai/providers/ollama';

const OLLAMA_TIMEOUT_MS = 3000;

export type ReadinessCheck = { ok: true } | { ok: false; error: string };

export type Readiness = {
  ok: boolean;
  checks: {
    database: ReadinessCheck;
    ollama: ReadinessCheck;
    model: ReadinessCheck;
  };
};

function failed(error: string): ReadinessCheck {
  return { ok: false, error };
}

async function checkDatabase(): Promise<ReadinessCheck> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { ok: true };
  } catch {
    return failed('Postgres did not answer SELECT 1.');
  }
}

function hasModel(payload: unknown, model: string): boolean {
  const models = (payload as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return false;
  const wanted = model.includes(':') ? model : `${model}:latest`;
  return models.some((row) => (row as { name?: unknown } | null)?.name === wanted);
}

async function checkOllama(): Promise<Pick<Readiness['checks'], 'ollama' | 'model'>> {
  let baseUrl: string;
  let model: string;
  try {
    ({ baseUrl, model } = getOllamaConfig());
  } catch (err) {
    const error = err instanceof Error ? err.message : 'Ollama is not configured.';
    return { ollama: failed(error), model: failed(error) };
  }

  let payload: unknown;
  try {
    const response = await fetch(`${baseUrl}/api/tags`, {
      signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    payload = await response.json();
  } catch {
    const error = `Ollama is not reachable at ${baseUrl}.`;
    return { ollama: failed(error), model: failed(error) };
  }

  return {
    ollama: { ok: true },
    model: hasModel(payload, model)
      ? { ok: true }
      : failed(`Model "${model}" is not installed in Ollama.`),
  };
}

export async function checkReadiness(): Promise<Readiness> {
  const [database, ollama] = await Promise.all([checkDatabase(), checkOllama()]);
  const checks = { database, ...ollama };
  return {
    ok: Object.values(checks).every((check) => check.ok),
    checks,
  };
}
