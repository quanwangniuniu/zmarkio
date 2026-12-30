import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DecisionOptionsSection from '@/components/decisions/detail/DecisionOptionsSection';

const saved = [{ text: 'A', isSelected: true, order: 0 }];

it('does not save a new option until it has text', async () => {
  const onSave = jest.fn();
  render(<DecisionOptionsSection value={saved} editable onSave={onSave} />);

  fireEvent.click(screen.getByRole('button', { name: 'Add option' }));
  expect(onSave).not.toHaveBeenCalled();

  const input = screen.getByPlaceholderText('Option 2');
  fireEvent.change(input, { target: { value: 'B' } });
  fireEvent.blur(input);

  await waitFor(() => expect(onSave).toHaveBeenCalledWith([
    { text: 'A', isSelected: true, order: 0 },
    { text: 'B', isSelected: false, order: 1 },
  ]));
});

it('saves edits to other options and drops the blank one', async () => {
  const onSave = jest.fn();
  render(<DecisionOptionsSection value={saved} editable onSave={onSave} />);

  fireEvent.click(screen.getByRole('button', { name: 'Add option' }));
  const input = screen.getByPlaceholderText('Option 1');
  fireEvent.change(input, { target: { value: 'A edited' } });
  fireEvent.blur(input);

  await waitFor(() => expect(onSave).toHaveBeenCalledWith([{ text: 'A edited', isSelected: true, order: 0 }]));
});

it('limits option text to 1000 characters', () => {
  render(<DecisionOptionsSection value={saved} editable onSave={jest.fn()} />);
  expect(screen.getByPlaceholderText('Option 1')).toHaveAttribute('maxlength', '1000');
});
