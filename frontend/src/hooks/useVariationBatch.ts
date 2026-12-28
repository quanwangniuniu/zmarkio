import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { generateVariation, getVariationBatchStatus, initializeStudio } from '@/lib/api/adCopyVariationApi';
import type { GenerateVariationRequest, VariationBatchStatus } from '@/types/adCopyVariation';

type Submission = { request: GenerateVariationRequest & { batch_id: string }; append: boolean };
type Progress = Extract<VariationBatchStatus, { status: 'running' }>;
type Result = Exclude<VariationBatchStatus, Progress>;

const POLL_INTERVAL_MS = 1500;

function newBatchId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // HTTP development origins can expose getRandomValues without randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (byte, i) =>
    ([4, 6, 8, 10].includes(i) ? '-' : '') + byte.toString(16).padStart(2, '0')
  ).join('');
}

export function useVariationBatch(
  onResult: (result: Result, append: boolean) => void,
  onError: (error: unknown) => void,
) {
  const active = useRef<AbortController | null>(null);
  const submitting = useRef<Submission | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [retry, setRetry] = useState<Submission | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => () => active.current?.abort(), []);

  function clear() {
    active.current?.abort();
    active.current = null;
    submitting.current = null;
    setPendingId(null);
    setRetry(null);
    setProgress(null);
    setReconnecting(false);
  }

  function begin(batchId: string) {
    clear();
    const controller = new AbortController();
    active.current = controller;
    setPendingId(batchId);
    return controller.signal;
  }

  function watch(projectId: number | string, id: string, append: boolean, signal: AbortSignal) {
    let timer: ReturnType<typeof setTimeout>;
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });

    async function poll() {
      try {
        const batch = await getVariationBatchStatus(projectId, id, signal);
        if (signal.aborted) return;
        if (batch.status !== 'running') {
          clear();
          onResult(batch, append);
          return;
        }
        setProgress(batch);
        setReconnecting(false);
      } catch (error) {
        if (signal.aborted) return;
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        if (!axios.isAxiosError(error) || (status && status < 500)) {
          clear();
          onError(status === 404 ? new Error('This batch is no longer available.') : error);
          return;
        }
        setReconnecting(true);
      }
      // Schedule only after this GET settles. Never resubmit an accepted batch.
      // Spread simultaneous polls and reconnects by ±20%.
      timer = setTimeout(poll, Math.round(POLL_INTERVAL_MS * (0.8 + Math.random() * 0.4)));
    }
    void poll();
  }

  async function submit(submission: Submission) {
    if (active.current) return;
    const { request, append } = submission;
    const signal = begin(request.batch_id);
    try {
      await initializeStudio(request.project_id);
      if (signal.aborted) return;
      submitting.current = submission;
      const result = await generateVariation(request);
      if (signal.aborted) return;
      submitting.current = null;
      watch(request.project_id, result.batch_id, append, signal);
    } catch (error) {
      if (signal.aborted) return;
      const sent = submitting.current !== null;
      clear();
      // A lost or unreadable receipt does not mean the server rejected the request.
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      if (sent ? !status || status >= 500 : retry !== null) {
        setRetry(submission);
      }
      onError(error);
    }
  }

  return {
    pendingId, progress, reconnecting, clear,
    generate: (request: GenerateVariationRequest, append: boolean) =>
      submit({ request: { ...request, batch_id: newBatchId() }, append }),
    isUnconfirmed: (id: string) => (submitting.current ?? retry)?.request.batch_id === id,
    retry: retry ? () => submit(retry) : null,
    resume: (projectId: number | string, batchId: string) => {
      const original = submitting.current ?? retry;
      const append = original?.request.batch_id === batchId && original.append;
      watch(projectId, batchId, append, begin(batchId));
    },
  };
}
