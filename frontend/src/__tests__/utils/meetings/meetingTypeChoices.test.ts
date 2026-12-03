import type { MeetingTypeConfig } from '@/types/orgCustomization';
import {
  isSystemMeetingType,
  meetingTypeChoices,
  meetingTypeValue,
} from '@/utils/meetings/meetingTypeChoices';

const config = (overrides: Partial<Record<string, Partial<MeetingTypeConfig>>> = {}): MeetingTypeConfig[] =>
  [
    ['planning', 'Planning'],
    ['client-meeting', 'Client Meeting'],
    ['stand-up', 'Stand-up'],
    ['review-retrospective', 'Review & Retrospective'],
    ['deployment-sync', 'Deployment Sync'],
  ].map(([key, default_label], order) => ({
    key,
    default_label,
    label: null,
    enabled: true,
    order,
    ...overrides[key],
  }));

describe('meetingTypeChoices', () => {
  it('returns every built-in type when the config is not loaded', () => {
    expect(meetingTypeChoices(undefined).map((c) => c.slug)).toEqual([
      'planning',
      'client-meeting',
      'stand-up',
      'review-retrospective',
      'deployment-sync',
    ]);
  });

  it('applies order and labels, and hides disabled types', () => {
    const choices = meetingTypeChoices(
      config({ 'stand-up': { label: 'Daily Sync', order: 0 }, planning: { order: 1 }, 'deployment-sync': { enabled: false } }),
    );

    expect(choices.map((c) => c.label)).toEqual([
      'Daily Sync',
      'Planning',
      'Client Meeting',
      'Review & Retrospective',
    ]);
    expect(choices[0]).toEqual({ slug: 'stand-up', value: 'Stand-up', label: 'Daily Sync' });
  });

  it('keeps a disabled type that a meeting already uses', () => {
    const choices = meetingTypeChoices(config({ 'stand-up': { enabled: false } }), 'stand-up');

    expect(choices.some((c) => c.slug === 'stand-up')).toBe(true);
  });
});

describe('meetingTypeValue', () => {
  it('sends the built-in value for a renamed type and passes custom labels through', () => {
    const choices = meetingTypeChoices(config({ 'stand-up': { label: 'Daily Sync' } }));

    expect(meetingTypeValue(choices, 'Daily Sync')).toBe('Stand-up');
    expect(meetingTypeValue(choices, 'Board Review')).toBe('Board Review');
  });
});

describe('isSystemMeetingType', () => {
  it('only matches built-in slugs', () => {
    expect(isSystemMeetingType('planning')).toBe(true);
    expect(isSystemMeetingType('board-review')).toBe(false);
  });
});
