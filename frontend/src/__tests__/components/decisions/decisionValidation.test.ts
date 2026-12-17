import { decisionFieldError, decisionOptionsError } from '@/components/decisions/decisionValidation';

const confidenceError = 'Confidence must be between 1 and 5.';

it.each([
  ['title', '256 characters', 'x'.repeat(256), 'Title must be 255 characters or fewer.'],
  ['confidenceScore', '0', 0, confidenceError],
  ['confidenceScore', '6', 6, confidenceError],
  ['confidenceScore', '2.5', 2.5, confidenceError],
  ['optionText', 'empty text', '', 'Option text cannot be empty.'],
  ['optionText', 'spaces only', '   ', 'Option text cannot be empty.'],
  ['optionText', '1001 characters', 'x'.repeat(1001), 'Option text must be 1000 characters or fewer.'],
] as const)('%s rejects %s', (field, _label, value, message) => {
  expect(decisionFieldError(field, value)).toBe(message);
});

it.each([
  ['title', '255 characters', 'x'.repeat(255)],
  ['title', 'an empty title', ''],
  ['confidenceScore', '1', 1],
  ['confidenceScore', '5', 5],
  ['confidenceScore', 'no confidence', null],
  ['optionText', '1000 characters', 'x'.repeat(1000)],
] as const)('%s accepts %s', (field, _label, value) => {
  expect(decisionFieldError(field, value)).toBe('');
});

it('returns the first invalid option error', () => {
  expect(decisionOptionsError([{ text: 'Shift budget', isSelected: false, order: 0 }])).toBe('');
  expect(decisionOptionsError([
    { text: 'Shift budget', isSelected: false, order: 0 },
    { text: '', isSelected: false, order: 1 },
  ])).toBe('Option text cannot be empty.');
});
