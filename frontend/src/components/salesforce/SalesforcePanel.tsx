'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import axios from 'axios';
import toast from 'react-hot-toast';
import { Loader2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useBuildUrl } from '@/lib/buildUrl';
import {
  salesforceApi,
  type OpportunityUpdate,
  type SalesforceObjectType,
  type SalesforceRecord,
  type SalesforceRecordPage,
  type SalesforceStatus,
} from '@/lib/api/salesforceApi';

const COLUMNS: Record<SalesforceObjectType, { field: string; label: string }[]> = {
  Account: [
    { field: 'Name', label: 'Name' },
    { field: 'Type', label: 'Type' },
    { field: 'Industry', label: 'Industry' },
    { field: 'Phone', label: 'Phone' },
    { field: 'Website', label: 'Website' },
  ],
  Contact: [
    { field: 'Name', label: 'Name' },
    { field: 'Email', label: 'Email' },
    { field: 'Phone', label: 'Phone' },
    { field: 'Title', label: 'Title' },
  ],
  Opportunity: [
    { field: 'Name', label: 'Name' },
    { field: 'StageName', label: 'Stage' },
    { field: 'Amount', label: 'Amount' },
    { field: 'CloseDate', label: 'Close Date' },
  ],
};

const ERROR_MESSAGES: Record<string, string> = {
  state_expired: 'Salesforce sign-in link expired. Click Connect again.',
  invalid_state: 'Salesforce connection failed: invalid state. Please try Connect again.',
  access_denied: 'Salesforce authorization was cancelled.',
  token_exchange_failed:
    'Salesforce connection failed. Check SALESFORCE_CLIENT_ID, SALESFORCE_CLIENT_SECRET and SALESFORCE_REDIRECT_URI.',
  not_admin: 'Only organization admins can manage the Salesforce connection.',
  no_refresh_token: 'Salesforce did not grant offline access. Add the refresh_token scope to the Salesforce app and connect again.',
};

function errorMessage(e: unknown, fallback: string): string {
  if (axios.isAxiosError(e)) {
    const code = (e.response?.data as Record<string, unknown> | undefined) ?? {};
    if (e.response?.status === 403) return ERROR_MESSAGES.not_admin;
    if (code.error === 'reconnect_required') return 'Salesforce access expired. An admin needs to reconnect.';
    if (code.error === 'salesforce_not_configured') return 'Salesforce is not configured on the server.';
    if (code.error === 'salesforce_request_failed') return 'Salesforce rejected the request.';
    if (code.error === 'rate_limited') return 'Salesforce API limit reached. Try again later.';
    if (code.error === 'timeout') return 'Salesforce took too long to respond. Try again.';
    if (typeof code.detail === 'string') return code.detail;
    const field = Object.entries(code).find(([, value]) => Array.isArray(value));
    if (field) return `${field[0]}: ${(field[1] as string[])[0]}`;
  }
  return fallback;
}

