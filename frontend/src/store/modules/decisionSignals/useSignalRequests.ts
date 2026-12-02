'use client';

import { useMemo } from 'react';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '@/store';
import { createSignal, deleteSignal, listSignals, updateSignal } from './requests';

export function useSignalRequests() {
  const dispatch = useDispatch<AppDispatch>();

  return useMemo(() => ({
    listSignals: (...args: Parameters<typeof listSignals>[0]) =>
      dispatch(listSignals(args)).unwrap(),
    createSignal: (...args: Parameters<typeof createSignal>[0]) =>
      dispatch(createSignal(args)).unwrap(),
    updateSignal: (...args: Parameters<typeof updateSignal>[0]) =>
      dispatch(updateSignal(args)).unwrap(),
    deleteSignal: (...args: Parameters<typeof deleteSignal>[0]) =>
      dispatch(deleteSignal(args)).unwrap(),
  }), [dispatch]);
}
