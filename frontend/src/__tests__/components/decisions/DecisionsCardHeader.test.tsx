import { fireEvent, render, screen } from '@testing-library/react';
import DecisionsCardHeader from '@/components/decisions/DecisionsCardHeader';

const baseProps = { decisionCount: 2, canCreate: true, creating: false, onCreate: jest.fn() };

it('shows a From playbook button that calls its handler', () => {
  const onCreateFromPlaybook = jest.fn();
  render(<DecisionsCardHeader {...baseProps} onCreateFromPlaybook={onCreateFromPlaybook} />);
  fireEvent.click(screen.getByText('From playbook'));
  expect(onCreateFromPlaybook).toHaveBeenCalledTimes(1);
});

it('hides the From playbook button when no handler is given', () => {
  render(<DecisionsCardHeader {...baseProps} />);
  expect(screen.queryByText('From playbook')).toBeNull();
  expect(screen.queryByText('Create Decision')).not.toBeNull();
});

it('hides both create buttons for users who cannot create', () => {
  render(<DecisionsCardHeader {...baseProps} canCreate={false} onCreateFromPlaybook={jest.fn()} />);
  expect(screen.queryByText('From playbook')).toBeNull();
  expect(screen.queryByText('Create Decision')).toBeNull();
});

it('shows a Playbooks button for everyone that calls its handler', () => {
  const onOpenPlaybooks = jest.fn();
  render(<DecisionsCardHeader {...baseProps} canCreate={false} onOpenPlaybooks={onOpenPlaybooks} />);
  fireEvent.click(screen.getByText('Playbooks'));
  expect(onOpenPlaybooks).toHaveBeenCalledTimes(1);
});

it('hides the Playbooks button when no handler is given', () => {
  render(<DecisionsCardHeader {...baseProps} />);
  expect(screen.queryByText('Playbooks')).toBeNull();
});
