import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import toast from 'react-hot-toast';
import VariationsStudioPage from '@/app/(project)/variations-studio/page';
import api from '@/lib/api';
import type { GenerateVariationRequest, StudioPlatformSpec } from '@/types/adCopyVariation';

let mockStudioSearch = '';
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(mockStudioSearch),
}));

jest.mock('@/components/auth/ProtectedRoute', () => ({
  ProtectedRoute: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock('@/components/dashboard/DashboardLayout', () => ({
  __esModule: true,
  default: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock('@/lib/buildUrl', () => ({ useBuildUrl: () => (path: string) => path }));
let mockProjectId = 1;
jest.mock('@/lib/projectStore', () => ({
  useProjectStore: (select: (state: { activeProject: { id: number }; hasHydrated: boolean }) => unknown) =>
    select({ activeProject: { id: mockProjectId }, hasHydrated: true }),
}));
jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: Object.assign(jest.fn(), { error: jest.fn(), success: jest.fn() }),
}));

const platformsUrl = '/api/ad_copy_variation/platforms/';
const draftsUrl = '/api/ad_copy_variation/variations/';
const platforms: StudioPlatformSpec[] = [
  {
    id: 'meta', display_name: 'Meta', supports_copy_writes: true,
    fields: ['Hook', 'Headline', 'Description', 'CTA'].map(label => ({
      key: label.toLowerCase(), label, required: true, type: 'string', limits: {},
    })),
    cta: { kind: 'enum', field: 'cta', values: ['SHOP_NOW', 'LEARN_MORE'] },
  },
  {
    id: 'text_only', display_name: 'Text only', supports_copy_writes: true,
    fields: [
      { key: 'main_line', label: 'Main line', type: 'string', required: true, limits: {} },
      { key: 'tagline', label: 'Tagline', type: 'string', required: false, limits: {} },
    ],
    cta: { kind: 'none' },
  },
];
const metaCopy = { hook: 'Saved hook', headline: 'Saved headline', description: 'Saved description', cta: 'SHOP_NOW' };
const metaDraft = {
  id: 7, slug: 'saved-headline', platform: 'meta', status: 'draft', source_mode: 'custom',
  batch_id: 'batch-1', ...metaCopy, fields: metaCopy,
};
const ctaWarning = { field: 'cta', rule: 'cta_fallback', replacement: 'SHOP_NOW' } as const;
const warnedDraft = { ...metaDraft, validation_warning: ctaWarning };
const warningText = 'Studio replaced an unsupported CTA with SHOP_NOW during generation.';
const textDraft = {
  id: 8, slug: 'saved-main-line', platform: 'text_only', status: 'draft', source_mode: 'custom',
  batch_id: 'batch-2', hook: '', headline: '', description: '', cta: '',
  fields: { main_line: 'Saved main line', tagline: 'Saved tagline' },
};

const failedBatch = {
  count_requested: 2, count_succeeded: 0, count_failed: 2,
  results: [], failed_indices: [0, 1],
};
const runningBatch = {
  status: 'running', count_requested: 3, count_completed: 2, results: [],
  items: [
    null,
    { status: 'failed', error: 'No copy returned' },
    { status: 'preview', fields: { ...metaCopy, headline: 'Third preview' }, validation_warning: ctaWarning },
  ],
};
const headlineFailure = {
  index: 1, violations: [{ field: 'headline', rule: 'max_chars', actual: 43, limit: 40 }],
};

type BatchResult = Omit<typeof failedBatch, 'results'> & {
  results: (Omit<typeof metaDraft, 'fields'> & { fields: Record<string, string> })[];
  field_failures?: unknown[];
  error?: string;
};

function acceptBatch(body: unknown, batch: BatchResult) {
  const { batch_id, platform } = body as { batch_id: string; platform: string };
  expect(batch_id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
  jest.mocked(api.get).mockImplementationOnce(async (url, config) => {
    expect(url).toBe(`${draftsUrl}batch/${batch_id}/status/`);
    expect(config?.params).toEqual({ project_id: 1 });
    return { data: {
      ...batch, batch_id, platform, count_completed: batch.count_requested,
      status: batch.count_succeeded ? 'completed' : 'failed',
      results: batch.results.map(row => ({ ...row, batch_id })),
    } };
  });
  return { status: 202, data: { batch_id } };
}

function acceptDraft(body: unknown, draft: BatchResult['results'][number]) {
  return acceptBatch(body, {
    count_requested: 1, count_succeeded: 1, count_failed: 0, results: [draft], failed_indices: [],
  });
}

async function generate(batch: BatchResult) {
  jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    if (url !== '/api/ad_copy_variation/variations/generate/') throw new Error(`Unexpected POST ${url}`);
    return acceptBatch(body, batch);
  });

  const { container } = render(<VariationsStudioPage />);
  fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '2' } });
  const button = screen.getByRole('button', { name: 'Generate 2 variations' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await screen.findByRole('button', { name: 'Generate 2 variations' });
  return container;
}

beforeEach(() => {
  mockProjectId = 1;
  jest.spyOn(api, 'get').mockImplementation(async url => {
    if (url === platformsUrl) return { data: { platforms } };
    if (url === '/api/meta_ads/creatives/creative-a/') return { data: { id: 42, title: 'Creative A' } };
    throw new Error(`Unexpected GET ${url}`);
  });
});

afterEach(() => {
  mockStudioSearch = '';
  jest.useRealTimers();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it('keeps out-of-order previews read-only until saved drafts replace them', async () => {
  jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    if (url !== `${draftsUrl}generate/`) throw new Error(`Unexpected POST ${url}`);
    const { batch_id, platform } = body as GenerateVariationRequest;
    jest.mocked(api.get).mockResolvedValueOnce({ data: { ...runningBatch, batch_id, platform } });
    return acceptBatch(body, {
      count_requested: 3, count_succeeded: 1, count_failed: 2, failed_indices: [0, 1], results: [warnedDraft],
    });
  });
  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Headline' });
  fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '3' } });
  jest.useFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: 'Generate 3 variations' }));

  expect(await screen.findByText(/2 of 3 completed/)).toBeVisible();
  const [failure, preview] = screen.getAllByRole('article');
  expect(failure).toHaveTextContent(/Variation 2.*No copy returned/);
  expect(preview).toHaveTextContent(/Variation 3.*Preview.*Third preview/);
  expect(within(preview).getByText(warningText)).toBeVisible();
  expect(screen.queryByRole('button', { name: /Edit variation|Review selected/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

  await act(async () => { jest.advanceTimersByTime(2000); });
  expect(screen.getByText('Saved headline')).toBeVisible();
  expect(screen.queryByText('Third preview')).not.toBeInTheDocument();
  expect(screen.queryByText(/2 of 3 completed/)).not.toBeInTheDocument();
  expect(screen.getByText(warningText)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Edit variation 1' })).toBeEnabled();
  expect(screen.getByRole('checkbox', { name: 'Select variation 1 for review' })).toBeEnabled();
});

it.each(['timeout', 'invalid receipt', 502, 504])('reuses the ID after %s and gives Generate more a fresh ID', async failure => {
  const attempts: GenerateVariationRequest[] = [];
  jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    if (url !== `${draftsUrl}generate/`) throw new Error(`Unexpected POST ${url}`);
    attempts.push(body as GenerateVariationRequest);
    if (attempts.length === 1) {
      if (failure === 'invalid receipt') return { status: 202, data: {} };
      if (typeof failure === 'number') throw { isAxiosError: true, response: { status: failure } };
      return Promise.reject({ isAxiosError: true, code: 'ECONNABORTED' });
    }
    return acceptDraft(body, { ...metaDraft, id: attempts.length });
  });
  render(<VariationsStudioPage />);
  const headline = await screen.findByRole('textbox', { name: 'Headline' });
  fireEvent.change(headline, { target: { value: 'Original' } });
  fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate 1 variation' }));
  const retry = await screen.findByRole('button', { name: 'Retry submission' });
  fireEvent.change(headline, { target: { value: 'Changed' } });
  fireEvent.click(retry);
  await screen.findByRole('article');
  expect(attempts[0].base_copy).toEqual({ headline: 'Original' });
  expect(attempts[1]).toEqual(attempts[0]);

  fireEvent.click(screen.getByRole('button', { name: 'Generate 1 more' }));
  await screen.findByRole('button', { name: 'Edit variation 2' });
  expect(attempts).toHaveLength(3);
  expect(attempts[2].batch_id).not.toBe(attempts[0].batch_id);
  expect(attempts[2].base_copy).toEqual({ headline: 'Changed' });
});

it.each(['platform', 'source'])('keeps the original submission when the %s changes before retry', async change => {
  const post = jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    return acceptDraft(body, metaDraft);
  });
  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Headline' });
  post.mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce({ isAxiosError: true, code: 'ECONNABORTED' });
  fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate 1 variation' }));
  await screen.findByRole('button', { name: 'Retry submission' });
  if (change === 'platform') {
    fireEvent.change(screen.getByLabelText('Platform'), { target: { value: 'text_only' } });
  } else {
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'External URL' }));
    const source = within(screen.getByRole('tabpanel', { name: 'External URL' }));
    fireEvent.change(source.getByRole('textbox'), { target: { value: 'https://example.com/ad' } });
  }
  expect(screen.getByRole('button', { name: 'Retry submission' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Generate 1 variation' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry submission' }));
  await screen.findByText('Saved headline');
  const attempts = post.mock.calls.filter(([url]) => url === `${draftsUrl}generate/`);
  expect(attempts).toHaveLength(2);
  expect(attempts[1][1]).toEqual(attempts[0][1]);
  expect(attempts[1][1]).toMatchObject({ platform: 'meta' });
});

