import { EventEmitter } from 'node:events';
import * as http from 'node:http';
import * as https from 'node:https';
import { lookup as dnsLookup } from 'node:dns/promises';
import { BrowserlessError, fetchUrlText } from '@/lib/urlFetch';

jest.mock('node:dns/promises', () => ({
  lookup: jest.fn(),
}));

jest.mock('node:http', () => ({
  request: jest.fn(),
}));

jest.mock('node:https', () => ({
  request: jest.fn(),
}));

const dnsMock = dnsLookup as jest.Mock;
const httpMock = http.request as unknown as jest.Mock;
const httpsMock = https.request as unknown as jest.Mock;
const originalEnv = process.env;
const originalFetch = global.fetch;
const fetchMock = jest.fn();
const blockedHost = { name: 'ApiError', status: 400, message: 'URL host is not allowed' };
const blockedResolution = { name: 'ApiError', status: 400, message: 'URL host resolves to a non-public address' };

type MockResponse = {
  statusCode: number;
  headers: Record<string, string>;
  body?: string;
};

function mockResponses(...responses: MockResponse[]) {
  const queue = [...responses];

  const implementation = (
    _url: URL,
    options: http.RequestOptions,
    onResponse: (response: http.IncomingMessage) => void
  ) => {
    const request = new EventEmitter() as EventEmitter & {
      end: () => void;
    };

    request.end = () => {
      const responseData = queue.shift();

      if (!responseData) {
        throw new Error('No mocked HTTP response available');
      }

      const lookup = options.lookup as (
        hostname: string,
        options: { all?: boolean },
        callback: (...args: any[]) => void
      ) => void;

      lookup('example.com', { all: true }, (error: Error | null) => {
        if (error) {
          request.emit('error', error);
          return;
        }
      });

      const response = new EventEmitter() as EventEmitter & {
        statusCode: number;
        headers: http.IncomingHttpHeaders;
      };

      response.statusCode = responseData.statusCode;
      response.headers = responseData.headers;

      onResponse(response as http.IncomingMessage);

      process.nextTick(() => {
        if (responseData.body) {
          response.emit('data', Buffer.from(responseData.body));
        }

        response.emit('end');
      });
    };

    return request;
  };

  httpMock.mockImplementation(implementation);
  httpsMock.mockImplementation(implementation);
}

beforeEach(() => {
  process.env = { ...originalEnv };
  delete process.env.BROWSERLESS_API_KEY;
  delete process.env.BROWSERLESS_BASE;
  global.fetch = fetchMock as typeof fetch;
  fetchMock.mockReset();
  dnsMock.mockReset();
  httpMock.mockReset();
  httpsMock.mockReset();
});

afterEach(() => {
  process.env = originalEnv;
  global.fetch = originalFetch;
});

