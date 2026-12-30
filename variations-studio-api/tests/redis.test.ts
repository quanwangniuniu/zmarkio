import { createClient, TimeoutReadError } from '@redis/client';
import { withStudioRedis } from '@/lib/redis';

jest.mock('@redis/client', () => ({ ...jest.requireActual('@redis/client'), createClient: jest.fn() }));

describe('Studio Redis connection', () => {
  const create = jest.mocked(createClient);
  const connection = () => withStudioRedis(async (client) => client);

  beforeEach(() => {
    jest.replaceProperty(process, 'env', { ...process.env });
    delete process.env.STUDIO_REDIS_URL;
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'studioRedis');
    create.mockReset();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  function mockClient() {
    const client = { isOpen: false, on: jest.fn(), connect: jest.fn(), destroy: jest.fn() };
    client.connect.mockImplementation(async () => { client.isOpen = true; });
    client.destroy.mockImplementation(() => { client.isOpen = false; });
    create.mockReturnValueOnce(client as unknown as ReturnType<typeof createClient>);
    return client;
  }

  it.each([
    [undefined, 'redis://redis:6379/2'],
    ['   ', 'redis://redis:6379/2'],
    [' redis://cache:6380/3 ', 'redis://cache:6380/3'],
  ])('uses the configured endpoint for %p', async (url, expected) => {
    if (url !== undefined) process.env.STUDIO_REDIS_URL = url;
    mockClient();
    await connection();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ url: expected }));
  });

  it('shares the first connection across routes and reconnects after disconnect', async () => {
    const first = mockClient();
    const opening = connection();
    await jest.isolateModulesAsync(async () => {
      const route = jest.requireActual<typeof import('@/lib/redis')>('@/lib/redis');
      expect(await route.withStudioRedis(async (client) => client)).toBe(first);
    });
    expect(await opening).toBe(first);
    expect(first.connect).toHaveBeenCalledTimes(1);
    first.isOpen = false;
    const next = mockClient();
    expect(await connection()).toBe(next);
  });

  it('allows a new connection after an unanswered handshake', async () => {
    jest.useFakeTimers();
    const first = mockClient();
    first.connect.mockImplementation(() => new Promise((_, reject) => {
      first.isOpen = true;
      first.destroy.mockImplementation(() => {
        first.isOpen = false;
        reject(new Error('Handshake aborted'));
      });
    }));
    const opening = connection();
    jest.runOnlyPendingTimers();
    await expect(opening).rejects.toThrow('Handshake aborted');
    const next = mockClient();
    expect(await connection()).toBe(next);
  });

  it('discards a stalled connection without replaying the command', async () => {
    const first = mockClient();
    const operation = jest.fn().mockRejectedValue(new TimeoutReadError(3000));
    await expect(withStudioRedis(operation)).rejects.toBeInstanceOf(TimeoutReadError);
    expect(first.destroy).toHaveBeenCalledTimes(1);
    const next = mockClient();
    expect(await connection()).toBe(next);
    expect(operation).toHaveBeenCalledTimes(1);
  });
});
