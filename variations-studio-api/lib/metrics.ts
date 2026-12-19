import { Counter, Gauge, Histogram, Registry } from 'prom-client';

function createMetrics() {
  const registry = new Registry();
  const registers = [registry];

  return {
    registry,
    generateRequests: new Counter({
      name: 'studio_generate_requests_total',
      help: 'Generate requests received.',
      registers,
    }),
    generateFailures: new Counter({
      name: 'studio_generate_failures_total',
      help: 'Copy generations that failed, by error code.',
      labelNames: ['code'],
      registers,
    }),
    ollamaDuration: new Histogram({
      name: 'studio_ollama_request_duration_seconds',
      help: 'Duration of Ollama chat calls.',
      buckets: [0.5, 1, 2, 5, 10, 20, 30, 60, 120],
      registers,
    }),
    ollamaInFlight: new Gauge({
      name: 'studio_ollama_in_flight_requests',
      help: 'Ollama chat calls currently in progress.',
      registers,
    }),
    variationsSaved: new Counter({
      name: 'studio_variations_saved_total',
      help: 'Generated variations saved.',
      registers,
    }),
    browserlessDuration: new Histogram({
      name: 'studio_browserless_fetch_duration_seconds',
      help: 'Duration of external page fetches.',
      buckets: [0.25, 0.5, 1, 2, 5, 10, 20, 30],
      registers,
    }),
    browserlessFailures: new Counter({
      name: 'studio_browserless_fetch_failures_total',
      help: 'External page fetches that failed.',
      registers,
    }),
  };
}

const globalForMetrics = globalThis as unknown as {
  studioMetrics?: ReturnType<typeof createMetrics>;
};

export const metrics = (globalForMetrics.studioMetrics ??= createMetrics());
