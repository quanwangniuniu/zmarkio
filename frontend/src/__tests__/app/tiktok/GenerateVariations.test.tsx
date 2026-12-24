import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import TikTokPage from '@/app/(project)/tiktok/page';
import {
  getBriefInfoList, getCreationDetail, saveAdDraft,
  type CreationDetailResponse, type SaveAdDraftResponse,
} from '@/lib/api/tiktokApi';

const mockPush = jest.fn();
const mockBuildUrl = (path: string) => `/agency/summer${path}`;
let mockProject: { id: number } | null;

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/lib/buildUrl', () => ({ useBuildUrl: () => mockBuildUrl }));
jest.mock('@/lib/projectStore', () => ({
  useProjectStore: (select: (state: { activeProject: typeof mockProject }) => unknown) =>
    select({ activeProject: mockProject }),
}));
jest.mock('@/lib/api/tiktokApi', () => ({
  getBriefInfoList: jest.fn(), getCreationDetail: jest.fn(), saveAdDraft: jest.fn(),
}));
jest.mock('react-hot-toast', () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
jest.mock('@/components/auth/ProtectedRoute', () => ({
  ProtectedRoute: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock('@/components/dashboard/DashboardLayout', () => ({
  __esModule: true, default: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock('@/components/ads-draft/CampaignScopeBanner', () => () => null);
jest.mock('@/components/ads-draft/SharePreviewModal', () => () => null);
jest.mock('@/components/ads-draft/tiktok/MediaLibraryDialog', () => () => null);
jest.mock('@/components/tiktok/TiktokPreview', () => () => null);
jest.mock('@/components/tasks/detail/BrandDialog', () => () => null);

const draftA = 'a1204571-3733-4377-b47c-0ae7095c7725';
const draftB = '29d8df90-3b33-4dbf-957e-800777134191';
const groupId = '18bc803e-da99-43ec-9cfc-a1234efc1b25';
const drafts = [
  { id: draftA, name: 'Draft A', ad_draft_id: 'AD-1001' },
  { id: draftB, name: 'Draft B', ad_draft_id: 'AD-1002' },
];
const saved = { data: { 'ad-draft-id': [draftA] }, msg: 'success' };

function detail(id: string, text: string): CreationDetailResponse {
  return {
    ad_drafts: [{
      id, ad_draft_id: 'AD-1001', group_id: groupId, name: 'Video', ad_text: text,
      call_to_action: 'Sign up', creative_type: 'SINGLE_VIDEO', assets: [],
      preview: {}, status: 'DRAFT_SAVED', created_at: null, updated_at: null,
    }],
    ad_groups: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['performance'] });
  window.localStorage.clear();
  mockProject = { id: 7 };
  jest.clearAllMocks();
  jest.mocked(getBriefInfoList).mockResolvedValue({
    msg: 'success',
    data: {
      total_groups: 1, limit_groups: 100, offset_groups: 0,
      ad_group_brief_info_list: [{
        id: groupId, gid: 'G-1', name: 'Ads', create_timestamp: 0,
        creative_brief_info_item_list: drafts.map(draft => ({
          ...draft, creative_type: 'SINGLE_VIDEO', create_timestamp: 0, opt_status: 0,
        })),
      }],
    },
  });
  jest.mocked(getCreationDetail).mockReset().mockImplementation(async ({ ad_draft_ids }) => {
    const id = ad_draft_ids![0];
    return detail(id, id === draftA ? 'First caption' : 'Second caption');
  });
  jest.mocked(saveAdDraft).mockReset().mockResolvedValue(saved);
});

afterEach(() => { jest.useRealTimers(); });

async function openPage() {
  await act(async () => { render(<TikTokPage />); });
}

async function click(name: RegExp) {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
}

const generate = /generate variations/i;
const caption = () => screen.getByRole('textbox', { name: 'Ad text' });

function editCaption(value: string) {
  fireEvent.change(caption(), { target: { value } });
}

async function elapseAutosave() {
  await act(async () => { jest.advanceTimersByTime(2000); });
}

it('enables generation after loading a draft with a nonblank caption', async () => {
  const load = deferred<CreationDetailResponse>();
  jest.mocked(getCreationDetail).mockReturnValueOnce(load.promise);
  await openPage();
  await click(/Draft A/);
  expect(screen.getByRole('button', { name: generate })).toBeDisabled();
  await act(async () => { load.resolve(detail(draftA, '  ')); });
  expect(screen.getByRole('button', { name: generate })).toBeDisabled();
  editCaption('Ready to save');
  expect(screen.getByRole('button', { name: generate })).toBeEnabled();
});

it('saves the latest caption and CTA once before opening the project Studio with the UUID', async () => {
  const saving = deferred<SaveAdDraftResponse>();
  jest.mocked(saveAdDraft).mockReturnValueOnce(saving.promise);
  await openPage();
  await click(/Draft A/);
  await act(async () => { jest.advanceTimersByTime(100); });
  editCaption('Updated caption');
  await click(/Book now/i);
  await click(generate);
  await elapseAutosave();
  expect(saveAdDraft).toHaveBeenCalledTimes(1);
  expect(saveAdDraft).toHaveBeenCalledWith({
    adgroup_id: groupId,
    form_data_list: [expect.objectContaining({ id: draftA, ad_text: 'Updated caption', call_to_action: 'Book now' })],
  });
  expect(mockPush).not.toHaveBeenCalled();
  await act(async () => { saving.resolve(saved); });
  expect(mockPush).toHaveBeenCalledWith(`/agency/summer/variations-studio?tiktok_draft=${draftA}`);
  await elapseAutosave();
  expect(saveAdDraft).toHaveBeenCalledTimes(1);
});

it('keeps the selected draft open if saving fails', async () => {
  jest.mocked(saveAdDraft).mockRejectedValueOnce(new Error('Save failed'));
  await openPage();
  await click(/Draft A/);
  editCaption('Unsaved caption');
  await click(generate);
  expect(toast.error).toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
  expect(caption()).toHaveValue('Unsaved caption');
});

it('opens an unedited draft without overwriting changes in another tab', async () => {
  await openPage();
  await click(/Draft A/);
  await click(generate);
  expect(saveAdDraft).not.toHaveBeenCalled();
  expect(mockPush).toHaveBeenCalledWith(`/agency/summer/variations-studio?tiktok_draft=${draftA}`);
});

it('opens an already saved edit without saving it again', async () => {
  await openPage();
  await click(/Draft A/);
  await act(async () => { jest.advanceTimersByTime(100); });
  editCaption('Saved caption');
  await elapseAutosave();
  expect(saveAdDraft).toHaveBeenCalledTimes(1);
  await click(generate);
  await elapseAutosave();
  expect(saveAdDraft).toHaveBeenCalledTimes(1);
  expect(mockPush).toHaveBeenCalledTimes(1);
});

it('clears the selection when loading the next draft fails', async () => {
  await openPage();
  await click(/Draft A/);
  jest.mocked(getCreationDetail).mockRejectedValueOnce(new Error('Unavailable'));
  await click(/Draft B/);
  expect(screen.getByRole('button', { name: generate })).toBeDisabled();
  expect(screen.queryByRole('textbox', { name: 'Ad text' })).not.toBeInTheDocument();
  await elapseAutosave();
  expect(saveAdDraft).not.toHaveBeenCalled();
});

it.each(['edit', 'switch'])('stays in the editor after a %s during the save for Studio', async change => {
  const saving = deferred<SaveAdDraftResponse>();
  jest.mocked(saveAdDraft).mockReturnValueOnce(saving.promise);
  await openPage();
  await click(/Draft A/);
  editCaption('Sending to Studio');
  await click(generate);
  expect(saveAdDraft).toHaveBeenCalledTimes(1);
  if (change === 'edit') editCaption('Later edit');
  else await click(/Draft B/);
  await act(async () => { saving.resolve(saved); });
  expect(mockPush).not.toHaveBeenCalled();
  expect(caption()).toHaveValue(change === 'edit' ? 'Later edit' : 'Second caption');
});

it('ignores a late detail response for the previously selected draft', async () => {
  const first = deferred<CreationDetailResponse>();
  jest.mocked(getCreationDetail).mockReturnValueOnce(first.promise);
  await openPage();
  await click(/Draft A/);
  await click(/Draft B/);
  expect(caption()).toHaveValue('Second caption');
  await act(async () => { first.resolve(detail(draftA, 'Stale first caption')); });
  expect(caption()).toHaveValue('Second caption');
});

it('ignores a stale failure while reloading the same draft', async () => {
  const first = deferred<CreationDetailResponse>();
  const latest = deferred<CreationDetailResponse>();
  jest.mocked(getCreationDetail).mockReturnValueOnce(first.promise);
  await openPage();
  await click(/Draft A/);
  await click(/Draft B/);
  jest.mocked(getCreationDetail).mockReturnValueOnce(latest.promise);
  await click(/Draft A/);
  await act(async () => { first.reject(new Error('Late failure')); });
  expect(screen.getByRole('button', { name: generate })).toBeDisabled();
  await act(async () => { latest.resolve(detail(draftA, 'Fresh caption')); });
  expect(caption()).toHaveValue('Fresh caption');
});

it('requires an active target project', async () => {
  mockProject = null;
  await openPage();
  await click(/Draft A/);
  expect(screen.getByRole('button', { name: generate })).toBeDisabled();
});
