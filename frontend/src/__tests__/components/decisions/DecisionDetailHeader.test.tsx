import React from 'react';
import { render, screen } from '@testing-library/react';
import DecisionDetailHeader from '@/components/decisions/detail/DecisionDetailHeader';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
jest.mock('@/lib/buildUrl', () => ({ useBuildUrl: () => (path: string) => path }));
jest.mock('@/components/decisions/DecisionStatusPill', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/DecisionRiskPill', () => ({ __esModule: true, default: () => null }));

const renderHeader = (props: Partial<React.ComponentProps<typeof DecisionDetailHeader>> = {}) =>
  render(
    <DecisionDetailHeader
      projectId={1}
      title="Shift budget to TikTok"
      status={null}
      editable
      onTitleSave={jest.fn()}
      {...props}
    />,
  );

describe('DecisionDetailHeader title limits', () => {
  it('limits the title to 255 characters', () => {
    renderHeader();

    expect(screen.getByLabelText('Decision title')).toHaveAttribute('maxLength', '255');
  });

  it('shows the API error under the title', () => {
    renderHeader({ titleError: 'Title must be 255 characters or fewer.' });

    expect(screen.getByText('Title must be 255 characters or fewer.')).toBeInTheDocument();
  });

  it('shows no error when there is none', () => {
    renderHeader();

    expect(screen.queryByText(/characters or fewer/)).not.toBeInTheDocument();
  });
});

describe('DecisionDetailHeader title counter', () => {
  it('stays hidden below 230 characters', () => {
    renderHeader({ title: 'a'.repeat(229) });

    expect(screen.queryByText('229/255')).not.toBeInTheDocument();
  });

  it('shows the count from 230 characters', () => {
    renderHeader({ title: 'a'.repeat(230) });

    expect(screen.getByText('230/255')).toBeInTheDocument();
  });

  it('shows the count at the limit', () => {
    renderHeader({ title: 'a'.repeat(255) });

    expect(screen.getByText('255/255')).toBeInTheDocument();
  });

  it('shows the API error instead of the counter', () => {
    renderHeader({ title: 'a'.repeat(255), titleError: 'Title must be 255 characters or fewer.' });

    expect(screen.getByText('Title must be 255 characters or fewer.')).toBeInTheDocument();
    expect(screen.queryByText('255/255')).not.toBeInTheDocument();
  });
});
