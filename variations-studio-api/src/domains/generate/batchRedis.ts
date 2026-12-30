import type { RedisClientType } from '@redis/client';
import { withStudioRedis } from '@/lib/redis';
import { ApiError } from '@/src/platform/http';

const ADMISSION_MS = 10_000;
export const LEASE_MS = 30_000;
const TERMINAL_TTL_MS = 10 * 60 * 1000;
const RECOVERY_TTL_MS = LEASE_MS + TERMINAL_TTL_MS;

type Project = { organizationId: bigint; projectId: bigint };
export type BatchKey = Project & { batchId: string };

function projectKey({ organizationId, projectId }: Project) {
  return `studio:generation:${process.env.STUDIO_REDIS_NAMESPACE || 'default'}:${organizationId}:${projectId}`;
}

export function batchKeys(key: BatchKey) {
  const project = projectKey(key);
  const id = key.batchId.toLowerCase();
  const data = `${project}:${id}`;
  return { id, data, lease: data + ':lease', admission: data + ':admission', latest: project + ':latest' };
}

export class BatchUnavailable extends ApiError {
  constructor() {
    super(503, 'Generation status is temporarily unavailable. Please try again.', 'detail');
  }
}

async function redis<T>(run: (client: RedisClientType) => Promise<T>) {
  try {
    return await withStudioRedis(run);
  } catch (error) {
    console.error('Studio batch storage unavailable', error instanceof Error ? error.name : 'Unknown');
    throw new BatchUnavailable();
  }
}

function script(lua: string, keys: string[], ...args: (string | number)[]) {
  return redis(client => client.eval(lua, { keys, arguments: args.map(String) }));
}

export async function reserve(key: BatchKey, token: string) {
  const { data, admission } = batchKeys(key);
  return script(`
    if redis.call('EXISTS', KEYS[1]) == 1 then return 'known' end
    if redis.call('SET', KEYS[2], ARGV[1], 'NX', 'PX', ARGV[2]) then return 'reserved' end
    return 'busy'
  `, [data, admission], token, ADMISSION_MS);
}

export async function release(key: BatchKey, token: string) {
  await script(`
    if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('DEL', KEYS[1]) end
  `, [batchKeys(key).admission], token);
}

export async function register(key: BatchKey, token: string, platform: string, count: number, request: object) {
  const { data, admission, lease, latest, id } = batchKeys(key);
  // Sweep a page of old entries on admission, even if the latest is always live.
  // ZSCAN advances past long-running batches without scanning the whole project.
  const result = await script(`
    if redis.call('GET', KEYS[2]) ~= ARGV[1] or redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
    local page = redis.call('ZSCAN', KEYS[4], redis.call('GET', KEYS[5]) or '0')
    for i = 1, #page[2], 2 do
      local member = page[2][i]
      if redis.call('EXISTS', ARGV[8] .. member) == 0 then redis.call('ZREM', KEYS[4], member) end
    end
    redis.call('SET', KEYS[5], page[1], 'PX', ARGV[6])
    local last = redis.call('ZREVRANGE', KEYS[4], 0, 0, 'WITHSCORES')
    local sequence = (tonumber(last[2]) or 0) + 1
    redis.call('HSET', KEYS[1], 'status', 'running', 'platform', ARGV[2], 'count', ARGV[3], 'request', ARGV[4])
    redis.call('PEXPIRE', KEYS[1], ARGV[6])
    redis.call('SET', KEYS[3], ARGV[1], 'PX', ARGV[5])
    redis.call('ZADD', KEYS[4], sequence, ARGV[7])
    redis.call('PEXPIRE', KEYS[4], ARGV[6])
    redis.call('DEL', KEYS[2])
    return 1
  `, [data, admission, lease, latest, latest + ':cursor'], token, platform, count,
    JSON.stringify(request), LEASE_MS, RECOVERY_TTL_MS, id, projectKey(key) + ':');
  if (result !== 1) throw new BatchUnavailable();
}