export default function SalesforcePanel() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const buildUrl = useBuildUrl();
  const [status, setStatus] = useState<SalesforceStatus | null>(null);
  const [objectType, setObjectType] = useState<SalesforceObjectType>('Opportunity');
  const [page, setPage] = useState(1);
  const [records, setRecords] = useState<SalesforceRecordPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Record<keyof OpportunityUpdate, string>>({ Name: '', StageName: '', Amount: '', CloseDate: '' });

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await salesforceApi.getStatus());
    } catch {
      setStatus({ connected: false });
    }
  }, []);

  const loadRecords = useCallback(async () => {
    try {
      setRecords(await salesforceApi.getRecords(objectType, page));
    } catch {
      setRecords(null);
    }
  }, [objectType, page]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (status?.connected) loadRecords();
  }, [status?.connected, loadRecords]);

  useEffect(() => {
    const error = searchParams.get('salesforce_error');
    const connected = searchParams.get('salesforce_connected');
    if (!error && !connected) return;
    if (!pathname || buildUrl(pathname) !== pathname) return;
    if (error) toast.error(ERROR_MESSAGES[error] ?? `Salesforce connection failed (${error}).`, { id: 'salesforce-oauth' });
    if (connected) toast.success('Salesforce connected.', { id: 'salesforce-oauth' });
    router.replace(pathname, { scroll: false });
  }, [searchParams, pathname, buildUrl, router]);

  const run = async (action: () => Promise<void>, fallback: string) => {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      toast.error(errorMessage(e, fallback));
      await loadStatus();
    } finally {
      setBusy(false);
    }
  };

  const handleConnect = () =>
    run(async () => {
      const { auth_url } = await salesforceApi.connect();
      window.location.href = auth_url;
    }, 'Failed to start Salesforce connection.');

  const handleDisconnect = () =>
    run(async () => {
      const { revoked } = await salesforceApi.disconnect();
      setRecords(null);
      await loadStatus();
      if (revoked) toast.success('Salesforce disconnected.');
      else toast.error('Disconnected here, but Salesforce did not confirm the access was revoked. Remove the app under Connected Apps OAuth Usage in Salesforce.');
    }, 'Failed to disconnect Salesforce.');

  const handleFetch = () =>
    run(async () => {
      const { counts } = await salesforceApi.fetch();
      await loadRecords();
      toast.success(
        `Fetched ${counts.Account} accounts, ${counts.Contact} contacts, ${counts.Opportunity} opportunities.`
      );
    }, 'Failed to fetch Salesforce data.');

  const startEdit = (record: SalesforceRecord) => {
    setEditingId(record.id);
    setDraft({
      Name: String(record.data.Name ?? ''),
      StageName: String(record.data.StageName ?? ''),
      Amount: String(record.data.Amount ?? ''),
      CloseDate: String(record.data.CloseDate ?? ''),
    });
  };

  const handleSave = (id: number) => {
    const amount = draft.Amount === '' ? null : Number(draft.Amount);
    if (amount !== null && !Number.isFinite(amount)) {
      toast.error('Amount is not a valid number.');
      return;
    }
    return run(async () => {
      await salesforceApi.updateOpportunity(id, { ...draft, Amount: amount });
      setEditingId(null);
      await loadRecords();
      toast.success('Opportunity updated in Salesforce.');
    }, 'Failed to update the opportunity.');
  };

  if (!status) {
    return (
      <div className="flex justify-center p-10">
        <Loader2 className="h-6 w-6 animate-spin text-gray-400" />
      </div>
    );
  }

  const columns = COLUMNS[objectType];
  const totalPages = records ? Math.max(1, Math.ceil(records.count / 20)) : 1;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-gray-900">Salesforce</h1>
          <p className="mt-1 text-sm text-gray-500" data-testid="salesforce-status">
            {!status.connected && 'Not connected'}
            {status.connected && status.needs_reconnect && 'Reconnect required'}
            {status.connected && !status.needs_reconnect && `Connected · ${status.instance_url}`}
          </p>
          {status.connected && (
            <p className="mt-1 text-xs text-gray-400">
              Last sync: {status.last_sync_at ? new Date(status.last_sync_at).toLocaleString() : 'not yet'}
            </p>
          )}
          {status.last_error && <p className="mt-1 text-xs text-amber-700">{status.last_error}</p>}
        </div>
        <div className="flex gap-2">
          {(!status.connected || status.needs_reconnect) && (
            <Button onClick={handleConnect} disabled={busy}>
              {status.connected ? 'Reconnect' : 'Connect Salesforce'}
            </Button>
          )}
          {status.connected && (
            <>
              <Button onClick={handleFetch} disabled={busy || status.needs_reconnect}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Fetch now
              </Button>
              <Button variant="outline" onClick={handleDisconnect} disabled={busy}>
                Disconnect
              </Button>
            </>
          )}
        </div>
      </div>

      {status.connected && (
        <div className="space-y-4">
          <Tabs
            value={objectType}
            onValueChange={(value) => {
              setObjectType(value as SalesforceObjectType);
              setPage(1);
              setEditingId(null);
            }}
          >
            <TabsList>
              <TabsTrigger value="Opportunity">Opportunities</TabsTrigger>
              <TabsTrigger value="Account">Accounts</TabsTrigger>
              <TabsTrigger value="Contact">Contacts</TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="rounded-xl border border-gray-200 bg-white">
            <Table>
              <TableHeader>
                <TableRow>
                  {columns.map((column) => (
                    <TableHead key={column.field}>{column.label}</TableHead>
                  ))}
                  {objectType === 'Opportunity' && <TableHead className="w-40" />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {records?.results.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={columns.length + 1} className="py-8 text-center text-sm text-gray-500">
                      No records yet. Click Fetch now to load data from Salesforce.
                    </TableCell>
                  </TableRow>
                )}
                {records?.results.map((record) => (
                  <TableRow key={record.id}>
                    {columns.map((column) => (
                      <TableCell key={column.field}>
                        {editingId === record.id ? (
                          <Input
                            aria-label={column.label}
                            type={column.field === 'Amount' ? 'number' : column.field === 'CloseDate' ? 'date' : 'text'}
                            value={draft[column.field as keyof OpportunityUpdate]}
                            onChange={(e) => setDraft({ ...draft, [column.field]: e.target.value })}
                          />
                        ) : (
                          String(record.data[column.field] ?? '')
                        )}
                      </TableCell>
                    ))}
                    {objectType === 'Opportunity' && (
                      <TableCell className="text-right">
                        {editingId === record.id ? (
                          <div className="flex justify-end gap-2">
                            <Button size="sm" onClick={() => handleSave(record.id)} disabled={busy}>
                              Save
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setEditingId(null)} disabled={busy}>
                              Cancel
                            </Button>
                          </div>
                        ) : (
                          <Button size="sm" variant="outline" onClick={() => startEdit(record)}>
                            Edit
                          </Button>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {records && records.count > 0 && (
            <div className="flex items-center justify-end gap-2 text-sm text-gray-500">
              <Button size="sm" variant="outline" disabled={!records.previous} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <span>
                Page {page} of {totalPages}
              </span>
              <Button size="sm" variant="outline" disabled={!records.next} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
