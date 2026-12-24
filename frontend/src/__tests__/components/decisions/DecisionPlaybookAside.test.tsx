import { fireEvent, render, screen } from '@testing-library/react';
import DecisionPlaybookAside from '@/components/decisions/detail/DecisionPlaybookAside';
import type { DecisionPlaybook, DecisionSignal } from '@/types/decision';

const playbook: DecisionPlaybook = {
  id: 1,
  projectId: 10,
  name: 'Budget increase',
  topic: 'pricing',
  defaultRiskLevel: 'LOW',
  reasoningPrompt: null,
  alwaysRequiresApproval: false,
  createdAt: '2026-12-23T00:00:00Z',
  updatedAt: '2026-12-23T00:00:00Z',
  archivedAt: null,
  options: [],
  requiredSignals: [
    { id: 1, metric: 'CTR', period: 'LAST_7_DAYS' },
    { id: 2, metric: 'ROAS', period: 'LAST_30_DAYS' },
  ],
};

const signal = (metric: string, period: string) => ({ id: 1, metric, period }) as unknown as DecisionSignal;

it('renders nothing when the decision has no playbook', () => {
  const { container } = render(<DecisionPlaybookAside playbook={null} signals={[]} />);
  expect(container.firstChild).toBeNull();
});

it('shows the playbook name and every required signal as missing at first', () => {
  render(<DecisionPlaybookAside playbook={playbook} signals={[]} />);
  expect(screen.queryByText('Budget increase')).not.toBeNull();
  expect(screen.queryByText('0/2')).not.toBeNull();
  expect(screen.getAllByTestId('required-signal-missing')).toHaveLength(2);
  expect(screen.queryAllByTestId('required-signal-ok')).toHaveLength(0);
});

it('ticks a required signal once the decision has a matching signal', () => {
  render(<DecisionPlaybookAside playbook={playbook} signals={[signal('CTR', 'LAST_7_DAYS')]} />);
  expect(screen.queryByText('1/2')).not.toBeNull();
  expect(screen.getAllByTestId('required-signal-ok')).toHaveLength(1);
  expect(screen.getAllByTestId('required-signal-missing')).toHaveLength(1);
});

it('does not tick a signal that has the right metric but the wrong period', () => {
  render(<DecisionPlaybookAside playbook={playbook} signals={[signal('CTR', 'LAST_30_DAYS')]} />);
  expect(screen.queryByText('0/2')).not.toBeNull();
});

it('jumps to the signals section when a required signal is clicked', () => {
  const onJump = jest.fn();
  render(<DecisionPlaybookAside playbook={playbook} signals={[]} onJump={onJump} />);
  fireEvent.click(screen.getAllByTestId('required-signal-missing')[0]);
  expect(onJump).toHaveBeenCalledWith('decision-field-signals');
});

it('tells the user when the playbook always requires approval', () => {
  render(<DecisionPlaybookAside playbook={{ ...playbook, alwaysRequiresApproval: true }} signals={[]} />);
  expect(screen.queryByText(/always requires approval/i)).not.toBeNull();
});

it('notes that an archived playbook is kept as a reference', () => {
  render(<DecisionPlaybookAside playbook={{ ...playbook, archivedAt: '2026-12-23T01:00:00Z' }} signals={[]} />);
  expect(screen.queryByText(/archived/i)).not.toBeNull();
});
