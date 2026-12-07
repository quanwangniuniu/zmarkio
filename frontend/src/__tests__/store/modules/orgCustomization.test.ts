import { fetchSystemConfig, saveSystemConfig as putSystemConfig } from '@/lib/api/orgCustomizationApi';
import { makeStore } from '@/store';
import {
  loadSystemConfig,
  meetingTypeValue,
  saveSystemConfig,
  selectMeetingTypeChoices,
  selectMeetingTypeDraft,
  selectSystemConfig,
  selectSystemConfigSaving,
  updateMeetingTypeDraft,
} from '@/store/modules/orgCustomization';
import type { MeetingTypeConfig } from '@/types/orgCustomization';

jest.mock('@/lib/api/orgCustomizationApi', () => ({ fetchSystemConfig: jest.fn(), saveSystemConfig: jest.fn() }));

const fetchMock = fetchSystemConfig as jest.Mock;
const putMock = putSystemConfig as jest.Mock;
const config = (label: string) => ({ can_edit: true, navigation: { options: [{ label }] } });

describe('orgCustomization store module', () => {
  afterEach(() => jest.resetAllMocks());

  it('loads the system config for a project', async () => {
    fetchMock.mockResolvedValueOnce(config('Tasks'));
    const store = makeStore();

    await store.dispatch(loadSystemConfig(1));

    expect(fetchMock).toHaveBeenCalledWith(1);
    expect(selectSystemConfig(store.getState(), 1)).toEqual(config('Tasks'));
    expect(selectSystemConfig(store.getState(), 2)).toBeUndefined();
  });

  it('stores the saved config without loading it again', async () => {
    fetchMock.mockResolvedValueOnce(config('Tasks'));
    putMock.mockResolvedValueOnce(config('Jobs'));
    const store = makeStore();
    await store.dispatch(loadSystemConfig(1));

    const payload = { navigation: { options: [] } };
    const pending = store.dispatch(saveSystemConfig({ projectId: 1, config: payload as never }));
    expect(selectSystemConfigSaving(store.getState())).toBe(true);
    await pending;

    expect(putMock).toHaveBeenCalledWith(1, payload);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(selectSystemConfigSaving(store.getState())).toBe(false);
    expect(selectSystemConfig(store.getState(), 1)).toEqual(config('Jobs'));
  });

  it('keeps the stored config and returns the API message when a save fails', async () => {
    fetchMock.mockResolvedValueOnce(config('Tasks'));
    putMock.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 403, data: { detail: 'Organization admin or project owner access required.' } },
    });
    const store = makeStore();
    await store.dispatch(loadSystemConfig(1));

    await expect(store.dispatch(saveSystemConfig({ projectId: 1, config: {} as never })).unwrap()).rejects.toBe(
      'Organization admin or project owner access required.',
    );
    expect(selectSystemConfig(store.getState(), 1)).toEqual(config('Tasks'));
    expect(selectSystemConfigSaving(store.getState())).toBe(false);
  });
});

