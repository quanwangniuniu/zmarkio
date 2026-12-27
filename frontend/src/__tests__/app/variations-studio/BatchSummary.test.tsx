import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import toast from 'react-hot-toast';
import VariationsStudioPage from '@/app/(project)/variations-studio/page';
import api from '@/lib/api';
import type { StudioPlatformSpec } from '@/types/adCopyVariation';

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
jest.mock('@/lib/projectStore', () => ({
  useProjectStore: (select: (state: { activeProject: { id: number }; hasHydrated: boolean }) => unknown) =>
    select({ activeProject: { id: 1 }, hasHydrated: true }),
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
    cta: { kind: 'enum', field: 'cta', values: ['SHOP_NOW'] },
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
const textDraft = {
  id: 8, slug: 'saved-main-line', platform: 'text_only', status: 'draft', source_mode: 'custom',
  batch_id: 'batch-2', hook: '', headline: '', description: '', cta: '',
  fields: { main_line: 'Saved main line', tagline: 'Saved tagline' },
};

const failedBatch = {
  batch_id: 'batch-1', count_requested: 2, count_succeeded: 0, count_failed: 2,
  results: [], failed_indices: [0, 1],
};
const headlineFailure = {
  index: 1, violations: [{ field: 'headline', rule: 'max_chars', actual: 43, limit: 40 }],
};

async function generate(status: 200 | 502, data: unknown) {
  jest.spyOn(api, 'post').mockImplementation(async url => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    if (url !== '/api/ad_copy_variation/variations/generate/') throw new Error(`Unexpected POST ${url}`);
    const response = { data, status };
    if (status === 502) return Promise.reject({ isAxiosError: true, response });
    return response;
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
  jest.spyOn(api, 'get').mockImplementation(async url => {
    if (url === platformsUrl) return { data: { platforms } };
    throw new Error(`Unexpected GET ${url}`);
  });
});

afterEach(() => {
  mockStudioSearch = '';
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it('shows the original failed item number beside a saved card on partial success', async () => {
  const container = await generate(200, {
    ...failedBatch, count_succeeded: 1, count_failed: 1, failed_indices: [1],
    results: [metaDraft],
    field_failures: [headlineFailure],
  });

  expect(screen.getByRole('article')).toHaveTextContent('Saved headline');
  expect(container).toHaveTextContent('1 of 2 succeeded. 1 failed. Click “Generate 2 more” to retry.');
  expect(container).toHaveTextContent(/Item 2 in this batch was not saved.*headline: 43 characters \(maximum 40\)/i);
});

it('shows each failed item and both hook limits on a 502 without cards', async () => {
  await generate(502, {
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

it('shows the provider error alongside a field failure on a mixed 502', async () => {
  const container = await generate(502, {
    ...failedBatch, error: 'Ollama disconnected', field_failures: [headlineFailure],
  });

  expect(screen.getByText('Ollama disconnected')).toBeInTheDocument();
  expect(container).toHaveTextContent(/Item 2 in this batch was not saved.*headline: 43 characters \(maximum 40\)/i);
});

it('shows the readable details for an item with an unfamiliar rule', async () => {
  await generate(502, {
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
  const container = await generate(502, { ...failedBatch, error });

  expect(screen.getByText(error)).toBeInTheDocument();
  expect(toast.error).toHaveBeenCalledWith(error);
  expect(container).not.toHaveTextContent('0 of 2 succeeded');
  expect(container).not.toHaveTextContent(/Item \d+ in this batch/i);
});

it('shows the counts and retry hint when there are no failure details', async () => {
  const container = await generate(502, failedBatch);

  expect(container).toHaveTextContent('0 of 2 succeeded. 2 failed. Click “Generate 2 more” to retry.');
  expect(container).not.toHaveTextContent(/Item \d+ in this batch/i);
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
  await generate(200, { ...failedBatch, count_succeeded: 1, count_failed: 1, failed_indices: [1], results: [metaDraft] });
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
  const post = jest.spyOn(api, 'post').mockImplementation(async url => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    const draft = drafts.shift();
    if (url !== `${draftsUrl}generate/` || !draft) throw new Error(`Unexpected POST ${url}`);
    return { data: {
      batch_id: draft.batch_id, count_requested: 1, count_succeeded: 1,
      count_failed: 0, results: [draft], failed_indices: [],
    } };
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
  const post = jest.spyOn(api, 'post').mockImplementation(async url => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    if (url === `${draftsUrl}generate/`) return { data: {
      batch_id: textDraft.batch_id, count_requested: 1, count_succeeded: 1,
      count_failed: 0, results: [textDraft], failed_indices: [],
    } };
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

it('follows the latest batch across platforms and resets the batch and page on a manual platform change', async () => {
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
  expect(platform).toHaveValue(textDraft.platform);
  expect(screen.getByText(textDraft.batch_id)).toBeVisible();
  expect(screen.getByText(/page 2 of 2/)).toBeVisible();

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
  const batch = { ...failedBatch, count_requested: 1, count_succeeded: 1, count_failed: 0, failed_indices: [], results: [generated] };
  const detail = (...rows: object[]) => ({ data: { data: { ad_drafts: rows, ad_groups: [] } } });

  beforeEach(() => {
    mockStudioSearch = `tiktok_draft=${draftId}`;
    jest.mocked(api.get).mockResolvedValue({ data: { platforms: [platforms[0], tiktok] } });
  });

  it('submits the previewed draft for both generation actions and reports a source error', async () => {
    const post = jest.spyOn(api, 'post').mockImplementation(async url => {
      if (url === detailUrl) return detail(source);
      if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
      if (url === `${draftsUrl}generate/`) return { data: batch };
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
      .mockRejectedValueOnce({ response: { status: 404, data: { detail: unavailable } } });
    fireEvent.click(more);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(unavailable));
    expect(screen.getByText('Saved variation')).toBeVisible();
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

  it('clears the old preview when navigating and ignores a late response for a previous draft', async () => {
    const slowId = 'ab123456-1234-1234-1234-123456789abc';
    let resolveSlow!: () => void;
    const slow = new Promise<void>(resolve => { resolveSlow = resolve; });
    jest.spyOn(api, 'post').mockImplementation(async (_url, body) => {
      const [id] = (body as { ad_draft_ids: string[] }).ad_draft_ids;
      if (id === slowId) await slow;
      return detail({ ...source, id, ad_text: id, call_to_action: id === draftId ? null : '' });
    });
    const { rerender } = render(<VariationsStudioPage />);
    expect(await screen.findByText('Off')).toBeVisible();
    mockStudioSearch = `tiktok_draft=${slowId}`;
    rerender(<VariationsStudioPage />);
    expect(screen.queryByText(draftId)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Generate 10 variations' })).toBeDisabled();
    mockStudioSearch = `tiktok_draft=${otherId}`;
    rerender(<VariationsStudioPage />);
    expect(await screen.findByText('Dynamic')).toBeVisible();
    await act(async () => { resolveSlow(); });
    expect(screen.getByText(otherId)).toBeVisible();
    expect(screen.queryByText(slowId)).not.toBeInTheDocument();
  });

  it('retains the Meta creative link when TikTok is selected as output', async () => {
    mockStudioSearch = 'creative=42';
    jest.mocked(api.get).mockImplementation(async url => {
      if (url === platformsUrl) return { data: { platforms: [platforms[0], tiktok] } };
      if (url === '/api/meta_ads/creatives/42/') return { data: { id: 42, title: 'Meta source headline' } };
      throw new Error(`Unexpected GET ${url}`);
    });
    const post = jest.spyOn(api, 'post').mockResolvedValue({ data: batch });
    render(<VariationsStudioPage />);
    expect(await screen.findByText('Meta source headline')).toBeVisible();
    const platform = screen.getByRole('combobox', { name: 'Platform' });
    expect(platform).toHaveValue('meta');
    fireEvent.change(platform, { target: { value: 'tiktok' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate 10 variations' }));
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