it('allows a new submission after a 400 without offering a retry', async () => {
  jest.spyOn(api, 'post').mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce({
    isAxiosError: true, response: { status: 400, data: { error: 'Invalid source' } },
  });
  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Headline' });
  const generate = screen.getByRole('button', { name: 'Generate 10 variations' });
  fireEvent.click(generate);
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Invalid source'));
  expect(screen.queryByRole('button', { name: 'Retry submission' })).not.toBeInTheDocument();
  expect(generate).toBeEnabled();
});

it('stops polling and allows a new submission when the status GET returns 404', async () => {
  const post = jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url.endsWith('/initialize/')) return { data: {} };
    return { status: 202, data: { batch_id: (body as GenerateVariationRequest).batch_id } };
  });
  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Headline' });
  const generate = screen.getByRole('button', { name: 'Generate 10 variations' });
  jest.mocked(api.get).mockRejectedValueOnce({ isAxiosError: true, response: { status: 404 } });
  jest.useFakeTimers();
  await act(async () => { fireEvent.click(generate); });
  expect(toast.error).toHaveBeenCalledWith('This batch is no longer available.');
  expect(generate).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Retry submission' })).not.toBeInTheDocument();
  await act(async () => { jest.advanceTimersByTime(2000); });
  expect(jest.mocked(api.get).mock.calls.filter(([url]) => url.endsWith('/status/'))).toHaveLength(1);
  expect(post.mock.calls.filter(([url]) => url.endsWith('/generate/'))).toHaveLength(1);
});

it.each([
  { status: 'completed', error: { message: 'Offline' } },
  { status: 'failed', error: { response: { status: 503 } } },
])('varies reconnect and polling delays and stops when $status', async ({ status, error }) => {
  const post = jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    const { batch_id, platform } = body as GenerateVariationRequest;
    jest.mocked(api.get)
      .mockRejectedValueOnce({ isAxiosError: true, ...error })
      .mockResolvedValueOnce({ data: {
        batch_id, platform, status: 'running', count_requested: 1, count_completed: 0, items: [null],
      } });
    if (status === 'failed') return acceptBatch(body, {
      count_requested: 1, count_succeeded: 0, count_failed: 1, failed_indices: [0], results: [], error: 'Fetch failed',
    });
    return acceptDraft(body, metaDraft);
  });
  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Headline' });
  fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '1' } });
  const polls = () => jest.mocked(api.get).mock.calls.map(([url]) => url).filter(url => url.endsWith('/status/'));
  const advance = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
  jest.useFakeTimers();
  const random = jest.spyOn(Math, 'random').mockReturnValue(0);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate 1 variation' })); });
  expect(screen.getByText(/Connection interrupted/)).toBeVisible();
  random.mockReturnValue(0.9999);
  await advance(1199);
  expect(polls()).toHaveLength(1);
  await advance(1);
  expect(polls()).toHaveLength(2);
  await advance(1799);
  expect(polls()).toHaveLength(2);
  await advance(1);
  expect(screen.getByText(status === 'failed' ? 'Fetch failed' : 'Saved headline')).toBeVisible();
  await advance(2000);
  const [url] = polls();
  expect(polls()).toEqual([url, url, url]);
  expect(post.mock.calls.filter(([url]) => url.endsWith('/generate/'))).toHaveLength(1);
});

it.each(['clear', 'source', 'project', 'unmount'])('ignores a late response after %s', async action => {
  let finish!: () => void;
  let signal: AbortSignal | undefined;
  jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    const { batch_id, platform } = body as GenerateVariationRequest;
    jest.mocked(api.get).mockImplementationOnce((_, config) => {
      signal = config?.signal as AbortSignal;
      return new Promise(resolve => {
        finish = () => resolve({ data: {
          ...failedBatch, batch_id, platform, status: 'failed', count_completed: 2, error: 'Late batch',
        } });
      });
    });
    return { status: 202, data: { batch_id } };
  });
  const view = render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Headline' });
  fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate 2 variations' }));
  await waitFor(() => expect(signal?.aborted).toBe(false));
  if (action === 'clear') fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
  if (action === 'source') fireEvent.mouseDown(screen.getByRole('tab', { name: 'External URL' }));
  if (action === 'project') {
    mockProjectId = 2;
    view.rerender(<VariationsStudioPage />);
  }
  if (action === 'unmount') view.unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => finish());
  expect(toast.error).not.toHaveBeenCalled();
  expect(screen.queryByText('Late batch')).not.toBeInTheDocument();
});

it('keeps the loaded creative and its poll when the sidebar removes the query parameter', async () => {
  mockStudioSearch = 'creative=creative-a';
  const get = jest.mocked(api.get);
  jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    const { batch_id, platform } = body as GenerateVariationRequest;
    get.mockResolvedValueOnce({ data: { ...runningBatch, batch_id, platform } });
    return acceptBatch(body, {
      count_requested: 3, count_succeeded: 1, count_failed: 2, failed_indices: [0, 1],
      results: [{ ...metaDraft, source_mode: 'existing' }],
    });
  });
  const view = render(<VariationsStudioPage />);
  await screen.findByText('Creative A');
  fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '3' } });
  jest.useFakeTimers();
  fireEvent.click(screen.getByRole('button', { name: 'Generate 3 variations' }));
  await screen.findByText('Third preview');
  expect(api.post).toHaveBeenCalledWith(`${draftsUrl}generate/`, expect.objectContaining({
    project_id: 1, source_mode: 'existing', creative_id: 42,
  }), expect.anything());
  const signal = get.mock.calls.at(-1)![1]?.signal;
  mockStudioSearch = '';
  view.rerender(<VariationsStudioPage />);
  expect(screen.getByText('Creative A')).toBeVisible();
  expect(screen.getByText('Third preview')).toBeVisible();
  expect(signal?.aborted).toBe(false);
  await screen.findByText('Saved headline', {}, { timeout: 3000 });
  expect(get.mock.calls.at(-1)![1]?.signal).toBe(signal);
});

it('shows the recorded replacement only on the affected draft even when all items succeeded', async () => {
  const edited = { ...metaCopy, cta: 'LEARN_MORE' };
  const patch = jest.spyOn(api, 'patch').mockResolvedValue({ data: { ...warnedDraft, fields: edited } });
  await generate({
    count_requested: 2, count_succeeded: 2, count_failed: 0, failed_indices: [],
    results: [{ ...metaDraft, id: 6, slug: 'direct' }, warnedDraft],
  });

  const [direct, replaced] = await screen.findAllByRole('article');
  expect(direct).toHaveTextContent('SHOP_NOW');
  expect(direct).not.toHaveTextContent(warningText);
  const card = within(replaced);
  expect(card.getByText('SHOP_NOW').parentElement).toHaveTextContent(warningText);
  expect(screen.queryByText(/was not saved|0 failed/)).not.toBeInTheDocument();

  fireEvent.click(card.getByRole('button', { name: 'Edit variation 2' }));
  fireEvent.change(card.getByRole('textbox', { name: 'CTA' }), { target: { value: edited.cta } });
  fireEvent.click(card.getByRole('button', { name: 'Update' }));
  expect(await card.findByText('LEARN_MORE')).toBeVisible();
  expect(card.getByText(warningText)).toBeVisible();
  expect(patch).toHaveBeenCalledWith(`${draftsUrl}${warnedDraft.slug}/`, { fields: edited });
});

it('shows the recorded fallback under the TikTok CTA when reopening an AI draft', async () => {
  const tiktok: StudioPlatformSpec = {
    id: 'tiktok', display_name: 'TikTok', supports_copy_writes: true,
    fields: [
      { key: 'ad_text', label: 'Ad text', required: true, type: 'string', limits: {} },
      { key: 'call_to_action', label: 'Call to action', required: true, type: 'string', limits: {} },
    ],
    cta: { kind: 'enum', field: 'call_to_action', values: ['LEARN_MORE'] },
  };
  const row = {
    ...textDraft, platform: 'tiktok', fields: { ad_text: 'Offer', call_to_action: 'LEARN_MORE' },
    validation_warning: { field: 'call_to_action', rule: 'cta_fallback', replacement: 'LEARN_MORE' },
  };
  jest.spyOn(api, 'post').mockResolvedValue({ data: {} });
  jest.mocked(api.get).mockResolvedValueOnce({ data: { platforms: [tiktok] } })
    .mockResolvedValueOnce({ data: { results: [row], count: 1 } });
  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Ad text' });
  fireEvent.click(screen.getByRole('button', { name: 'AI Drafts' }));

  expect((await screen.findByText('Call to action:')).parentElement)
    .toHaveTextContent('Studio replaced an unsupported CTA with LEARN_MORE during generation.');
  expect(screen.getByText('Ad text:').parentElement).not.toHaveTextContent('unsupported CTA');
});