export async function takeOver(key: BatchKey, token: string, retryUntil: number) {
  const { data, lease, latest } = batchKeys(key);
  // A delayed retry must not claim a later interruption of the same batch.
  const result = await script(`
    local status = redis.call('HGET', KEYS[1], 'status')
    if not status then return 'expired' end
    if status ~= 'interrupted'
      or redis.call('PEXPIRETIME', KEYS[1]) ~= tonumber(ARGV[2])
      or redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
    for i = 0, tonumber(redis.call('HGET', KEYS[1], 'count')) - 1 do
      local item = redis.call('HGET', KEYS[1], i)
      if item and cjson.decode(item).status == 'failed' then redis.call('HDEL', KEYS[1], i) end
    end
    redis.call('HSET', KEYS[1], 'status', 'running')
    redis.call('HDEL', KEYS[1], 'error')
    redis.call('SET', KEYS[2], ARGV[1], 'PX', ARGV[3])
    redis.call('PEXPIRE', KEYS[1], ARGV[4])
    redis.call('PEXPIRE', KEYS[3], ARGV[4])
    return 1
  `, [data, lease, latest], token, retryUntil, LEASE_MS, RECOVERY_TTL_MS);
  if (result === 'expired') throw new ApiError(404, 'Not found.', 'detail');
  return result === 1;
}

export async function snapshot(key: BatchKey) {
  const { data, lease } = batchKeys(key);
  const [fields, alive, expires] = await redis(client => client.multi()
    .hGetAll(data).exists(lease).pExpireTime(data).execTyped());
  if (!fields.status) return;
  return { fields, alive: Boolean(alive), expires };
}

export async function latestId(project: Project) {
  const [id] = await redis(client => client.zRange(projectKey(project) + ':latest', -1, -1));
  return id;
}

export function removeExpired(key: BatchKey) {
  const { data, latest, id } = batchKeys(key);
  return script(`
    if redis.call('EXISTS', KEYS[1]) == 0 then redis.call('ZREM', KEYS[2], ARGV[1]) end
  `, [data, latest], id);
}

const guard = `
  if redis.call('GET', KEYS[2]) ~= ARGV[1] or redis.call('HGET', KEYS[1], 'status') ~= 'running' then
    return 0
  end
`;

export async function ownsBatch(key: BatchKey, token: string) {
  const { data, lease } = batchKeys(key);
  return await script(guard + 'return 1', [data, lease], token) === 1;
}

// A failed source fetch during recovery must not discard successful previews.
export async function interrupt(key: BatchKey, token: string, error: string) {
  const { data, lease } = batchKeys(key);
  await script(guard + `
    redis.call('HSET', KEYS[1], 'status', 'interrupted', 'error', ARGV[2])
    redis.call('DEL', KEYS[2])
    return 1
  `, [data, lease], token, error);
}

export async function renew(key: BatchKey, token: string) {
  const { data, lease, latest } = batchKeys(key);
  return await script(guard + `
    redis.call('PEXPIRE', KEYS[2], ARGV[2])
    redis.call('PEXPIRE', KEYS[1], ARGV[3])
    redis.call('PEXPIRE', KEYS[3], ARGV[3])
    return 1
  `, [data, lease, latest], token, LEASE_MS, RECOVERY_TTL_MS) === 1;
}

export async function recordItem(key: BatchKey, token: string, index: number, value: string) {
  const { data, lease } = batchKeys(key);
  return await script(guard + `
    redis.call('HSETNX', KEYS[1], ARGV[2], ARGV[3])
    return 1
  `, [data, lease], token, index, value) === 1;
}

// Replace the hash so no request inputs or previews survive a normal finish.
const finish = `
  local platform = redis.call('HGET', KEYS[1], 'platform')
  local count = redis.call('HGET', KEYS[1], 'count')
  redis.call('DEL', KEYS[1], KEYS[2])
  redis.call('HSET', KEYS[1], 'platform', platform, 'count', count, 'status', 'done', 'summary', ARGV[2])
  redis.call('PEXPIRE', KEYS[1], ARGV[3])
  redis.call('PEXPIRE', KEYS[3], ARGV[3], 'GT')
  return 1
`;

export async function complete(key: BatchKey, token: string, summary: object) {
  const { data, lease, latest } = batchKeys(key);
  await script(guard + finish, [data, lease, latest], token, JSON.stringify(summary), TERMINAL_TTL_MS);
}

export async function reconcile(key: BatchKey, saved: boolean) {
  const { data, lease, latest } = batchKeys(key);
  await script(`
    if redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
    local status = redis.call('HGET', KEYS[1], 'status')
    if status ~= 'running' and not (status == 'interrupted' and ARGV[1] == '1') then return 0 end
    if ARGV[1] == '0' then
      redis.call('HSET', KEYS[1], 'status', 'interrupted')
      return 1
    end
  ` + finish, [data, lease, latest], saved ? 1 : 0, JSON.stringify({ status: 'stored' }), TERMINAL_TTL_MS);
}
