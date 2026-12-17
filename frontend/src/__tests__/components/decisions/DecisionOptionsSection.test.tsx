import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import DecisionOptionsSection from '@/components/decisions/detail/DecisionOptionsSection';

const existing = [{ id: 1, text: 'Shift budget', isSelected: true, order: 0 }];

function renderSection() {
  const onSave = jest.fn();
  render(<DecisionOptionsSection value={existing} editable onSave={onSave} />);
  fireEvent.click(screen.getByRole('button', { name: 'Add option' }));
  return onSave;
}

it('adds an empty option without saving it', () => {
  const onSave = renderSection();

  expect(screen.getByPlaceholderText('Option 2')).toHaveValue('');
  expect(onSave).not.toHaveBeenCalled();
});

it('does not save a new option that is left empty', () => {
  const onSave = renderSection();

  fireEvent.blur(screen.getByPlaceholderText('Option 2'));

  expect(onSave).not.toHaveBeenCalled();
});

it('saves the new option once it has text', () => {
  const onSave = renderSection();

  fireEvent.change(screen.getByPlaceholderText('Option 2'), { target: { value: 'Keep split' } });
  fireEvent.blur(screen.getByPlaceholderText('Option 2'));

  expect(onSave).toHaveBeenCalledWith([...existing, { text: 'Keep split', isSelected: false, order: 1 }]);
});
