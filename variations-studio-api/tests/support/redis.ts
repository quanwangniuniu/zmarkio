import { randomUUID } from 'crypto';
import type { RedisClientType } from '@redis/client';

// The database fixtures reuse project IDs across suites. Latest must see only this suite.
const namespace = 'test-' + randomUUID();
process.env.STUDIO_REDIS_NAMESPACE = namespace;

afterAll(async () => {
  const client: RedisClientType | undefined = Reflect.get(globalThis, 'studioRedis')?.client;
  if (!client?.isOpen) return;
  try {
    for await (const keys of client.scanIterator({ MATCH: `studio:generation:${namespace}:*` })) {
      if (keys.length) await client.unlink(keys);
    }
  } finally {
    client.destroy();
  }
});
