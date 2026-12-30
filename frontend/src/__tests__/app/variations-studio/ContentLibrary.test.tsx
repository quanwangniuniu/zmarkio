import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import toast from 'react-hot-toast';
import ContentLibraryPage from '@/app/(project)/variations-studio/library/page';
import api from '@/lib/api';
import type { StudioPlatformSpec } from '@/types/adCopyVariation';

jest.mock('@/components/auth/ProtectedRoute', () => ({
  ProtectedRoute: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock('@/components/dashboard/DashboardLayout', () => ({
  __esModule: true,
  default: ({ children }: React.PropsWithChildren) => children,
}));
let mockSearch = '';
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockSearch) }));
jest.mock('@/lib/buildUrl', () => ({ useBuildUrl: () => (path: string) => path }));
jest.mock('@/lib/projectStore', () => ({
  useProjectStore: (select: (state: { activeProject: { id: number }; hasHydrated: boolean }) => unknown) =>
    select({ activeProject: { id: 1 }, hasHydrated: true }),
}));
jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: Object.assign(jest.fn(), { error: jest.fn(), success: jest.fn() }),
}));

const BASE = '/api/ad_copy_variation/library';
const platforms: StudioPlatformSpec[] = [{
  id: 'meta', display_name: 'Meta', supports_copy_writes: true,
  fields: ['Hook', 'Headline', 'Description', 'CTA'].map(label => ({
    key: label.toLowerCase(), label, required: true, type: 'string', limits: {},
  })),
  cta: { kind: 'enum', field: 'cta', values: ['SHOP_NOW'] },
}];
const stamp = { project_id: 1, created_by_id: 2, created_at: '2026-12-15T00:00:00Z', updated_at: '2026-12-15T00:00:00Z' };
const pattern = {
  ...stamp, id: 5, source_id: 3, name: 'Question hook', description: 'Ask, then answer', tags: ['hook'],
};
const source = {
  ...stamp, id: 3, url: 'https://example.test/post', platform: 'tiktok', title: 'Viral post',
  analysis: { notes: 'Fast cuts' }, patterns: [pattern], similar_content: [],
};
const content = {
  ...stamp, id: 9, pattern_id: 5, parent_id: null, brief: 'Running shoe launch', platform: 'meta',
  body: { cta: 'SHOP_NOW', hook: 'Ever run on air?', headline: 'Meet Cloud', description: 'Light, fast and dry' }, score: 74.5, evaluation: { notes: 'Strong hook' },
  validation_warning: { field: 'cta', rule: 'cta_fallback', replacement: 'SHOP_NOW' },
  model_name: 'qwen', pattern, source, parent: null, versions: [],
};

let get: jest.SpyInstance;
let post: jest.SpyInstance;