describe('orgCustomization meeting type config', () => {
  afterEach(() => jest.resetAllMocks());

  const meetingTypes = (overrides: Record<string, Partial<MeetingTypeConfig>> = {}): MeetingTypeConfig[] =>
    [
      ['planning', 'Planning'],
      ['client-meeting', 'Client Meeting'],
      ['stand-up', 'Stand-up'],
      ['review-retrospective', 'Review & Retrospective'],
    ].map(([key, default_label], order) => ({
      key,
      default_label,
      label: null,
      enabled: true,
      order,
      ...overrides[key],
    }));
  const withMeetingTypes = (types: MeetingTypeConfig[]) => ({ can_edit: true, meeting: { meeting_types: types } });

  const loadedStore = async (types: MeetingTypeConfig[]) => {
    fetchMock.mockResolvedValueOnce(withMeetingTypes(types));
    const store = makeStore();
    await store.dispatch(loadSystemConfig(1));
    return store;
  };

  it('returns every default type before the config is loaded', () => {
    expect(selectMeetingTypeChoices(makeStore().getState(), 1).map((c) => c.label)).toEqual([
      'Planning',
      'Client Meeting',
      'Stand-up',
      'Review & Retrospective',
    ]);
  });

  it('applies the loaded order and labels and hides disabled types', async () => {
    const store = await loadedStore(
      meetingTypes({
        'stand-up': { label: 'Daily Sync', order: 0 },
        planning: { order: 1 },
        'review-retrospective': { enabled: false },
      }),
    );

    const choices = selectMeetingTypeChoices(store.getState(), 1);

    expect(choices.map((c) => c.label)).toEqual(['Daily Sync', 'Planning', 'Client Meeting']);
    expect(choices[0]).toEqual({ slug: 'stand-up', value: 'Stand-up', label: 'Daily Sync' });
  });

  it('keeps a disabled type that a meeting already uses', async () => {
    const store = await loadedStore(meetingTypes({ 'stand-up': { enabled: false } }));

    expect(selectMeetingTypeChoices(store.getState(), 1).some((c) => c.slug === 'stand-up')).toBe(false);
    expect(selectMeetingTypeChoices(store.getState(), 1, 'stand-up').some((c) => c.slug === 'stand-up')).toBe(true);
  });

  it('updates the choices after a save without loading again', async () => {
    const store = await loadedStore(meetingTypes());
    putMock.mockResolvedValueOnce(withMeetingTypes(meetingTypes({ planning: { enabled: false } })));

    await store.dispatch(
      saveSystemConfig({ projectId: 1, config: { meeting: { meeting_types: meetingTypes({ planning: { enabled: false } }) } } }),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(selectMeetingTypeChoices(store.getState(), 1).some((c) => c.slug === 'planning')).toBe(false);
  });

  it('returns the same array while the config is unchanged', async () => {
    const store = await loadedStore(meetingTypes());

    expect(selectMeetingTypeChoices(store.getState(), 1)).toBe(selectMeetingTypeChoices(store.getState(), 1));
  });

  it('sends a renamed type with its default value and keeps custom labels', async () => {
    const store = await loadedStore(meetingTypes({ 'stand-up': { label: 'Daily Sync' } }));
    const choices = selectMeetingTypeChoices(store.getState(), 1);

    expect(meetingTypeValue(choices, 'Daily Sync')).toBe('Stand-up');
    expect(meetingTypeValue(choices, 'Board Review')).toBe('Board Review');
  });

  it('keeps System Config edits in a draft until they are saved', async () => {
    const store = await loadedStore(meetingTypes());

    store.dispatch(updateMeetingTypeDraft({ projectId: 1, key: 'stand-up', patch: { label: 'Daily Sync', enabled: false } }));

    const draftStandUp = selectMeetingTypeDraft(store.getState(), 1)?.find((t) => t.key === 'stand-up');
    expect(draftStandUp).toMatchObject({ label: 'Daily Sync', enabled: false });
    expect(selectMeetingTypeChoices(store.getState(), 1).some((c) => c.slug === 'stand-up')).toBe(true);
  });

  it('clears the draft once the config is saved', async () => {
    const store = await loadedStore(meetingTypes());
    const saved = meetingTypes({ 'stand-up': { enabled: false } });
    putMock.mockResolvedValueOnce(withMeetingTypes(saved));

    store.dispatch(updateMeetingTypeDraft({ projectId: 1, key: 'stand-up', patch: { enabled: false } }));
    await store.dispatch(
      saveSystemConfig({ projectId: 1, config: { meeting: { meeting_types: selectMeetingTypeDraft(store.getState(), 1) } } }),
    );

    expect(selectMeetingTypeDraft(store.getState(), 1)).toEqual(saved);
    expect(selectMeetingTypeChoices(store.getState(), 1).some((c) => c.slug === 'stand-up')).toBe(false);
  });

  it('drops an unsaved draft when the config is loaded again', async () => {
    const store = await loadedStore(meetingTypes());
    store.dispatch(updateMeetingTypeDraft({ projectId: 1, key: 'planning', patch: { label: 'Kickoff' } }));
    fetchMock.mockResolvedValueOnce(withMeetingTypes(meetingTypes()));

    await store.dispatch(loadSystemConfig(1));

    expect(selectMeetingTypeDraft(store.getState(), 1)?.find((t) => t.key === 'planning')?.label).toBeNull();
  });
});
