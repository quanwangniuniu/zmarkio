import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DecisionsPageCard from '@/components/decisions/DecisionsPageCard';
import api from '@/lib/api';
import { downloadBlob } from '@/lib/downloadBlob';

jest.mock('@/lib/api', () => ({
    __esModule: true,
    default: { get: jest.fn() },
}));

jest.mock('@/lib/downloadBlob', () => ({
    downloadBlob: jest.fn(),
}));

jest.mock('@/components/decisions/DecisionsGraphSection', () => ({
    __esModule: true,
    default: () => null,
}));

it('downloads the current project CSV for a user who cannot create decisions', async () => {
    const csv = new Blob(['project_seq,title\r\n1,Example\r\n'], { type: 'text/csv' });
    const get = api.get as jest.Mock;

    get.mockImplementation(async (url: string) => {
        switch (url) {
            case '/api/decisions/':
                return { data: { items: [], nextPageToken: null } };
            case '/api/decisions/graph':
                return { data: { nodes: [], edges: [], topics: [] } };
            case '/api/decisions/export':
                return { data: csv };
            default:
                throw new Error(`Unexpected GET ${url}`);
        }
    });

    render(
        <DecisionsPageCard
            projectId={12}
            role="viewer"
            canCreate={false}
            canDelete={false}
            onNavigateToDecision={jest.fn()}
        />,
    );

    await screen.findByText('No decisions yet');
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

    expect(get).toHaveBeenCalledWith('/api/decisions/export', {
        headers: { 'x-project-id': 12 },
        params: { project_id: 12 },
        responseType: 'blob',
    });

    await waitFor(() => {
        expect(downloadBlob).toHaveBeenCalledWith(csv, 'decision-log-12.csv');
    });
});