'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { searchMessages } from '@/lib/api/chatApi';
import type { MessageSearchResult, SearchMessagesParams } from '@/types/chat';

export interface SearchFilters {
  fromUser: string;
  inChat: number | null;
  has: 'file' | 'link' | '';
  dateAfter: string;
  dateBefore: string;
  threadsOnly: boolean;
  mentionsMe: string; // current user's username, empty = off
}

const DEFAULT_FILTERS: SearchFilters = {
  fromUser: '',
  inChat: null,
  has: '',
  dateAfter: '',
  dateBefore: '',
  threadsOnly: false,
  mentionsMe: '',
};

const DEBOUNCE_MS = 300;
const PAGE_SIZE = 20;

export function useMessageSearch(projectScope?: number | string | null) {
  const [query, setQueryRaw] = useState('');
  const [filters, setFilters] = useState<SearchFilters>(DEFAULT_FILTERS);
  const [results, setResults] = useState<MessageSearchResult[]>([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadedCount, setLoadedCount] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const doSearch = useCallback(async (q: string, f: SearchFilters, cursor: string | null, fallbackOffset: number) => {
    // Cancel in-flight request
    abortRef.current?.abort();

    const hasFilters = !!(f.fromUser || f.inChat || f.has || f.dateAfter || f.dateBefore || f.threadsOnly || f.mentionsMe);

    if (projectScope == null || (q.trim().length < 2 && !hasFilters)) {
      setResults([]);
      setTotal(0);
      setNextCursor(null);
      setLoadedCount(0);
      setIsLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;

    const params: SearchMessagesParams = {
      q: q.trim(),
      limit: PAGE_SIZE,
      project_id: projectScope,
    };
    if (cursor) params.cursor = cursor;
    else if (fallbackOffset > 0) params.offset = fallbackOffset;
    if (f.fromUser) params.from_user = f.fromUser;
    if (f.inChat) params.in_chat = f.inChat;
    if (f.has) params.has = f.has;
    if (f.dateAfter) params.date_after = f.dateAfter;
    if (f.dateBefore) params.date_before = f.dateBefore;
    if (f.threadsOnly) params.threads_only = true;
    if (f.mentionsMe) params.mentions_me = f.mentionsMe;

    setIsLoading(true);
    setError(null);

    try {
      const data = await searchMessages(params, controller.signal);

      if (controller.signal.aborted) return;

      if (!cursor && fallbackOffset === 0) {
        setResults(data.results);
      } else {
        setResults((prev) => [...prev, ...data.results]);
      }
      setTotal(data.total);
      setNextCursor(data.next_cursor ?? null);
      setLoadedCount(fallbackOffset + data.results.length);
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'CanceledError' || err?.name === 'AbortError') return;
      setError('Search failed. Please try again.');
    } finally {
      if (!controller.signal.aborted) {
        setIsLoading(false);
      }
    }
  }, [projectScope]);

  // Clear previous results when switching projects
  useEffect(() => {
    abortRef.current?.abort();

    setResults([]);
    setTotal(0);
    setNextCursor(null);
    setLoadedCount(0);
    setError(null);
    setIsLoading(false);
  }, [projectScope]);

  // Debounced search on query/filter/project scope change
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    abortRef.current?.abort();

    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      setNextCursor(null);
      setLoadedCount(0);
      doSearch(query, filters, null, 0);
    }, DEBOUNCE_MS);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      abortRef.current?.abort();
    };
  }, [query, filters, doSearch]);

  const setQuery = useCallback((q: string) => {
    setQueryRaw(q);
  }, []);

  const loadMore = useCallback(() => {
    if (debounceRef.current !== null || isLoading || results.length >= total) return;
    doSearch(query, filters, nextCursor, nextCursor ? results.length : loadedCount);
  }, [isLoading, results.length, total, query, filters, nextCursor, loadedCount, doSearch]);

  const reset = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = null;
    abortRef.current?.abort();
    setQueryRaw('');
    setFilters(DEFAULT_FILTERS);
    setResults([]);
    setTotal(0);
    setNextCursor(null);
    setLoadedCount(0);
    setError(null);
    setIsLoading(false);
  }, []);

  return {
    query,
    setQuery,
    filters,
    setFilters,
    results,
    total,
    isLoading,
    error,
    hasMore: results.length < total,
    loadMore,
    reset,
  };
}
