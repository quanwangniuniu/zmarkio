import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import DecisionPropertiesAside from '@/components/decisions/detail/DecisionPropertiesAside';

// Radix Select needs pointer APIs that jsdom lacks; a native select keeps the wiring under test.
jest.mock('@/components/tasks/detail/InlineSelect', () => ({
  __esModule: true,
  default: ({ ariaLabel, value, onValueChange, options }: any) => (
    <select aria-label={ariaLabel} value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="" />
      {options.map((o: any) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  ),
}));
jest.mock('@/lib/orgCustomization/configLoader', () => ({ useOptionConfigVersion: () => 0 }));
jest.mock('@/lib/orgCustomization/optionConfig', () => ({
  optionChoices: () => [],
  optionLabel: (_config: unknown, value: string) => value,
}));
jest.mock('@/lib/decisions/decisionConfig', () => ({ DECISION_RISK: {} }));
jest.mock('@/components/decisions/detail/hooks/useProjectRole', () => ({ resolveUserName: () => 'Someone' }));

const renderAside = (props: Partial<React.ComponentProps<typeof DecisionPropertiesAside>> = {}) =>
  render(
    <DecisionPropertiesAside
      status={null}
      riskLevel={null}
      confidenceScore={3}
      plannedDecisionDate={null}
      editable
      {...props}
    />,
  );

describe('DecisionPropertiesAside confidence', () => {
  it('offers Unassigned and 1 to 5', () => {
    renderAside();

    const labels = within(screen.getByLabelText('Confidence'))
      .getAllByRole('option')
      .map((option) => option.textContent)
      .filter(Boolean);
    expect(labels).toEqual(['Unassigned', '1', '2', '3', '4', '5']);
  });

  it('saves the picked value as a number', () => {
    const onConfidenceChange = jest.fn();
    renderAside({ onConfidenceChange });

    fireEvent.change(screen.getByLabelText('Confidence'), { target: { value: '4' } });

    expect(onConfidenceChange).toHaveBeenCalledWith(4);
  });

  it('shows the API error under the field', () => {
    renderAside({ errors: { confidence: 'Confidence must be between 1 and 5.' } });

    expect(screen.getByText('Confidence must be between 1 and 5.')).toBeInTheDocument();
  });
});
