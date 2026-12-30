import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import PlaybooksPageCard from '@/components/decisions/playbooks/PlaybooksPageCard';
import { PlaybookAPI } from '@/lib/api/decisionApi';
import type { DecisionPlaybook } from '@/types/decision';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { success: jest.fn(), error: jest.fn() },
}));

jest.mock('@/lib/api/decisionApi', () => ({
  PlaybookAPI: {
    list: jest.fn(),
    usage: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    archive: jest.fn(),
  },
}));

const api = PlaybookAPI as jest.Mocked<typeof PlaybookAPI>;

const makePlaybook = (over: Record<string, unknown> = {}): DecisionPlaybook =>
  ({
    id: 1,
    projectId: 10,
    name: 'Budget shift',
    topic: 'Budget',
    defaultRiskLevel: 'MEDIUM',
    reasoningPrompt: null,
    alwaysRequiresApproval: false,
    archivedAt: null,
    options: [
      { id: 1, text: 'Increase budget', order: 1 },
      { id: 2, text: 'Hold budget', order: 0 },
    ],
    requiredSignals: [{ id: 5, metric: 'CTR', period: 'LAST_7_DAYS' }],
    ...over,
  }) as unknown as DecisionPlaybook;

beforeEach(() => {
  jest.clearAllMocks();
  api.list.mockResolvedValue({ items: [makePlaybook()] } as any);
  api.usage.mockResolvedValue([
    { playbookId: 1, name: 'Budget shift', decisionCount: 3, reviewedCount: 2 },
  ] as any);
  api.archive.mockResolvedValue({} as any);
});

describe('PlaybooksPageCard', () => {
  it('lists playbooks with options, required signals and usage', async () => {
    render(<PlaybooksPageCard projectId={10} canManage />);
    expect(await screen.findByText('Budget shift')).toBeInTheDocument();
    expect(screen.getByText(/Hold budget, Increase budget/)).toBeInTheDocument();
    expect(screen.getByText('CTR · Last 7 days')).toBeInTheDocument();
    expect(screen.getByTestId('playbook-usage')).toHaveTextContent('3 decisions · 2 reviewed');
  });

  it('shows the approval badge when the playbook always requires approval', async () => {
    api.list.mockResolvedValue({ items: [makePlaybook({ alwaysRequiresApproval: true })] } as any);
    render(<PlaybooksPageCard projectId={10} canManage />);
    expect(await screen.findByText('Requires approval')).toBeInTheDocument();
  });

  it('lets managers create, edit and archive', async () => {
    render(<PlaybooksPageCard projectId={10} canManage />);
    await screen.findByText('Budget shift');
    expect(screen.getByRole('button', { name: /New playbook/ })).toBeInTheDocument();
    expect(screen.getByLabelText('Edit Budget shift')).toBeInTheDocument();
    expect(screen.getByLabelText('Archive Budget shift')).toBeInTheDocument();
  });

  it('is read-only for non-managers', async () => {
    render(<PlaybooksPageCard projectId={10} canManage={false} />);
    await screen.findByText('Budget shift');
    expect(screen.queryByRole('button', { name: /New playbook/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Edit Budget shift')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Archive Budget shift')).not.toBeInTheDocument();
    expect(screen.getByText(/Only approvers can create, edit or archive/)).toBeInTheDocument();
  });

  it('opens the create form from the New playbook button', async () => {
    render(<PlaybooksPageCard projectId={10} canManage />);
    await screen.findByText('Budget shift');
    fireEvent.click(screen.getByRole('button', { name: /New playbook/ }));
    expect(await screen.findByLabelText('Playbook name')).toBeInTheDocument();
  });

  it('archives a playbook after confirmation', async () => {
    render(<PlaybooksPageCard projectId={10} canManage />);
    await screen.findByText('Budget shift');
    fireEvent.click(screen.getByLabelText('Archive Budget shift'));
    fireEvent.click(await screen.findByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(api.archive).toHaveBeenCalledWith(1, 10));
  });

  it('requests archived playbooks and hides actions on them', async () => {
    api.list.mockImplementation(async (_p: any, includeArchived?: boolean) => ({
      items: includeArchived
        ? [makePlaybook({ archivedAt: '2026-12-01T00:00:00Z' })]
        : [makePlaybook()],
    }) as any);
    render(<PlaybooksPageCard projectId={10} canManage />);
    await screen.findByText('Budget shift');
    fireEvent.click(screen.getByLabelText('Show archived'));
    expect(await screen.findByText('Archived')).toBeInTheDocument();
    expect(api.list).toHaveBeenLastCalledWith(10, true);
    expect(screen.queryByLabelText('Edit Budget shift')).not.toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    api.list.mockResolvedValueOnce({ items: [] } as any);
    render(<PlaybooksPageCard projectId={10} canManage />);
    expect(await screen.findByText(/No playbooks yet/)).toBeInTheDocument();
  });

  it('shows an error state', async () => {
    api.list.mockRejectedValueOnce(new Error('boom'));
    render(<PlaybooksPageCard projectId={10} canManage />);
    expect(await screen.findByText(/boom|Failed to load playbooks/)).toBeInTheDocument();
  });
});
