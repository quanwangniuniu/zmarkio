import React, { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import DecisionOptionsSection from '@/components/decisions/detail/DecisionOptionsSection';
import type { DecisionOptionDraft } from '@/types/decision';

// Stand in for the decision service: it rejects blank text and duplicate orders,
// and replaces all options with new ids on every save (delete + insert).
let nextId = 100;
function Harness({ initial, onSave }: { initial: DecisionOptionDraft[]; onSave: jest.Mock }) {
  const [value, setValue] = useState(initial);
  return (
    <DecisionOptionsSection
      value={value}
      editable
      onSave={async (next) => {
        onSave(next);
        if (next.some((o) => !o.text.trim())) throw new Error('Option text cannot be empty.');
        if (new Set(next.map((o) => o.order)).size !== next.length) throw new Error('Option order must be unique.');
        setValue(next.map(({ text, isSelected, order }) => ({ id: nextId++, text, isSelected, order })));
      }}
    />
  );
}

const twoOptions = (): DecisionOptionDraft[] => [
  { id: 1, text: 'A', isSelected: true, order: 0 },
  { id: 2, text: 'B', isSelected: false, order: 1 },
];
const fields = () => screen.getAllByRole('textbox') as HTMLTextAreaElement[];
const sent = (onSave: jest.Mock, call = 0) =>
  (onSave.mock.calls[call][0] as DecisionOptionDraft[]).map((o) => [o.text, o.isSelected, o.order]);

describe('DecisionOptionsSection blank option text', () => {
  it('does not save when Add option is clicked', async () => {
    const onSave = jest.fn();
    render(<Harness initial={twoOptions()} onSave={onSave} />);

    fireEvent.click(screen.getByText('Add option'));
    expect(fields()).toHaveLength(3);
    await act(async () => {
      fireEvent.blur(fields()[2]);
    });

    expect(onSave).not.toHaveBeenCalled();
  });

  it('saves a new option once it has text, with contiguous orders', async () => {
    const onSave = jest.fn();
    render(<Harness initial={twoOptions()} onSave={onSave} />);

    fireEvent.click(screen.getByText('Add option'));
    fireEvent.change(fields()[2], { target: { value: 'C' } });
    await act(async () => {
      fireEvent.blur(fields()[2]);
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(sent(onSave)).toEqual([
      ['A', true, 0],
      ['B', false, 1],
      ['C', false, 2],
    ]);
  });

  it('does not save a saved option the user cleared', async () => {
    const onSave = jest.fn();
    render(<Harness initial={twoOptions()} onSave={onSave} />);

    fireEvent.change(fields()[1], { target: { value: '   ' } });
    await act(async () => {
      fireEvent.blur(fields()[1]);
    });

    expect(onSave).not.toHaveBeenCalled();
  });

  it('leaves out a new blank row when another option is selected', async () => {
    const onSave = jest.fn();
    render(<Harness initial={twoOptions()} onSave={onSave} />);

    fireEvent.click(screen.getByText('Add option'));
    await act(async () => {
      fireEvent.click(screen.getAllByLabelText('Mark as selected')[0]);
    });

    expect(sent(onSave)).toEqual([
      ['A', false, 0],
      ['B', true, 1],
    ]);
  });

  it('sends the saved text for a cleared option when another option is deleted', async () => {
    const onSave = jest.fn();
    render(
      <Harness
        initial={[...twoOptions(), { id: 3, text: 'C', isSelected: false, order: 2 }]}
        onSave={onSave}
      />,
    );

    fireEvent.change(fields()[1], { target: { value: '' } });
    await act(async () => {
      fireEvent.click(screen.getAllByLabelText('Delete option')[2]);
    });

    expect(sent(onSave)).toEqual([
      ['A', true, 0],
      ['B', false, 1],
    ]);
  });

  it('drops a blank option saved before validation existed', async () => {
    const onSave = jest.fn();
    render(
      <Harness
        initial={[...twoOptions(), { id: 3, text: '', isSelected: false, order: 2 }]}
        onSave={onSave}
      />,
    );

    await act(async () => {
      fireEvent.click(screen.getAllByLabelText('Mark as selected')[0]);
    });

    expect(sent(onSave)).toEqual([
      ['A', false, 0],
      ['B', true, 1],
    ]);
  });
});

describe('DecisionOptionsSection new option field', () => {
  it('puts the saved text back when an option is cleared', async () => {
    const onSave = jest.fn();
    render(<Harness initial={twoOptions()} onSave={onSave} />);

    fireEvent.change(fields()[1], { target: { value: '' } });
    await act(async () => {
      fireEvent.blur(fields()[1]);
    });

    expect(fields()[1].value).toBe('B');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('saves the new option on blur and closes the field', async () => {
    const onSave = jest.fn();
    render(<Harness initial={twoOptions()} onSave={onSave} />);

    fireEvent.click(screen.getByText('Add option'));
    const input = screen.getByLabelText('New option');
    fireEvent.change(input, { target: { value: 'C' } });
    await act(async () => {
      fireEvent.blur(input);
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(fields().map((f) => f.value)).toEqual(['A', 'B', 'C']);
    expect(screen.queryByLabelText('New option')).not.toBeInTheDocument();
  });

  it('keeps the new option text when another save comes back', async () => {
    const onSave = jest.fn();
    render(<Harness initial={twoOptions()} onSave={onSave} />);

    fireEvent.click(screen.getByText('Add option'));
    fireEvent.change(screen.getByLabelText('New option'), { target: { value: 'C draft' } });
    await act(async () => {
      fireEvent.click(screen.getAllByLabelText('Mark as selected')[0]);
    });

    expect((screen.getByLabelText('New option') as HTMLTextAreaElement).value).toBe('C draft');
  });
});

describe('DecisionOptionsSection option counter', () => {
  it('shows the count from 900 characters up to the limit', () => {
    render(<Harness initial={twoOptions()} onSave={jest.fn()} />);

    fireEvent.change(fields()[1], { target: { value: 'a'.repeat(899) } });
    expect(screen.queryByText('899/1000')).not.toBeInTheDocument();

    fireEvent.change(fields()[1], { target: { value: 'a'.repeat(900) } });
    expect(screen.getByText('900/1000')).toBeInTheDocument();

    fireEvent.change(fields()[1], { target: { value: 'a'.repeat(1000) } });
    expect(screen.getByText('1000/1000')).toBeInTheDocument();
  });
});