beforeEach(() => {
  mockSearch = '';
  jest.spyOn(api, 'delete').mockRejectedValue({
    response: { status: 409, data: { error: 'This source still has linked items (patterns: 1). Delete those first.' } },
  });
  post = jest.spyOn(api, 'post').mockImplementation(async (url: string) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    if (url === `${BASE}/patterns/5/apply/`) return { data: content };
    throw new Error(`Unexpected POST ${url}`);
  });
  get = jest.spyOn(api, 'get').mockImplementation(async (url: string) => {
    if (url === '/api/ad_copy_variation/platforms/') return { data: { platforms } };
    if (url === `${BASE}/sources/`) return { data: { count: 1, page: 1, page_size: 20, results: [source] } };
    if (url === `${BASE}/patterns/`) return { data: { count: 1, page: 1, page_size: 20, results: [pattern] } };
    if (url === `${BASE}/contents/`) return { data: { count: 1, page: 1, page_size: 20, results: [content] } };
    if (url === `${BASE}/sources/3/`) return { data: source };
    if (url === `${BASE}/patterns/5/`) return { data: { ...pattern, source, contents: [] } };
    if (url === `${BASE}/contents/9/`) return { data: content };
    throw new Error(`Unexpected GET ${url}`);
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('opens a source with its linked patterns and follows the link', async () => {
  render(<ContentLibraryPage />);

  fireEvent.click(await screen.findByText('Viral post'));
  expect(await screen.findByText('Fast cuts')).toBeInTheDocument();
  expect(get).toHaveBeenCalledWith(`${BASE}/sources/`, { params: { project_id: 1, page: 1, page_size: 20 } });

  const link = screen.getByRole('link', { name: 'Question hook' });
  expect(link).toHaveAttribute('href', '/variations-studio/library?kind=patterns&id=5');
  expect(link).toHaveAttribute('target', '_blank');
});

it('opens the item named in the URL', async () => {
  mockSearch = 'kind=patterns&id=5';
  render(<ContentLibraryPage />);

  expect(await screen.findByText('Ask, then answer')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Viral patterns' })).toHaveAttribute('aria-current', 'page');
});

it('shows more of a long description', async () => {
  jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(120);
  jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60);
  render(<ContentLibraryPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generated content' }));
  fireEvent.click(await screen.findByText('Ever run on air?'));

  expect(await screen.findByText('Light, fast and dry')).toHaveClass('line-clamp-3');
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
  expect(screen.getByText('Light, fast and dry')).not.toHaveClass('line-clamp-3');
  expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
});

it('applies a saved pattern to a new brief and opens the result', async () => {
  render(<ContentLibraryPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Viral patterns' }));
  fireEvent.click(await screen.findByText('Question hook'));

  fireEvent.change(await screen.findByPlaceholderText('Describe the new product or campaign brief'), {
    target: { value: 'Running shoe launch' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }));

  await waitFor(() => expect(post).toHaveBeenCalledWith(
    `${BASE}/patterns/5/apply/`, { brief: 'Running shoe launch', platform: 'meta' }, expect.any(Object),
  ));
  expect(await screen.findByText('Brief: Running shoe launch')).toBeInTheDocument();
  expect(screen.getByText('Score: 74.5 / 100')).toBeInTheDocument();
  expect(screen.getByText('Strong hook')).toBeInTheDocument();
  expect(screen.getByText('CTA').parentElement).toHaveTextContent('Studio replaced an unsupported CTA with SHOP_NOW during generation.');
  expect(screen.getByRole('heading', { name: 'Ever run on air?' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Generated content' })).toHaveAttribute('aria-current', 'page');
});

it('sends one generation per click burst and keeps the brief when it fails', async () => {
  let fail: (reason: unknown) => void = () => {};
  post.mockImplementation(async (url: string) => {
    if (url === '/api/ad_copy_variation/initialize/') return { data: {} };
    return new Promise((_, reject) => { fail = reject; });
  });
  render(<ContentLibraryPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Viral patterns' }));
  fireEvent.click(await screen.findByText('Question hook'));
  const brief = await screen.findByPlaceholderText('Describe the new product or campaign brief');
  fireEvent.change(brief, { target: { value: 'Running shoe launch' } });

  const generate = screen.getByRole('button', { name: 'Generate' });
  fireEvent.click(generate);
  fireEvent.click(generate);
  expect(post.mock.calls.filter(([url]) => url === `${BASE}/patterns/5/apply/`)).toHaveLength(1);
  expect(generate).toBeDisabled();

  fail({ response: { status: 502, data: { error: 'Generation failed. Please try again.' } } });
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Generation failed. Please try again.'));
  expect(brief).toHaveValue('Running shoe launch');
  expect(generate).toBeEnabled();
});

it('shows why a source cannot be deleted', async () => {
  render(<ContentLibraryPage />);
  fireEvent.click(await screen.findByText('Viral post'));
  fireEvent.click(await screen.findByRole('button', { name: /Delete/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));

  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
    'This source still has linked items (patterns: 1). Delete those first.',
  ));
});
