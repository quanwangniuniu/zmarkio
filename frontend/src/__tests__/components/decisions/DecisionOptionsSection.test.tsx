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

it.each([
  ['longer than 1000 characters', 'x'.repeat(1001), 'Option text must be 1000 characters or fewer.'],
  ['cleared', '', 'Option text cannot be empty.'],
])('does not save an option whose text is %s', (_case, text, message) => {
  const onSave = jest.fn();
  render(<DecisionOptionsSection value={existing} editable onSave={onSave} />);
  const input = screen.getByPlaceholderText('Option 1');

  fireEvent.change(input, { target: { value: text } });
  fireEvent.blur(input);

  expect(screen.getByText(message)).toBeInTheDocument();
  expect(onSave).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: 'Shift spring budget' } });
  expect(screen.queryByText(message)).not.toBeInTheDocument();
  fireEvent.blur(input);
  expect(onSave).toHaveBeenCalledWith([{ ...existing[0], text: 'Shift spring budget' }]);
});

it('does not save a selection while another option is too long', () => {
  const onSave = jest.fn();
  render(<DecisionOptionsSection value={[...existing, { id: 2, text: 'Keep split', isSelected: false, order: 1 }]} editable onSave={onSave} />);

  fireEvent.change(screen.getByPlaceholderText('Option 1'), { target: { value: 'x'.repeat(1001) } });
  fireEvent.click(screen.getByRole('button', { name: 'Mark as selected' }));

  expect(screen.getByText('Option text must be 1000 characters or fewer.')).toBeInTheDocument();
  expect(onSave).not.toHaveBeenCalled();
});

it('saves once the invalid option is deleted', () => {
  const onSave = jest.fn();
  render(<DecisionOptionsSection value={[...existing, { id: 2, text: 'Keep split', isSelected: false, order: 1 }]} editable onSave={onSave} />);
  fireEvent.change(screen.getByPlaceholderText('Option 2'), { target: { value: '' } });
  fireEvent.blur(screen.getByPlaceholderText('Option 2'));
  expect(onSave).not.toHaveBeenCalled();

  fireEvent.click(screen.getAllByRole('button', { name: 'Delete option' })[1]);

  expect(screen.queryByText('Option text cannot be empty.')).not.toBeInTheDocument();
  expect(onSave).toHaveBeenCalledWith(existing);
});

it('leaves the check to the parent when skipTextCheck is set', () => {
  const onSave = jest.fn();
  render(<DecisionOptionsSection value={existing} editable onSave={onSave} skipTextCheck />);
  const input = screen.getByPlaceholderText('Option 1');

  fireEvent.change(input, { target: { value: 'x'.repeat(1001) } });
  fireEvent.blur(input);

  expect(onSave).toHaveBeenCalledWith([{ ...existing[0], text: 'x'.repeat(1001) }]);
  expect(screen.queryByText('Option text must be 1000 characters or fewer.')).not.toBeInTheDocument();
});
