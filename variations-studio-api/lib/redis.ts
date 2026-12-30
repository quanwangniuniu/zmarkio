import { createClient, type RedisClientType, TimeoutReadError } from '@redis/client';

const REDIS_TIMEOUT_MS = 3_000;

type RedisOperation<T> = (client: RedisClientType) => Promise<T>;

function connectStudioRedis() {
  const client = createClient({
    url: process.env.STUDIO_REDIS_URL?.trim() || 'redis://redis:6379/2',
    socket: { connectTimeout: REDIS_TIMEOUT_MS, reconnectStrategy: false },
    disableOfflineQueue: true,
    commandOptions: { timeout: REDIS_TIMEOUT_MS, rejectInFlight: true },
  });
  client.on('error', (error: NodeJS.ErrnoException) => {
    console.error('Studio Redis connection error', error.code ?? error.name);
  });

  // A TCP connection can succeed even if Redis never answers the handshake.
  const timer = setTimeout(() => client.destroy(), REDIS_TIMEOUT_MS);
  const ready = client.connect().finally(() => clearTimeout(timer));

  async function run<T>(operation: RedisOperation<T>) {
    await ready;
    try {
      return await operation(client);
    } catch (error) {
      // The server may have executed the command. Drop the unresponsive socket without replaying it.
      if (error instanceof TimeoutReadError && client.isOpen) client.destroy();
      throw error;
    }
  }

  return { client, run };
}

// Next.js can bundle the same module into separate routes, including in production.
const studio = globalThis as typeof globalThis & {
  studioRedis?: ReturnType<typeof connectStudioRedis>;
};

export function withStudioRedis<T>(operation: RedisOperation<T>) {
  if (!studio.studioRedis?.client.isOpen) {
    studio.studioRedis = connectStudioRedis();
  }
  return studio.studioRedis.run(operation);
}