it('shows the original failed item number beside a saved card on partial success', async () => {
  const container = await generate({
    ...failedBatch, count_succeeded: 1, count_failed: 1, failed_indices: [1],
    results: [warnedDraft],
    field_failures: [headlineFailure],
  });

  expect(screen.getByRole('article')).toHaveTextContent('Saved headline');
  expect(screen.getByRole('article')).toHaveTextContent(warningText);
  expect(container).toHaveTextContent('1 of 2 succeeded. 1 failed. Click “Generate 2 more” to retry.');
  expect(container).toHaveTextContent(/Item 2 in this batch was not saved.*headline: 43 characters \(maximum 40\)/i);
});

it('shows each failed item and both hook limits on a failed batch without cards', async () => {
  await generate({
    ...failedBatch,
    field_failures: [{
      index: 0,
      violations: [
        { field: 'hook', rule: 'max_words', actual: 11, limit: 10 },
        { field: 'hook', rule: 'max_chars', actual: 54, limit: 50 },
      ],
    }, headlineFailure],
  });

  const first = screen.getByText('Item 1 in this batch was not saved').closest('li');
  expect(first).toHaveTextContent('hook: 11 words (maximum 10)');
  expect(first).toHaveTextContent('hook: 54 characters (maximum 50)');
  expect(screen.getByText('Item 2 in this batch was not saved').closest('li')).toHaveTextContent('headline: 43 characters (maximum 40)');
  expect(screen.queryByRole('article')).not.toBeInTheDocument();
  expect(screen.queryByText(/more” to retry/)).not.toBeInTheDocument();
});

it('shows the provider error alongside a field failure on a failed batch', async () => {
  const container = await generate({
    ...failedBatch, error: 'Ollama disconnected', field_failures: [headlineFailure],
  });

  expect(screen.getByText('Ollama disconnected')).toBeInTheDocument();
  expect(container).toHaveTextContent(/Item 2 in this batch was not saved.*headline: 43 characters \(maximum 40\)/i);
});

it('shows the readable details for an item with an unfamiliar rule', async () => {
  await generate({
    ...failedBatch,
    field_failures: [{
      ...headlineFailure,
      violations: [
        ...headlineFailure.violations,
        null,
        { field: 'headline', rule: 'max_bytes', actual: 84, limit: 80 },
      ],
    }],
  });

  const item = screen.getByText('Item 2 in this batch was not saved').closest('li');
  expect(item).toHaveTextContent('headline: 43 characters (maximum 40)');
  expect(item).toHaveTextContent('headline: 84 (maximum 80)');
});

it('shows only the provider error when Ollama reports a failure', async () => {
  const error = 'Ollama disconnected';
  const container = await generate({ ...failedBatch, error });

  expect(screen.getByText(error)).toBeInTheDocument();
  expect(toast.error).toHaveBeenCalledWith(error);
  expect(container).not.toHaveTextContent('0 of 2 succeeded');
  expect(container).not.toHaveTextContent(/Item \d+ in this batch/i);
});

it('shows the counts and retry hint when there are no failure details', async () => {
  const container = await generate(failedBatch);

  expect(container).toHaveTextContent('0 of 2 succeeded. 2 failed. Click “Generate 2 more” to retry.');
  expect(container).not.toHaveTextContent(/Item \d+ in this batch/i);
});

it('shows a URL fetch failure from the accepted batch without offering a retry', async () => {
  const error = 'Browserless fetch failed';
  const url = 'https://example.com/ad';
  const post = jest.spyOn(api, 'post').mockImplementation(async (path, body) => {
    if (path === '/api/ad_copy_variation/initialize/') return { data: {} };
    return acceptBatch(body, { ...failedBatch, error });
  });
  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Headline' });
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'External URL' }));
  const source = within(screen.getByRole('tabpanel', { name: 'External URL' }));
  fireEvent.change(source.getByRole('textbox'), { target: { value: url } });
  fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate 2 variations' }));

  expect(await screen.findByText(error)).toBeVisible();
  expect(toast.error).toHaveBeenCalledWith(error);
  expect(post).toHaveBeenCalledWith(`${draftsUrl}generate/`, expect.objectContaining({
    source_mode: 'external_url', url, count: 2,
  }), expect.anything());
  const { batch_id } = post.mock.calls.at(-1)![1] as GenerateVariationRequest;
  expect(jest.mocked(api.get).mock.calls.filter(([url]) => url === `${draftsUrl}batch/${batch_id}/status/`)).toHaveLength(1);
  expect(screen.queryByText(/0 of 2 succeeded|Item \d+ in this batch/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry submission' })).not.toBeInTheDocument();
  expect(screen.queryByRole('article')).not.toBeInTheDocument();
});

it('disables generation and explains why drafts are unavailable when platform discovery fails', async () => {
  jest.mocked(api.get).mockRejectedValueOnce(new Error('Platform discovery unavailable'));
  const post = jest.spyOn(api, 'post');
  render(<VariationsStudioPage />);
  const generate = screen.getByRole('button', { name: 'Generate 10 variations' });

  expect(screen.getByText('Loading platforms…')).toBeVisible();
  expect(generate).toBeDisabled();
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  expect(screen.queryByText('Loading platforms…')).not.toBeInTheDocument();
  expect(generate).toBeDisabled();
  fireEvent.click(generate);
  expect(post).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'AI Drafts' }));
  expect(screen.getByText('Platform information is unavailable. AI drafts cannot be displayed.')).toBeVisible();
  expect(screen.queryByText('No AI drafts match these filters.')).not.toBeInTheDocument();
});

it('shows repeated field limits and disables both generation actions on a selection-only platform', async () => {
  const assetGroups: StudioPlatformSpec = {
    id: 'asset_groups', display_name: 'Search assets', supports_copy_writes: false, cta: { kind: 'none' },
    fields: [
      { key: 'headlines', label: 'Headlines', required: true, type: 'string[]', min_items: 3, max_items: 15,
        item_limits: { max_chars: 30, character_counting: 'double-width' } },
      { key: 'descriptions', label: 'Descriptions', required: true, type: 'string[]', min_items: 2, max_items: 4,
        item_limits: { max_chars: 90, character_counting: 'double-width' } },
    ],
  };
  jest.mocked(api.get).mockResolvedValueOnce({ data: { platforms: [platforms[0], assetGroups] } });
  await generate({ ...failedBatch, count_succeeded: 1, count_failed: 1, failed_indices: [1], results: [metaDraft] });
  const metaCard = within(await screen.findByRole('article'));
  const platform = screen.getByRole('combobox', { name: 'Platform' });
  const generateNew = screen.getByRole('button', { name: 'Generate 2 variations' });
  const generateMore = screen.getByRole('button', { name: 'Generate 2 more' });
  const custom = within(screen.getByRole('tabpanel', { name: 'Custom content' }));
  fireEvent.change(custom.getByRole('textbox', { name: 'Headline' }), { target: { value: 'Original Meta headline' } });
  fireEvent.change(platform, { target: { value: assetGroups.id } });

  expect(screen.getByText(/view the fields for Search assets/i)).toBeVisible();
  expect(custom.queryByRole('textbox')).not.toBeInTheDocument();
  expect(custom.getAllByRole('term').map(term => term.textContent)).toEqual(['Headlines', 'Descriptions']);
  const [headlines, descriptions] = custom.getAllByRole('definition');
  expect(headlines).toHaveTextContent(/3–15 items.*30 characters each.*double-width characters count as 2/i);
  expect(descriptions).toHaveTextContent(/2–4 items.*90 characters each.*double-width characters count as 2/i);
  expect(generateNew).toBeDisabled();
  expect(generateMore).toBeDisabled();
  expect(screen.queryByText(/more” to retry/)).not.toBeInTheDocument();
  jest.mocked(api.post).mockClear();
  fireEvent.click(generateNew);
  fireEvent.click(generateMore);
  expect(api.post).not.toHaveBeenCalled();
  expect(metaCard.getByRole('button', { name: 'Edit variation 1' })).toBeEnabled();

  fireEvent.change(platform, { target: { value: 'meta' } });
  const restoredHeadline = custom.getByRole('textbox', { name: 'Headline' });
  expect(restoredHeadline).toBeEnabled();
  expect(restoredHeadline).toHaveValue('Original Meta headline');
  expect(generateNew).toBeEnabled();
  expect(generateMore).toBeEnabled();
});

it('expands the CTA options supplied by a selection-only platform', async () => {
  const preview: StudioPlatformSpec = {
    id: 'preview', display_name: 'Preview', supports_copy_writes: false,
    fields: [{ key: 'action', label: 'Call to action', required: false, type: 'string', limits: {} }],
    cta: { kind: 'enum', field: 'action', values: ['APPLY', 'REGISTER'] },
  };
  jest.mocked(api.get).mockResolvedValueOnce({ data: { platforms: [preview] } });
  render(<VariationsStudioPage />);
  const toggle = await screen.findByText('View 2 options');
  const options = screen.getByText('APPLY, REGISTER');
  expect(options).not.toBeVisible();
  fireEvent.click(toggle);
  expect(options).toBeVisible();
});

