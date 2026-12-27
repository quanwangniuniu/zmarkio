/** These platforms expose their fields before a generation prompt is available. */
export const selectionOnlyDefaults = {
  selectionOnly: true,
  promptIntro: '',
  promptFragment: '',
  promptVersion: '',
  aspectRatios: [],
  language: { mode: 'source', excludedFields: [] },
} as const;
