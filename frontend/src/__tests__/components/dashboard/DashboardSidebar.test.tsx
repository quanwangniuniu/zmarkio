import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import '@testing-library/jest-dom';
import DashboardSidebar from '@/components/dashboard/DashboardSidebar';
import { fetchOptionConfig } from '@/lib/api/orgCustomizationApi';
import { loadNavigationConfig, storeNavigationConfig } from '@/lib/navigation/navigationConfig';
import type { OptionConfig, OptionModuleConfig } from '@/types/orgCustomization';

// Locks the rendered sidebar navigation so refactors of its data (e.g. the nav registry)
// can prove they change nothing: the snapshots must stay byte-identical.

let mockUser: { email: string; username: string; roles: string[] } | null = null;

jest.mock('@/lib/authStore', () => ({
  useAuthStore: (selector: (state: unknown) => unknown) =>
    selector({ user: mockUser, loading: false, initialized: true }),
}));

jest.mock('@/lib/projectStore', () => ({
  useProjectStore: (selector: (state: unknown) => unknown) =>
    selector({ activeProject: null, hasHydrated: true }),
}));

jest.mock('@/hooks/useProjects', () => {
  const fetchProjects = jest.fn(() => Promise.resolve());
  return { useProjects: () => ({ projects: [{ id: 1 }], loading: false, fetchProjects }) };
});

jest.mock('@/hooks/useAuth', () => ({
  __esModule: true,
  default: () => ({ logout: jest.fn() }),
}));

jest.mock('react-redux', () => ({
  ...jest.requireActual('react-redux'),
  useDispatch: () => jest.fn(),
}));

jest.mock('@/lib/api/orgCustomizationApi', () => ({ fetchOptionConfig: jest.fn() }));

const option = (field: string, value: string, overrides: Partial<OptionConfig> = {}): OptionConfig => ({
  field, value, default_label: value, label: null, color: null, enabled: true, order: 0, is_default: false, editable: [], ...overrides,
});

const moduleConfig = (options: OptionConfig[]): OptionModuleConfig => ({ options, can_edit: true });

const renderNav = (roles: string[]) => {
  mockUser = { email: 'me@test.com', username: 'me', roles };
  const { container } = render(<DashboardSidebar />);
  const nav = container.querySelector('nav') as HTMLElement;
  // Expand every parent item (desktop toggles only, not the mobile dropdown triggers) so children render too.
  nav.querySelectorAll('button[aria-expanded="false"]:not([aria-haspopup])').forEach((button) => fireEvent.click(button));
  return nav;
};

describe('DashboardSidebar navigation', () => {
  it('renders the default navigation for members', () => {
    const nav = renderNav(['member']);

    expect(nav).not.toHaveTextContent('ADMINISTRATION');
    expect(nav).toMatchSnapshot();
  });

  it('adds the administration group for admins', () => {
    const nav = renderNav(['admin']);

    expect(nav).toHaveTextContent('ADMINISTRATION');
    expect(nav).toMatchSnapshot();
  });

  it('applies the project navigation config and keeps fixed items in place', async () => {
    (fetchOptionConfig as jest.Mock).mockResolvedValueOnce(moduleConfig([
      option('overview', 'overview', { label: 'Home' }),
      option('manage', 'tasks', { label: 'Jobs', order: 0 }),
      option('manage', 'campaigns', { order: 1 }),
      option('manage', 'meta_ads', { enabled: false, order: 2 }),
      option('content', 'notion', { order: 0 }),
      option('content', 'ads_draft', { order: 1 }),
      option('content', 'email_draft', { enabled: false, order: 2 }),
      option('collaborate', 'miro', { enabled: false, order: 3 }),
      option('tools', 'timeline', { order: 0 }),
      option('tools', 'workflows', { order: 1 }),
    ]));
    await loadNavigationConfig(1);

    try {
      const nav = renderNav(['admin']);

      expect(nav).toHaveTextContent('Jobs');
      expect(nav).toHaveTextContent('AI Agent');
      expect(nav).toHaveTextContent('Variations Studio');
      expect(nav).not.toHaveTextContent('Meta Ads');
      expect(nav).toMatchSnapshot();
    } finally {
      // NAV_* targets are module-level: restore the defaults for anything that runs after this.
      storeNavigationConfig(1, moduleConfig([]));
    }
  });
});