it('previews weighted text and lets a saved selection-only draft be reviewed while its copy is locked', async () => {
  const postSpec: StudioPlatformSpec = {
    id: 'preview_post', display_name: 'Post preview', supports_copy_writes: false, cta: { kind: 'none' },
    fields: [
      { key: 'text', label: 'Post text', type: 'string', required: true, limits: { max_chars: 280, character_counting: 'x-weighted' } },
      { key: 'headline', label: 'Website card headline', type: 'string', required: false, limits: { max_chars: 70 } },
    ],
  };
  const row = { ...textDraft, platform: postSpec.id, fields: { text: 'Original post', headline: 'Site heading' } };
  jest.mocked(api.get).mockResolvedValueOnce({ data: { platforms: [platforms[0], postSpec] } })
    .mockResolvedValueOnce({ data: { results: [row], count: 1 } })
    .mockResolvedValueOnce({ data: { results: [{ ...row, status: 'reviewed' }], count: 1 } });
  const post = jest.spyOn(api, 'post').mockResolvedValue({ data: { reviewed_count: 1 } });
  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Headline' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Platform' }), { target: { value: postSpec.id } });
  const custom = within(screen.getByRole('tabpanel', { name: 'Custom content' }));
  expect(custom.getAllByRole('term').map(term => term.textContent)).toEqual(['Post text', 'Website card headline']);
  const [textLimit, headlineLimit] = custom.getAllByRole('definition');
  expect(textLimit).toHaveTextContent(/required.*280 weighted characters/i);
  expect(headlineLimit).toHaveTextContent(/optional.*70 characters/i);

  fireEvent.click(screen.getByRole('button', { name: 'AI Drafts' }));
  const draft = within(await screen.findByRole('article'));
  expect(draft.getByText(row.fields.text)).toBeVisible();
  expect(draft.getByRole('button', { name: 'Edit draft 8' })).toBeDisabled();
  fireEvent.click(draft.getByRole('checkbox', { name: 'Select draft 8' }));
  fireEvent.click(screen.getByRole('button', { name: 'Review selected drafts' }));
  expect(post).toHaveBeenCalledWith(`${draftsUrl}bulk_review/`, { project_id: 1, selected_ids: [row.id] });
  expect(await screen.findByText('Reviewed', { selector: 'span' })).toBeVisible();
});

it('uses the selected platform for generation and each saved card’s own fields for display and editing', async () => {
  const drafts = [textDraft, metaDraft];
  const post = jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    const draft = drafts.shift();
    if (url !== `${draftsUrl}generate/` || !draft) throw new Error(`Unexpected POST ${url}`);
    return acceptDraft(body, draft);
  });
  const edited = { ...textDraft.fields, main_line: 'Edited on the card' };
  const patch = jest.spyOn(api, 'patch').mockResolvedValue({ data: { ...textDraft, fields: edited } });
  render(<VariationsStudioPage />);
  const custom = within(screen.getByRole('tabpanel', { name: 'Custom content' }));
  const platform = screen.getByRole('combobox', { name: 'Platform' });
  await custom.findByRole('textbox', { name: 'Headline' });
  expect(platform).toHaveValue('meta');
  fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '1' } });
  fireEvent.change(platform, { target: { value: 'text_only' } });
  const mainLine = custom.getByRole('textbox', { name: 'Main line' });
  const tagline = custom.getByRole('textbox', { name: 'Tagline' });
  expect(custom.getAllByRole('textbox')).toEqual([mainLine, tagline]);
  fireEvent.change(mainLine, { target: { value: 'Original line' } });
  fireEvent.change(tagline, { target: { value: 'Original tagline' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate 1 variation' }));
  const first = within(await screen.findByRole('article'));
  expect(post).toHaveBeenCalledWith(`${draftsUrl}generate/`, expect.objectContaining({
    platform: 'text_only', base_copy: { main_line: 'Original line', tagline: 'Original tagline' },
  }), expect.anything());

  fireEvent.change(platform, { target: { value: 'meta' } });
  expect(first.getByText('Saved main line')).toBeVisible();
  expect(first.queryByText(/^CTA:?$/i)).not.toBeInTheDocument();
  const cta = custom.getByRole('textbox', { name: 'CTA' });
  fireEvent.change(cta, { target: { value: 'Visit the shop' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate 1 more' }));
  await screen.findByText('Saved headline');
  expect(post).toHaveBeenLastCalledWith(`${draftsUrl}generate/`, expect.objectContaining({
    platform: 'meta', base_copy: { cta: 'Visit the shop' },
  }), expect.anything());
  const [firstCard, secondCard] = screen.getAllByRole('article');
  expect(firstCard).toHaveTextContent(/Main line.*Saved main line.*Tagline.*Saved tagline/);
  expect(secondCard).toHaveTextContent('SHOP_NOW');
  fireEvent.click(first.getByRole('button', { name: 'Edit variation 1' }));
  fireEvent.change(first.getByRole('textbox', { name: 'Main line' }), { target: { value: edited.main_line } });
  fireEvent.click(first.getByRole('button', { name: 'Update' }));
  await first.findByText(edited.main_line);
  expect(patch).toHaveBeenCalledWith(`${draftsUrl}${textDraft.slug}/`, { fields: edited });
});

it('summarizes, cancels edits and updates an AI Draft using the draft’s platform and slug', async () => {
  const row = { ...textDraft, source_mode: 'existing', creative: 42, created_at: '2026-01-01T00:00:00Z' };
  const edited = { ...row.fields, tagline: 'Edited in AI Drafts' };
  jest.spyOn(api, 'post').mockResolvedValue({ data: {} });
  const patch = jest.spyOn(api, 'patch').mockResolvedValue({ data: { ...row, fields: edited } });
  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Headline' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Platform' }), { target: { value: row.platform } });
  jest.mocked(api.get).mockResolvedValueOnce({ data: { results: [row], count: 1 } });
  fireEvent.click(screen.getByRole('button', { name: 'AI Drafts' }));
  const article = await screen.findByRole('article');
  expect(screen.getByRole('combobox', { name: 'Platform' })).toHaveValue(row.platform);
  expect(api.get).toHaveBeenLastCalledWith(draftsUrl, { params: expect.objectContaining({ platform: row.platform }) });
  const summary = within(article);
  expect(article).toHaveTextContent('Platform: Text only');
  expect(article).toHaveTextContent(/Main line.*Saved main line.*Tagline.*Saved tagline/);
  expect(summary.queryByText(/^CTA:?$/i)).not.toBeInTheDocument();
  expect(summary.getByRole('link', { name: 'Creative detail' })).toHaveAttribute('href', '/meta-ads/creatives/42');

  fireEvent.click(summary.getByRole('button', { name: 'Edit draft 8' }));
  fireEvent.change(summary.getByRole('textbox', { name: 'Tagline' }), { target: { value: 'Unsaved edit' } });
  fireEvent.click(summary.getByRole('button', { name: 'Cancel' }));
  expect(article).toHaveTextContent('Saved tagline');
  expect(patch).not.toHaveBeenCalled();

  fireEvent.click(summary.getByRole('button', { name: 'Edit draft 8' }));
  const tagline = summary.getByRole('textbox', { name: 'Tagline' });
  expect(tagline).toHaveValue('Saved tagline');
  fireEvent.change(tagline, { target: { value: edited.tagline } });
  fireEvent.click(summary.getByRole('button', { name: 'Update' }));
  await waitFor(() => expect(article).toHaveTextContent(edited.tagline));
  expect(patch).toHaveBeenCalledWith(`${draftsUrl}${row.slug}/`, { fields: edited });
});

it('generates with the first registered platform and opens reviewed drafts on their own platform', async () => {
  const reviewed = { ...textDraft, status: 'reviewed' };
  const get = jest.mocked(api.get);
  get.mockResolvedValueOnce({ data: { platforms: [platforms[1], { ...platforms[0], id: 'other', display_name: 'Other' }] } });
  const post = jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    if (url === `${draftsUrl}generate/`) return acceptDraft(body, textDraft);
    if (url === `${draftsUrl}review_batch/`) return { data: { reviewed_count: 1, results: [reviewed] } };
    throw new Error(`Unexpected POST ${url}`);
  });

  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Main line' });
  const target = screen.getByRole('combobox', { name: 'Platform' });
  expect(target).toHaveValue(textDraft.platform);
  fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate 1 variation' }));
  const card = within(await screen.findByRole('article'));
  expect(post).toHaveBeenCalledWith(`${draftsUrl}generate/`, expect.objectContaining({ platform: textDraft.platform }), expect.anything());

  fireEvent.change(target, { target: { value: 'other' } });
  fireEvent.click(card.getByRole('checkbox', { name: 'Select variation 1 for review' }));
  get.mockResolvedValueOnce({ data: { results: [reviewed], count: 1 } });
  fireEvent.click(screen.getByRole('button', { name: 'Review selected (1)' }));
  await screen.findByRole('button', { name: `Edit draft ${reviewed.id}` });
  expect(get.mock.calls.filter(([url]) => url === draftsUrl)).toEqual([
    [draftsUrl, { params: expect.objectContaining({ project_id: 1, platform: reviewed.platform, page: 1 }) }],
  ]);
  expect(screen.getByRole('combobox', { name: 'Platform' })).toHaveValue(reviewed.platform);
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
  expect(screen.getByRole('combobox', { name: 'Platform' })).toHaveValue('other');
});

