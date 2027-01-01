import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DecisionReviewDialog from '@/components/decisions/detail/DecisionReviewDialog';

const onOpenChange = jest.fn();
const onConfirm = jest.fn();

const renderDialog = () =>
  render(<DecisionReviewDialog open onOpenChange={onOpenChange} onConfirm={onConfirm} />);

const fillTexts = () => {
  fireEvent.change(screen.getByPlaceholderText('What actually happened after this decision?'), {
    target: { value: 'CPA dropped' },
  });
  fireEvent.change(screen.getByPlaceholderText('What would you do differently?'), {
    target: { value: 'Cap budgets' },
  });
};

const submitButton = () => screen.getByRole('button', { name: 'Submit review' });

const submitReview = () => {
  fillTexts();
  fireEvent.click(screen.getByRole('radio', { name: 'Poor' }));
  fireEvent.click(submitButton());
};

describe('DecisionReviewDialog', () => {
  beforeEach(() => jest.clearAllMocks());

  it('has no quality preselected and requires one before submitting', () => {
    renderDialog();
    fillTexts();

    screen.getAllByRole('radio').forEach((radio) => expect(radio).not.toBeChecked());
    expect(submitButton()).toBeDisabled();

    fireEvent.click(screen.getByRole('radio', { name: 'Poor' }));

    expect(screen.getByRole('radio', { name: 'Poor' })).toBeChecked();
    expect(submitButton()).toBeEnabled();
  });

  it('submits the selected quality and closes', async () => {
    onConfirm.mockResolvedValue(undefined);
    renderDialog();
    submitReview();

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onConfirm).toHaveBeenCalledWith({
      outcomeText: 'CPA dropped',
      reflectionText: 'Cap budgets',
      decisionQuality: 'POOR',
    });
  });

  it.each(['outcomeText', 'reflectionText'])(
    'shows the API error for %s and stays open',
    async (field) => {
      onConfirm.mockRejectedValue({ response: { data: { [field]: ['Invalid value.'] } } });
      renderDialog();
      submitReview();

      expect(await screen.findByText('Invalid value.')).toBeInTheDocument();
      expect(onOpenChange).not.toHaveBeenCalled();
    }
  );
});