it.each([
  ['direct', 'https://reader@example.com/page', 'URL credentials are not allowed'],
  ['Browserless', 'https://:demo@example.com/page', 'URL credentials are not allowed'],
  ['direct', 'https://', 'Invalid page URL'],
  ['Browserless', 'https://', 'Invalid page URL'],
])('rejects invalid page URL before a %s request for %s', async (mode, url, message) => {
  if (mode === 'Browserless') {
    process.env.BROWSERLESS_API_KEY = 'test-renderer-key';
    process.env.BROWSERLESS_BASE = 'http://renderer:3000';
  }

  const result = fetchUrlText(url);
  await expect(result).rejects.toThrow(BrowserlessError);
  await expect(result).rejects.toHaveProperty('message', message);
  expect(dnsMock).not.toHaveBeenCalled();
  expect(httpMock).not.toHaveBeenCalled();
  expect(httpsMock).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

describe('fetchUrlText direct-fetch SSRF protection', () => {
  it.each([
    'http://127.0.0.1',
    'http://10.0.0.1',
    'http://172.16.0.1',
    'http://192.168.1.1',
    'http://169.254.169.254',
    'http://100.64.0.1',
    'http://224.0.0.1',
    'http://240.0.0.1',
    'http://[::]',
    'http://[::1]',
    'http://[fc00::1]',
    'http://[fe80::1]',
    'http://[ff02::1]',
  ])('rejects private or reserved IP literal: %s', async (url) => {
    await expect(fetchUrlText(url)).rejects.toMatchObject(blockedHost);
    expect(dnsMock).not.toHaveBeenCalled();
    expect(httpMock).not.toHaveBeenCalled();
    expect(httpsMock).not.toHaveBeenCalled();
  });

  it('rejects a public-looking hostname resolving to a private IPv4 address', async () => {
    dnsMock.mockResolvedValue([
      { address: '10.0.0.8', family: 4 },
    ]);

    await expect(
      fetchUrlText('https://example.com/page')
    ).rejects.toMatchObject(blockedResolution);

    expect(httpMock).not.toHaveBeenCalled();
    expect(httpsMock).not.toHaveBeenCalled();
  });

  it('rejects a hostname when any DNS result is private', async () => {
    dnsMock.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '192.168.1.10', family: 4 },
    ]);

    await expect(
      fetchUrlText('https://example.com/page')
    ).rejects.toMatchObject(blockedResolution);

    expect(httpsMock).not.toHaveBeenCalled();
  });

  it.each(['lookup failure', 'empty result'])('reports DNS %s as a fetch error', async (reason) => {
    if (reason === 'lookup failure') {
      dnsMock.mockRejectedValue(new Error('DNS unavailable'));
    } else {
      dnsMock.mockResolvedValue([]);
    }
    await expect(fetchUrlText('https://example.com/page')).rejects.toThrow(BrowserlessError);
    expect(httpsMock).not.toHaveBeenCalled();
  });

  it('uses the validated DNS address for the actual HTTPS connection', async () => {
    dnsMock.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ]);

    let pinnedAddresses: unknown;

    httpsMock.mockImplementation(
      (_url: URL, options: http.RequestOptions, onResponse: Function) => {
        const lookup = options.lookup as Function;

        lookup(
          'example.com',
          { all: true },
          (error: Error | null, addresses: unknown) => {
            if (error) throw error;
            pinnedAddresses = addresses;
          }
        );

        const request = new EventEmitter() as EventEmitter & {
          end: () => void;
        };

        request.end = () => {
          const response = new EventEmitter() as EventEmitter & {
            statusCode: number;
            headers: http.IncomingHttpHeaders;
          };

          response.statusCode = 200;
          response.headers = { 'content-type': 'text/html' };

          onResponse(response);

          process.nextTick(() => {
            response.emit('data', Buffer.from('<html><body>Public page</body></html>'));
            response.emit('end');
          });
        };

        return request;
      }
    );

    await expect(
      fetchUrlText('https://example.com/page')
    ).resolves.toContain('Public page');

    expect(pinnedAddresses).toEqual([
      { address: '93.184.216.34', family: 4 },
    ]);
  });

  it('rejects a redirect from a public page to localhost before making another request', async () => {
    dnsMock.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ]);

    mockResponses({
      statusCode: 302,
      headers: {
        location: 'http://127.0.0.1/admin',
      },
    });

    await expect(
      fetchUrlText('https://example.com/redirect')
    ).rejects.toMatchObject(blockedHost);

    expect(httpsMock).toHaveBeenCalledTimes(1);
    expect(httpMock).not.toHaveBeenCalled();
    expect(dnsMock).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, 'http://renderer:3000'])('fetches public HTML directly without a key (base %s)', async (base) => {
    if (base) process.env.BROWSERLESS_BASE = base;
    dnsMock.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ]);

    mockResponses({
      statusCode: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
      },
      body: '<html><body>Product page content</body></html>',
    });

    await expect(
      fetchUrlText('https://example.com/product')
    ).resolves.toContain('Product page content');

    expect(dnsMock).toHaveBeenCalledTimes(1);
    expect(httpsMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('additional hostname and redirect protection', () => {
  it.each([
    'http://metadata.google.internal',
    'http://service.internal',
    'http://printer.lan',
    'http://server.localdomain',
  ])('rejects internal hostname: %s', async (url) => {
    await expect(fetchUrlText(url)).rejects.toMatchObject(blockedHost);
    expect(dnsMock).not.toHaveBeenCalled();
    expect(httpMock).not.toHaveBeenCalled();
    expect(httpsMock).not.toHaveBeenCalled();
  });

  it.each([
    'fc00::1',
    'fe80::1',
    '::1',
    'ff02::1',
  ])('rejects DNS resolving to private IPv6 address: %s', async (address) => {
    dnsMock.mockResolvedValue([
      { address, family: 6 },
    ]);

    await expect(
      fetchUrlText('https://example.com/page')
    ).rejects.toMatchObject(blockedResolution);

    expect(httpsMock).not.toHaveBeenCalled();
  });

  it('re-resolves and rejects a redirect hostname resolving to a private address', async () => {
    dnsMock
      .mockResolvedValueOnce([
        { address: '93.184.216.34', family: 4 },
      ])
      .mockResolvedValueOnce([
        { address: '192.168.1.20', family: 4 },
      ]);

    mockResponses({
      statusCode: 302,
      headers: {
        location: 'https://redirected-example.com/page',
      },
    });

    await expect(
      fetchUrlText('https://example.com/redirect')
    ).rejects.toMatchObject(blockedResolution);

    expect(dnsMock).toHaveBeenCalledTimes(2);
    expect(httpsMock).toHaveBeenCalledTimes(1);
  });

  it('allows a redirect to another public hostname after validating its DNS', async () => {
    dnsMock
      .mockResolvedValueOnce([
        { address: '93.184.216.34', family: 4 },
      ])
      .mockResolvedValueOnce([
        { address: '1.1.1.1', family: 4 },
      ]);

    mockResponses(
      {
        statusCode: 302,
        headers: {
          location: 'https://another-example.com/final',
        },
      },
      {
        statusCode: 200,
        headers: {
          'content-type': 'text/html',
        },
        body: '<html><body>Redirected public page</body></html>',
      }
    );

    await expect(
      fetchUrlText('https://example.com/redirect')
    ).resolves.toContain('Redirected public page');

    expect(dnsMock).toHaveBeenCalledTimes(2);
    expect(httpsMock).toHaveBeenCalledTimes(2);
  });
});

describe('fetchUrlText with Browserless', () => {
  const base = 'http://renderer:3000';
  const key = 'test-renderer-key';
  const startUrl = 'https://example.com/page';
  const endUrl = 'https://landing.example.com/product';
  const publicAddress = { address: '93.184.216.34', family: 4 };
  const endHeaders = {
    'X-Response-URL': endUrl,
    'X-Response-IP': publicAddress.address,
  };

  function mockPage(headers: HeadersInit) {
    fetchMock.mockResolvedValue(new Response('<p>Rendered page</p>', { headers }));
  }

  beforeEach(() => {
    process.env.BROWSERLESS_API_KEY = key;
    process.env.BROWSERLESS_BASE = base;
    dnsMock.mockResolvedValue([publicAddress]);
  });

  it.each<[string | undefined, string]>([
    [undefined, 'BROWSERLESS_BASE is required when BROWSERLESS_API_KEY is set'],
    ['not a URL', 'BROWSERLESS_BASE must be a valid HTTP or HTTPS URL'],
    ['ftp://renderer', 'BROWSERLESS_BASE must be a valid HTTP or HTTPS URL'],
    ['http://reader@renderer:3000', 'BROWSERLESS_BASE must not contain credentials'],
    ['https://browserless.io', 'BROWSERLESS_BASE must point to a self-hosted Browserless instance'],
    ['https://chrome.browserless.io', 'BROWSERLESS_BASE must point to a self-hosted Browserless instance'],
  ])('rejects an unusable renderer base before DNS or HTTP (base %s)', async (invalidBase, message) => {
    if (invalidBase === undefined) {
      delete process.env.BROWSERLESS_BASE;
    } else {
      process.env.BROWSERLESS_BASE = invalidBase;
    }

    const result = fetchUrlText(startUrl);
    await expect(result).rejects.toThrow(BrowserlessError);
    await expect(result).rejects.toHaveProperty('message', message);
    expect(dnsMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(httpMock).not.toHaveBeenCalled();
    expect(httpsMock).not.toHaveBeenCalled();
  });

  it.each(['2606:4700:4700::1111', '[2606:4700:4700::1111]'])(
    'uses Bearer at the configured endpoint and accepts a public final IPv6 address %s',
    async (reportedIp) => {
      dnsMock.mockResolvedValueOnce([publicAddress]).mockResolvedValueOnce([
        { address: '2606:4700:4700::1111', family: 6 },
      ]);
      mockPage({ ...endHeaders, 'X-Response-IP': reportedIp });

      await expect(fetchUrlText(startUrl)).resolves.toBe('Rendered page');
      expect(dnsMock.mock.calls.map(([host]) => host)).toEqual(['example.com', 'landing.example.com']);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [endpoint, request] = fetchMock.mock.calls[0];
      expect(String(endpoint)).toBe(base + '/content');
      expect(new Headers(request.headers).get('Authorization')).toBe('Bearer ' + key);
      expect(request.method).toBe('POST');
      expect(request.redirect).toBe('manual');
      expect(JSON.parse(request.body)).toMatchObject({ url: startUrl });
      expect(request.body).not.toContain(key);
    }
  );

  it.each([307, 308])('treats a %s from the Browserless endpoint as a fetch failure', async (status) => {
    fetchMock.mockResolvedValue(new Response(null, {
      status,
      headers: { Location: 'https://other.example.com/content' },
    }));

    await expect(fetchUrlText(startUrl)).rejects.toMatchObject({
      name: 'BrowserlessError',
      message: `Browserless fetch failed: status=${status}`,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a blocked starting address before submitting the page', async () => {
    dnsMock.mockResolvedValue([{ address: '10.0.0.1', family: 4 }]);
    await expect(fetchUrlText(startUrl)).rejects.toMatchObject(blockedResolution);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a reported final URL whose DNS result is blocked', async () => {
    dnsMock.mockResolvedValueOnce([publicAddress]).mockResolvedValueOnce([
      { address: '192.168.0.2', family: 4 },
    ]);
    mockPage(endHeaders);
    await expect(fetchUrlText(startUrl)).rejects.toMatchObject(blockedResolution);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['127.0.0.1', '::1', '[::1]'])('rejects a blocked reported final IP %s', async (ip) => {
    mockPage({ ...endHeaders, 'X-Response-IP': ip });
    await expect(fetchUrlText(startUrl)).rejects.toMatchObject(blockedHost);
  });

  it('rejects a blocked reported IP before looking up the final hostname', async () => {
    dnsMock.mockResolvedValueOnce([publicAddress]).mockRejectedValueOnce(new Error('DNS unavailable'));
    mockPage({ ...endHeaders, 'X-Response-IP': '10.0.0.1' });

    await expect(fetchUrlText(startUrl)).rejects.toMatchObject(blockedHost);
    expect(dnsMock.mock.calls.map(([host]) => host)).toEqual(['example.com']);
  });

  it.each<[string, string | null, string]>([
    ['X-Response-URL', null, 'Browserless did not report the final URL and IP address'],
    ['X-Response-IP', null, 'Browserless did not report the final URL and IP address'],
    ['X-Response-URL', 'not a URL', 'Invalid page URL'],
    ['X-Response-IP', 'not an IP', 'Browserless reported an invalid final IP address'],
  ])('reports invalid final metadata (%s = %s) as a fetch error', async (header, value, message) => {
    const headers = new Headers(endHeaders);
    if (value === null) headers.delete(header);
    else headers.set(header, value);
    mockPage(headers);
    const result = fetchUrlText(startUrl);
    await expect(result).rejects.toThrow(BrowserlessError);
    await expect(result).rejects.toHaveProperty('message', message);
  });
});