const appendedDraft = { ...metaDraft, id: 8, slug: 'appended', fields: { ...metaCopy, headline: 'Appended headline' } };

async function renderStudioForLatest() {
  const post = jest.spyOn(api, 'post').mockResolvedValue({ data: {} });
  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Headline' });
  return post;
}

async function editFirstCard() {
  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Headline' });
  const count = screen.getByLabelText('Custom count');
  fireEvent.change(count, { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate 1 variation' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit variation 1' }));
  const card = within(screen.getByRole('article'));
  fireEvent.change(card.getByRole('textbox', { name: 'Headline' }), { target: { value: 'Unsaved edit' } });
  return count;
}

it.each([
  { first: 'completion', post: 202, saved: false },
  { first: 'POST', post: 504, saved: false },
  { first: 'Latest', post: 504, saved: false },
  { first: 'Latest', post: 504, saved: true },
  { first: 'Latest', post: 202, saved: false },
])('keeps the append with $first first (POST $post, saved: $saved)', async ({ first, post, saved }) => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  const get = jest.mocked(api.get);
  const attempts: GenerateVariationRequest[] = [];
  let releasePost!: () => void;
  jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    const request = body as GenerateVariationRequest;
    attempts.push(request);
    if (attempts.length === 1) return acceptDraft(body, metaDraft);
    const { batch_id, platform } = request;
    if (first !== 'completion') return new Promise((resolve, reject) => {
      releasePost = () => post === 504
        ? reject({ isAxiosError: true, response: { status: 504 } })
        : resolve({ status: 202, data: { batch_id } });
    });
    get.mockResolvedValueOnce({ data: {
      batch_id, platform, status: 'running', count_requested: 1, count_completed: 0, items: [null],
    } });
    return { status: 202, data: { batch_id } };
  });
  await editFirstCard();
  jest.useFakeTimers();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Generate 1 more' })); });
  const latest = await openDraftList();
  const batch_id = attempts[1].batch_id!;
  const appended = { ...appendedDraft, batch_id };
  const results = saved ? [appended] : [];
  let releaseLatest!: () => void;
  get.mockImplementationOnce(() => new Promise(resolve => {
    releaseLatest = () => resolve({ data: { batch_id, results, count: results.length } });
  }));
  fireEvent.click(latest);
  acceptDraft(attempts[1], appended);
  if (saved) get.mockResolvedValueOnce({ data: { results, count: results.length } });

  if (first === 'completion') await act(async () => { jest.advanceTimersByTime(2000); });
  if (first === 'POST') await act(async () => releasePost());
  await act(async () => releaseLatest());
  const polls = () => get.mock.calls.filter(([url]) => url === `${draftsUrl}batch/${batch_id}/status/`);
  if (first === 'Latest') {
    expect(polls()).toHaveLength(1);
    await act(async () => releasePost());
  }
  if (saved) {
    expect(screen.getByRole('button', { name: 'AI Drafts' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Appended headline')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
  }
  expect(confirm).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Retry submission' })).not.toBeInTheDocument();
  expect(screen.getByDisplayValue('Unsaved edit')).toBeVisible();
  expect(screen.getByText('Appended headline')).toBeVisible();
  expect(polls()).toHaveLength(first === 'completion' ? 2 : 1);
  expect(attempts).toHaveLength(2);
});

it('keeps the edited card and the original poll when Latest batch finds the active append', async () => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  const get = jest.mocked(api.get);
  const post = jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    if (url !== `${draftsUrl}generate/`) throw new Error(`Unexpected POST ${url}`);
    const { batch_id, platform, count } = body as GenerateVariationRequest;
    if (count === 1) return acceptDraft(body, metaDraft);
    get.mockResolvedValueOnce({ data: { ...runningBatch, batch_id, platform } })
      .mockResolvedValueOnce({ data: { results: [metaDraft], count: 1 } })
      .mockResolvedValueOnce({ data: { batch_id, results: [], count: 0 } });
    return acceptBatch(body, {
      count_requested: 3, count_succeeded: 1, count_failed: 2, failed_indices: [0, 1],
      results: [appendedDraft],
    });
  });
  const count = await editFirstCard();

  jest.useFakeTimers();
  fireEvent.change(count, { target: { value: '3' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate 3 more' }));
  await screen.findByText('Third preview');
  const [statusUrl, config] = get.mock.calls.at(-1)!;
  const polls = () => get.mock.calls.filter(([url]) => url === statusUrl);
  fireEvent.click(screen.getByRole('button', { name: 'AI Drafts' }));
  await screen.findByText('Saved headline');
  fireEvent.click(screen.getByRole('button', { name: 'Latest batch' }));
  expect(await screen.findByText('Third preview')).toBeVisible();
  expect(screen.getByDisplayValue('Unsaved edit')).toBeVisible();
  expect(confirm).not.toHaveBeenCalled();
  expect(config?.signal?.aborted).toBe(false);
  expect(polls()).toHaveLength(1);

  await screen.findByText('Appended headline', {}, { timeout: 3000 });
  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(screen.getByDisplayValue('Unsaved edit')).toBeVisible();
  expect(polls()).toHaveLength(2);
  expect(polls()[1][1]?.signal).toBe(config?.signal);
  expect(post.mock.calls.filter(([url]) => url === `${draftsUrl}generate/`)).toHaveLength(2);
});

it.each([
  { batch: runningBatch, message: 'Third preview' },
  { batch: { ...failedBatch, status: 'failed', count_completed: 2, error: 'No drafts generated' }, message: 'No drafts generated' },
])('opens a $batch.status latest batch without submitting it again', async ({ batch, message }) => {
  const batch_id = '06047696-ec39-45e9-80b1-4920ea8b08cc';
  const get = jest.mocked(api.get);
  const post = await renderStudioForLatest();
  get.mockResolvedValueOnce({ data: { results: [], count: 0 } })
    .mockResolvedValueOnce({ data: { batch_id, results: [], count: 0 } })
    .mockResolvedValueOnce({ data: { ...batch, batch_id, platform: 'meta' } });
  fireEvent.click(screen.getByRole('button', { name: 'AI Drafts' }));
  const latest = screen.getByRole('button', { name: 'Latest batch' });
  await waitFor(() => expect(latest).toBeEnabled());
  post.mockClear();
  fireEvent.click(latest);

  expect(await screen.findByText(message)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Generate' })).toHaveAttribute('aria-current', 'page');
  expect(get).toHaveBeenCalledWith(`${draftsUrl}batch/${batch_id}/status/`, expect.objectContaining({ params: { project_id: 1 } }));
  expect(post).not.toHaveBeenCalled();
});

it.each([
  { saved: true, editRow: false },
  { saved: false, editRow: false },
  { saved: false, editRow: true },
])('recovers a lost append receipt through Latest without another POST (saved: $saved, editing row: $editRow)', async ({ saved, editRow }) => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  const get = jest.mocked(api.get);
  const attempts: GenerateVariationRequest[] = [];
  jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    attempts.push(body as GenerateVariationRequest);
    if (attempts.length === 1) return acceptDraft(body, metaDraft);
    return Promise.reject({ isAxiosError: true, response: { status: 504 } });
  });
  await editFirstCard();
  fireEvent.click(screen.getByRole('button', { name: 'Generate 1 more' }));
  await screen.findByRole('button', { name: 'Retry submission' });
  const appendedId = attempts[1].batch_id!;
  const appended = { ...appendedDraft, batch_id: appendedId };
  get.mockResolvedValueOnce({ data: { results: [metaDraft], count: 1 } })
    .mockResolvedValueOnce({ data: { batch_id: appendedId, results: saved ? [appended] : [], count: saved ? 1 : 0 } });
  if (editRow) get.mockResolvedValueOnce({ data: { batch_id: appendedId, results: [], count: 0 } });
  acceptDraft(attempts[1], appended);
  if (saved) get.mockResolvedValueOnce({ data: { results: [appended], count: 1 } });
  fireEvent.click(screen.getByRole('button', { name: 'AI Drafts' }));
  await screen.findByText('Saved headline');
  if (editRow) {
    fireEvent.click(screen.getByRole('button', { name: 'Edit draft 7' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Headline' }), { target: { value: 'Unsent row' } });
    fireEvent.click(screen.getByRole('button', { name: 'Latest batch' }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(screen.getByDisplayValue('Unsent row')).toBeVisible();
    expect(get.mock.calls.some(([url]) => url.includes(appendedId))).toBe(false);
  }
  fireEvent.click(screen.getByRole('button', { name: 'Latest batch' }));
  await screen.findByText('Appended headline');
  expect(confirm).toHaveBeenCalledTimes(editRow ? 2 : 0);
  if (saved) {
    expect(screen.getByRole('button', { name: 'AI Drafts' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
  }
  expect(screen.getByDisplayValue('Unsaved edit')).toBeVisible();
  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Retry submission' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Generate 1 more' })).toBeEnabled();
  expect(get.mock.calls.filter(([url]) => url === `${draftsUrl}batch/${appendedId}/status/`)).toHaveLength(1);
  expect(attempts).toHaveLength(2);
});

const latestEmpty = { batch_id: '848a36fb-554b-40f6-b2a0-d52946f94074', results: [], count: 0 };
const draftList = { data: { results: [metaDraft], count: 1 } };

async function openDraftList() {
  jest.mocked(api.get).mockResolvedValueOnce(draftList);
  fireEvent.click(screen.getByRole('button', { name: 'AI Drafts' }));
  await screen.findByRole('button', { name: 'Edit draft 7' });
  return screen.getByRole('button', { name: 'Latest batch' });
}

async function findInterruptedBatch(retry_until: number | null) {
  const post = await renderStudioForLatest();
  const latest = await openDraftList();
  const batch = { ...runningBatch, ...latestEmpty, platform: 'meta', status: 'interrupted', retry_until };
  jest.mocked(api.get).mockResolvedValueOnce({ data: latestEmpty }).mockResolvedValueOnce({ data: batch });
  post.mockClear();
  await act(async () => { fireEvent.click(latest); });
  expect(screen.getByText('Generation was interrupted.')).toBeVisible();
  expect(screen.getByText(/1 of 3 ready/)).toBeVisible();
  expect(screen.getByText('Third preview')).toBeVisible();
  expect(screen.queryByRole('button', { name: /Edit variation/ })).not.toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
  return { batch, post };
}

it('stops polling on interruption and lets Generate start a new batch without resuming the old one', async () => {
  jest.useFakeTimers();
  const { batch, post } = await findInterruptedBatch(Date.now() + 60_000);
  const get = jest.mocked(api.get);
  const [, config] = get.mock.calls.at(-1)!;
  expect(config?.signal?.aborted).toBe(true);
  await act(async () => { jest.advanceTimersByTime(4000); });
  expect(get.mock.calls.filter(([url]) => url.endsWith('/status/'))).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Resume batch' })).toBeEnabled();
  post.mockResolvedValueOnce({ data: {} }).mockImplementationOnce(async (_, body) => acceptDraft(body, metaDraft));
  fireEvent.click(screen.getByRole('button', { name: 'Generate 10 variations' }));
  expect(await screen.findByText('Saved headline')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Resume batch' })).not.toBeInTheDocument();
  expect(post.mock.calls[1][0]).toBe(`${draftsUrl}generate/`);
  expect((post.mock.calls[1][1] as GenerateVariationRequest).batch_id).not.toBe(batch.batch_id);
  expect(post).toHaveBeenCalledTimes(2);
});

it.each(['another member', 'expiry'])('keeps previews but hides Resume batch for %s', async reason => {
  jest.useFakeTimers();
  const expiry = Date.now() + 5000;
  const { post } = await findInterruptedBatch(reason === 'expiry' ? expiry : null);
  if (reason === 'expiry') {
    expect(screen.getByRole('button', { name: 'Resume batch' })).toBeEnabled();
    await act(async () => { jest.advanceTimersByTime(5000); });
  }
  expect(screen.queryByRole('button', { name: 'Resume batch' })).not.toBeInTheDocument();
  expect(screen.getByText('Third preview')).toBeVisible();
  expect(post).not.toHaveBeenCalled();
});

it('requires a new click after another interruption, even with every preview ready', async () => {
  jest.useFakeTimers();
  const { batch, post } = await findInterruptedBatch(Date.now() + 30_000);
  const { batch_id } = batch;
  const retry_until = Date.now() + 60_000;
  const ready = {
    ...batch, retry_until, count_completed: 3, items: Array(3).fill(batch.items[2]),
  };
  const get = jest.mocked(api.get);
  post.mockResolvedValue({ status: 202, data: { batch_id } });
  get.mockResolvedValueOnce({ data: { ...batch, error: 'Page fetch failed' } })
    .mockResolvedValueOnce({ data: ready });
  const resume = () => fireEvent.click(screen.getByRole('button', { name: 'Resume batch' }));
  await act(async () => { resume(); });
  expect(screen.getByText('Page fetch failed')).toBeVisible();
  expect(screen.getByText('Third preview')).toBeVisible();
  await act(async () => { resume(); });
  await act(async () => { jest.advanceTimersByTime(30_000); });
  expect(screen.getByText(/3 of 3 ready/)).toBeVisible();
  expect(post).toHaveBeenCalledTimes(2);
  acceptBatch(batch, {
    count_requested: 3, count_succeeded: 3, count_failed: 0, failed_indices: [],
    results: [metaDraft, { ...metaDraft, id: 8 }, { ...metaDraft, id: 9 }],
  });
  await act(async () => { resume(); });
  expect(post.mock.calls[2][1]).toEqual({ project_id: 1, retry_until });
  expect(screen.getAllByText('Saved headline')).toHaveLength(3);
  expect(screen.queryByRole('button', { name: 'Resume batch' })).not.toBeInTheDocument();
});

it.each([403, 404])('reports a refused resume (%s) without resubmitting', async status => {
  const { post } = await findInterruptedBatch(Date.now() + 30_000);
  const detail = status === 403 ? 'Permission denied' : 'Batch expired';
  post.mockRejectedValueOnce({ isAxiosError: true, response: { status, data: { detail } } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Resume batch' })); });
  expect(toast.error).toHaveBeenCalledWith(detail);
  expect(screen.queryByRole('button', { name: /Resume batch|Retry submission/ })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Generate 10 variations' })).toBeEnabled();
  expect(post).toHaveBeenCalledTimes(1);
});

it('preserves the edit and append through Latest, a double click and a lost resume receipt', async () => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  const get = jest.mocked(api.get);
  const post = jest.spyOn(api, 'post').mockResolvedValue({ data: {} })
    .mockResolvedValueOnce({ data: {} }).mockImplementationOnce(async (_, body) => acceptDraft(body, metaDraft));
  const count = await editFirstCard();
  fireEvent.change(count, { target: { value: '3' } });
  const retry_until = Date.now() + 60_000;
  let batch_id!: string;
  post.mockResolvedValueOnce({ data: {} }).mockImplementationOnce(async (_, body) => {
    batch_id = (body as GenerateVariationRequest).batch_id!;
    get.mockResolvedValueOnce({ data: { ...runningBatch, batch_id, platform: 'meta', status: 'interrupted', retry_until } });
    return { status: 202, data: { batch_id } };
  });
  fireEvent.click(screen.getByRole('button', { name: 'Generate 3 more' }));
  await screen.findByText('Third preview');
  expect(screen.getByRole('button', { name: 'Generate 3 more' })).toBeEnabled();
  const latest = await openDraftList();
  const batch = { ...runningBatch, batch_id, platform: 'meta' };
  get.mockResolvedValueOnce({ data: { ...latestEmpty, batch_id } })
    .mockResolvedValueOnce({ data: { ...batch, status: 'interrupted', retry_until } });
  fireEvent.click(latest);
  const resume = await screen.findByRole('button', { name: 'Resume batch' });
  expect(confirm).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue('Unsaved edit')).toBeVisible();
  const progress = () => screen.getByRole('progressbar', { name: 'Batch progress' });
  expect(progress()).toHaveAttribute('value', '1');
  let loseReceipt!: () => void;
  post.mockClear().mockImplementationOnce(() => new Promise((_, reject) => {
    loseReceipt = () => reject({ isAxiosError: true, code: 'ECONNABORTED' });
  }));
  get.mockResolvedValueOnce({ data: { ...batch, count_completed: 1, items: [null, null, batch.items[2]] } });
  acceptBatch(batch, {
    count_requested: 3, count_succeeded: 1, count_failed: 2, failed_indices: [0, 1],
    results: [appendedDraft],
  });
  jest.useFakeTimers();
  await act(async () => { fireEvent.click(resume); fireEvent.click(resume); });
  expect(screen.getByText('Checking batch…')).toBeVisible();
  expect(screen.getByText('No copy returned')).toBeVisible();
  expect(progress()).toHaveAttribute('value', '1');
  await act(async () => loseReceipt());
  expect(screen.getByText('1 of 3 completed')).toBeVisible();
  expect(screen.queryByText('No copy returned')).not.toBeInTheDocument();
  expect(progress()).toHaveAttribute('value', '1');
  expect(screen.getByText('Third preview')).toBeVisible();
  expect(screen.queryByRole('button', { name: /Resume batch|Retry submission/ })).not.toBeInTheDocument();
  await act(async () => { jest.advanceTimersByTime(2000); });
  expect(screen.getByText('Appended headline')).toBeVisible();
  expect(screen.getByDisplayValue('Unsaved edit')).toBeVisible();
  expect(screen.queryByText('Third preview')).not.toBeInTheDocument();
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0].slice(0, 2)).toEqual([`${draftsUrl}batch/${batch_id}/retry/`, { project_id: 1, retry_until }]);
});

it('recovers the first Generate after a lost receipt without another submission', async () => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  const post = jest.spyOn(api, 'post').mockImplementation(async url => {
    if (url.endsWith('/generate/')) throw { isAxiosError: true, response: { status: 504 } };
    return { data: {} };
  });
  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Headline' });
  fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate 1 variation' }));
  await screen.findByRole('button', { name: 'Retry submission' });
  const body = post.mock.calls.find(([url]) => url.endsWith('/generate/'))![1] as GenerateVariationRequest;
  const latest = await openDraftList();
  jest.mocked(api.get).mockResolvedValueOnce({ data: { ...latestEmpty, batch_id: body.batch_id } });
  acceptDraft(body, metaDraft);
  fireEvent.click(latest);
  await screen.findByRole('button', { name: 'Edit variation 1' });
  expect(screen.queryByRole('button', { name: 'Retry submission' })).not.toBeInTheDocument();
  expect(confirm).not.toHaveBeenCalled();
  expect(post.mock.calls.filter(([url]) => url.endsWith('/generate/'))).toHaveLength(1);
});

it.each([false, true])('asks once before clearing an edited card for a different batch (editing row: %s)', async editRow => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  await generate({ count_requested: 2, count_succeeded: 1, count_failed: 1, failed_indices: [1], results: [metaDraft] });
  fireEvent.click(screen.getByRole('button', { name: 'Edit variation 1' }));
  fireEvent.change(within(screen.getByRole('article')).getByRole('textbox', { name: 'Headline' }), { target: { value: 'Unsent card' } });
  const get = jest.mocked(api.get);
  const latest = await openDraftList();
  if (editRow) {
    fireEvent.click(screen.getByRole('button', { name: 'Edit draft 7' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Headline' }), { target: { value: 'Unsent row' } });
  }
  get.mockResolvedValueOnce({ data: latestEmpty });
  fireEvent.click(latest);
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(get.mock.calls.some(([url]) => url.includes(latestEmpty.batch_id))).toBe(false);
  if (editRow) expect(screen.getByDisplayValue('Unsent row')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
  expect(screen.getByDisplayValue('Unsent card')).toBeVisible();

  const retry = await openDraftList();
  get.mockResolvedValueOnce({ data: latestEmpty });
  acceptBatch({ ...latestEmpty, platform: 'meta' }, { ...failedBatch, error: 'No drafts generated' });
  fireEvent.click(retry);
  await screen.findByText('No drafts generated');
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(screen.queryByDisplayValue('Unsent card')).not.toBeInTheDocument();
  expect(get.mock.calls.filter(([url]) => url.includes(latestEmpty.batch_id))).toHaveLength(1);
});

it('protects edits to a row filtered out of AI Drafts until its original text is restored', async () => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  const get = jest.mocked(api.get);
  await renderStudioForLatest();
  const latest = await openDraftList();
  fireEvent.click(screen.getByRole('button', { name: 'Edit draft 7' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Headline' }), { target: { value: 'Unsent row' } });
  const status = screen.getByDisplayValue('All statuses');
  get.mockResolvedValueOnce({ data: { results: [], count: 0 } }).mockResolvedValueOnce({ data: latestEmpty });
  fireEvent.change(status, { target: { value: 'reviewed' } });
  await screen.findByText('No AI drafts match these filters.');
  fireEvent.click(latest);
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  get.mockResolvedValueOnce(draftList).mockResolvedValueOnce({ data: latestEmpty });
  fireEvent.change(status, { target: { value: 'all' } });
  fireEvent.change(await screen.findByDisplayValue('Unsent row'), { target: { value: metaCopy.headline } });
  acceptDraft({ ...latestEmpty, platform: 'meta' }, metaDraft);
  fireEvent.click(latest);
  await screen.findByRole('button', { name: 'Edit variation 1' });
  expect(confirm).toHaveBeenCalledTimes(1);
});

it('checks edits made while the Latest batch request is pending', async () => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  await renderStudioForLatest();
  const latest = await openDraftList();
  fireEvent.click(screen.getByRole('button', { name: 'Edit draft 7' }));
  let finish!: () => void;
  jest.mocked(api.get).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ data: latestEmpty });
  }));
  fireEvent.click(latest);
  fireEvent.change(screen.getByRole('textbox', { name: 'Headline' }), { target: { value: 'Last keystroke' } });
  await act(async () => finish());
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(screen.getByDisplayValue('Last keystroke')).toBeVisible();
  expect(latest).toBeEnabled();
});

it('clears the creative filter but keeps status and source when finding the latest saved batch', async () => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  const get = jest.mocked(api.get);
  await renderStudioForLatest();
  get.mockResolvedValueOnce({ data: { results: [], count: 0 } })
    .mockResolvedValueOnce({ data: { results: [], count: 0 } });
  fireEvent.click(screen.getByRole('button', { name: 'AI Drafts' }));
  const latest = screen.getByRole('button', { name: 'Latest batch' });
  await waitFor(() => expect(latest).toBeEnabled());
  const creative = screen.getByPlaceholderText('Creative ID');
  fireEvent.change(creative, { target: { value: '42' } });
  await waitFor(() => expect(latest).toBeEnabled());
  expect(get).toHaveBeenLastCalledWith(draftsUrl, { params: expect.objectContaining({ creative: 42 }) });
  get.mockResolvedValueOnce({ data: { results: [], count: 0 } })
    .mockResolvedValueOnce({ data: { results: [], count: 0 } });
  fireEvent.change(screen.getByDisplayValue('All statuses'), { target: { value: 'draft' } });
  await waitFor(() => expect(latest).toBeEnabled());
  fireEvent.change(screen.getByDisplayValue('All sources'), { target: { value: 'custom' } });
  await waitFor(() => expect(latest).toBeEnabled());
  get.mockResolvedValueOnce({ data: { batch_id: metaDraft.batch_id, results: [warnedDraft] } })
    .mockResolvedValueOnce({ data: { results: [warnedDraft], count: 1 } });
  fireEvent.click(latest);
  await screen.findByText('Saved headline');
  expect(screen.getByText('CTA:').parentElement).toHaveTextContent(warningText);
  expect(creative).toHaveValue('');
  expect(confirm).not.toHaveBeenCalled();
  expect(get).toHaveBeenLastCalledWith(draftsUrl, { params: {
    project_id: 1, platform: 'meta', batch_id: metaDraft.batch_id, page: 1, page_size: 10,
    status: 'draft', source_mode: 'custom',
  } });
});

it('follows the latest batch across platforms and resets the batch and page on a manual platform change', async () => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  const get = jest.mocked(api.get);
  jest.spyOn(api, 'post').mockResolvedValue({ data: {} });
  render(<VariationsStudioPage />);
  await screen.findByRole('textbox', { name: 'Headline' });
  get.mockResolvedValueOnce({ data: { results: [metaDraft], count: 11 } });
  fireEvent.click(screen.getByRole('button', { name: 'AI Drafts' }));
  expect(await screen.findByRole('article')).toHaveTextContent('Platform: Meta');
  const platform = screen.getByRole('combobox', { name: 'Platform' });
  const latest = screen.getByRole('button', { name: 'Latest batch' });
  const next = screen.getByRole('button', { name: 'Next' });
  expect(platform).toHaveValue(metaDraft.platform);

  const secondMetaDraft = { ...metaDraft, id: 17, fields: { ...metaCopy, headline: 'Next Meta draft' } };
  get.mockResolvedValueOnce({ data: { results: [secondMetaDraft], count: 11 } });
  fireEvent.click(next);
  await screen.findByText('Next Meta draft');
  get.mockResolvedValueOnce({ data: { batch_id: textDraft.batch_id, results: [textDraft] } })
    .mockResolvedValueOnce({ data: { results: [textDraft], count: 11 } });
  fireEvent.click(latest);
  expect(await screen.findByText('Saved main line')).toBeVisible();
  expect(get).toHaveBeenCalledWith(`${draftsUrl}latest_batch/`, { params: { project_id: 1 } });
  expect(platform).toHaveValue(textDraft.platform);
  expect(screen.getByText(textDraft.batch_id)).toBeVisible();

  const secondTextDraft = { ...textDraft, id: 18, fields: { ...textDraft.fields, main_line: 'Next text draft' } };
  get.mockResolvedValueOnce({ data: { results: [secondTextDraft], count: 11 } });
  fireEvent.click(next);
  await screen.findByText('Next text draft');
  get.mockResolvedValueOnce({ data: { batch_id: null, results: [] } });
  fireEvent.click(latest);
  await waitFor(() => expect(toast).toHaveBeenCalledWith('No generated batches yet.'));
  expect(get.mock.calls.some(([url]) => url.endsWith('/status/'))).toBe(false);
  expect(platform).toHaveValue(textDraft.platform);
  expect(screen.getByText(textDraft.batch_id)).toBeVisible();
  expect(screen.getByText(/page 2 of 2/)).toBeVisible();
  expect(confirm).not.toHaveBeenCalled();

  get.mockResolvedValueOnce({ data: { results: [metaDraft], count: 11 } });
  fireEvent.change(platform, { target: { value: metaDraft.platform } });
  expect(await screen.findByText('Saved headline')).toBeVisible();
  expect(screen.queryByText(textDraft.batch_id)).not.toBeInTheDocument();
  const firstPage = { project_id: 1, page_size: 10, page: 1, platform: metaDraft.platform };
  const batchPage = { ...firstPage, platform: textDraft.platform, batch_id: textDraft.batch_id };
  expect(get.mock.calls.filter(([url]) => url === draftsUrl).map(([, config]) => config?.params)).toEqual([
    firstPage, { ...firstPage, page: 2 }, batchPage, { ...batchPage, page: 2 }, firstPage,
  ]);
});

describe('Existing source deep links', () => {
  const draftId = '4f163a82-51e2-4fa5-9f9a-864cb093617b';
  const otherId = '28345678-8f12-4a7f-9173-abcde1234567';
  const detailUrl = '/api/tiktok/creation/detail/';
  const unavailable = 'This source draft is unavailable. Open one of your TikTok drafts and select Generate variations.';
  const tiktok: StudioPlatformSpec = {
    id: 'tiktok', display_name: 'TikTok', supports_copy_writes: true,
    fields: [{ key: 'ad_text', label: 'Ad text', required: true, type: 'string', limits: {} }],
    cta: { kind: 'none' },
  };
  const source = { id: draftId, ad_text: 'Original caption', call_to_action: 'Book now' };
  const generated = { ...metaDraft, platform: 'tiktok', creative: null, source_mode: 'existing', fields: { ad_text: 'Saved variation' } };
  const detail = (...rows: object[]) => ({ data: { data: { ad_drafts: rows, ad_groups: [] } } });

  beforeEach(() => {
    mockStudioSearch = `tiktok_draft=${draftId}`;
    jest.mocked(api.get).mockResolvedValue({ data: { platforms: [platforms[0], tiktok] } });
  });

  it('submits the previewed draft for both generation actions and reports a source error', async () => {
    const post = jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
      if (url === detailUrl) return detail(source);
      if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
      if (url === `${draftsUrl}generate/`) return acceptDraft(body, generated);
      throw new Error(`Unexpected POST ${url}`);
    });
    render(<VariationsStudioPage />);
    const panel = within(screen.getByRole('tabpanel', { name: 'Existing creative' }));
    expect(await panel.findByText('Original caption')).toBeVisible();
    expect(panel.getByText('Book now')).toBeVisible();
    expect(post).toHaveBeenCalledWith(detailUrl, { ad_draft_ids: [draftId], aids: [], ad_group_ids: [] });
    expect(screen.getByRole('combobox', { name: 'Platform' })).toHaveValue('tiktok');
    fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '1' } });
    const first = screen.getByRole('button', { name: 'Generate 1 variation' });
    fireEvent.click(first);
    const more = await screen.findByRole('button', { name: 'Generate 1 more' });
    post.mockResolvedValueOnce({ data: {} })
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 404, data: { detail: unavailable } } });
    fireEvent.click(more);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(unavailable));
    expect(screen.getByText('Saved variation')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry submission' })).not.toBeInTheDocument();
    const bodies = post.mock.calls.filter(([url]) => url === `${draftsUrl}generate/`).map(([, body]) => body);
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body).toMatchObject({ project_id: 1, source_mode: 'existing', platform: 'tiktok', count: 1, tiktok_draft_id: draftId });
      expect(body).not.toHaveProperty('ad_text');
      expect(body).not.toHaveProperty('base_copy', expect.anything());
      expect(body).not.toHaveProperty('creative_id', expect.anything());
    }

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Custom content' }), { button: 0 });
    expect(first).toBeEnabled();
    fireEvent.click(first);
    await waitFor(() => expect(post).toHaveBeenLastCalledWith(`${draftsUrl}generate/`, expect.objectContaining({ source_mode: 'custom' }), expect.anything()));
    expect(post.mock.calls[post.mock.calls.length - 1][1]).not.toHaveProperty('tiktok_draft_id');
  });

  it.each([
    ['Django inaccessible response', { response: { status: 400, data: { error: 'No valid ad_draft_ids/aids/ad_group_ids found or accessible' } } }, unavailable],
    ['expired session', { response: { status: 401, data: { detail: 'Authentication required' } } }, 'Authentication required'],
    ['network failure', new Error('Network Error'), 'Network Error'],
  ] as const)('disables Existing generation with the appropriate message on %s', async (_case, error, message) => {
    const post = jest.spyOn(api, 'post').mockRejectedValue(error);
    render(<VariationsStudioPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    const button = screen.getByRole('button', { name: 'Generate 10 variations' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('disables generation when the draft has no caption', async () => {
    jest.spyOn(api, 'post').mockResolvedValue(detail({ ...source, ad_text: '  ' }));
    render(<VariationsStudioPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Add ad text to the TikTok draft before generating variations.');
    expect(screen.getByRole('button', { name: 'Generate 10 variations' })).toBeDisabled();
  });

  it('clears the preview and ignores late draft and batch responses after navigation', async () => {
    const slowId = 'ab123456-1234-1234-1234-123456789abc';
    let resolveSlow!: () => void;
    const slow = new Promise<void>(resolve => { resolveSlow = resolve; });
    let poll: AbortSignal | undefined;
    jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
      if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
      if (url === `${draftsUrl}generate/`) {
        const { batch_id, platform } = body as GenerateVariationRequest;
        jest.mocked(api.get).mockImplementationOnce(async (_, config) => {
          poll = config?.signal as AbortSignal;
          await slow;
          return { data: { ...failedBatch, batch_id, platform, status: 'failed', count_completed: 2, error: 'Late batch' } };
        });
        return { status: 202, data: { batch_id } };
      }
      const [id] = (body as { ad_draft_ids: string[] }).ad_draft_ids;
      if (id === slowId) await slow;
      return detail({ ...source, id, ad_text: id, call_to_action: id === draftId ? null : '' });
    });
    const { rerender } = render(<VariationsStudioPage />);
    expect(await screen.findByText('Off')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate 2 variations' }));
    await waitFor(() => expect(poll?.aborted).toBe(false));
    mockStudioSearch = `tiktok_draft=${slowId}`;
    rerender(<VariationsStudioPage />);
    expect(poll?.aborted).toBe(true);
    expect(screen.queryByText(draftId)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Generate 10 variations' })).toBeDisabled();
    mockStudioSearch = `tiktok_draft=${otherId}`;
    rerender(<VariationsStudioPage />);
    expect(await screen.findByText('Dynamic')).toBeVisible();
    await act(async () => { resolveSlow(); });
    expect(screen.getByText(otherId)).toBeVisible();
    expect(screen.queryByText(slowId)).not.toBeInTheDocument();
    expect(screen.queryByText('Late batch')).not.toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('retains the Meta creative link when TikTok is selected as output', async () => {
    mockStudioSearch = 'creative=42';
    jest.mocked(api.get).mockImplementation(async url => {
      if (url === platformsUrl) return { data: { platforms: [platforms[0], tiktok] } };
      if (url === '/api/meta_ads/creatives/42/') return { data: { id: 42, title: 'Meta source headline' } };
      throw new Error(`Unexpected GET ${url}`);
    });
    const post = jest.spyOn(api, 'post').mockImplementation(async (url, body) => {
      if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
      if (url === `${draftsUrl}generate/`) return acceptDraft(body, generated);
      throw new Error(`Unexpected POST ${url}`);
    });
    render(<VariationsStudioPage />);
    expect(await screen.findByText('Meta source headline')).toBeVisible();
    const platform = screen.getByRole('combobox', { name: 'Platform' });
    expect(platform).toHaveValue('meta');
    fireEvent.change(platform, { target: { value: 'tiktok' } });
    fireEvent.change(screen.getByLabelText('Custom count'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate 1 variation' }));
    await screen.findByText('Saved variation');
    expect(post).toHaveBeenLastCalledWith(`${draftsUrl}generate/`, expect.objectContaining({ creative_id: 42, platform: 'tiktok', source_mode: 'existing' }), expect.anything());
    expect(post.mock.calls[post.mock.calls.length - 1][1]).not.toHaveProperty('tiktok_draft_id');
  });

  it('labels only Existing rows with no Meta creative and a complete TikTok reference', async () => {
    mockStudioSearch = '';
    jest.spyOn(api, 'post').mockResolvedValue({ data: {} });
    const source_ref = `tiktok_draft:${draftId}`;
    const row = { ...generated, source_ref, created_at: '2026-01-01T00:00:00Z' };
    const rows = [
      row, { ...row, id: 8, creative: 42 }, { ...row, id: 9, source_mode: 'custom' },
      { ...row, id: 10, source_ref: source_ref + '-extra' },
    ];
    jest.mocked(api.get).mockResolvedValueOnce({ data: { platforms: [tiktok] } })
      .mockResolvedValueOnce({ data: { results: rows, count: rows.length } });
    render(<VariationsStudioPage />);
    await screen.findByRole('textbox', { name: 'Ad text' });
    fireEvent.click(screen.getByRole('button', { name: 'AI Drafts' }));
    const [native, meta, custom, malformed] = await screen.findAllByRole('article');
    expect(within(native).getByText('TikTok draft')).toBeVisible();
    expect(within(native).queryByRole('link')).not.toBeInTheDocument();
    expect(native).not.toHaveTextContent(source_ref);
    expect(within(meta).getByRole('link', { name: 'Creative detail' })).toBeVisible();
    for (const other of [meta, custom, malformed]) {
      expect(other).not.toHaveTextContent('TikTok draft');
      expect(other).toHaveTextContent(source_ref);
    }
  });
});
