// @vitest-environment jsdom
/**
 * useAutoSave tests — debounce, chapter-switch race, manual-save collision.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAutoSave } from '../useAutoSave';
import { useEditorStore } from '../../stores/useEditorStore';
import { apiPut } from '../../lib/api';

vi.mock('../../lib/api', () => ({
  apiPut: vi.fn(),
}));

const mockApiPut = vi.mocked(apiPut);

const AUTO_SAVE_DELAY = 3000;

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return React.createElement(QueryClientProvider, { client }, children);
}

function renderAutoSave(chapterId: number | null, content: string) {
  const contentRef = { current: content };
  const hook = renderHook(({ id }: { id: number | null }) => useAutoSave(id, contentRef), {
    wrapper,
    initialProps: { id: chapterId },
  });
  return { hook, contentRef };
}

describe('useAutoSave', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockApiPut.mockResolvedValue({} as never);
    useEditorStore.setState({ autoSaveStatus: 'idle', isDirty: true, lastSavedAt: null });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('saves after the debounce delay with captured chapterId and signal', async () => {
    const { hook, contentRef } = renderAutoSave(1, 'hello world');

    act(() => hook.result.current.scheduleAutoSave());
    expect(mockApiPut).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY));

    expect(mockApiPut).toHaveBeenCalledTimes(1);
    expect(mockApiPut).toHaveBeenCalledWith(
      '/chapters/1/content',
      { content: contentRef.current, createVersion: false },
      expect.any(AbortSignal)
    );
    expect(useEditorStore.getState().autoSaveStatus).toBe('saved');
    expect(useEditorStore.getState().isDirty).toBe(false);
  });

  it('does not save when chapter changes during the debounce window', async () => {
    const { hook } = renderAutoSave(1, 'chapter one text');

    act(() => hook.result.current.scheduleAutoSave());
    hook.rerender({ id: 2 });

    await act(() => vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY));

    expect(mockApiPut).not.toHaveBeenCalled();
  });

  it('notifyManualSave cancels a pending debounced save', async () => {
    const { hook, contentRef } = renderAutoSave(1, 'draft');

    act(() => hook.result.current.scheduleAutoSave());
    act(() => hook.result.current.notifyManualSave(contentRef.current));

    await act(() => vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY));

    expect(mockApiPut).not.toHaveBeenCalled();
  });

  it('notifyManualSave aborts an in-flight auto-save request', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolveSave: (v: unknown) => void = () => {};
    mockApiPut.mockImplementation((_path, _body, signal) => {
      capturedSignal = signal;
      return new Promise((resolve) => {
        resolveSave = resolve;
      }) as never;
    });

    const { hook } = renderAutoSave(1, 'stale content');

    act(() => hook.result.current.scheduleAutoSave());
    await act(() => vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY));
    expect(mockApiPut).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(false);

    act(() => hook.result.current.notifyManualSave('newer manual content'));
    expect(capturedSignal?.aborted).toBe(true);

    // Even if the stale response lands, it must not mark the editor saved
    useEditorStore.setState({ autoSaveStatus: 'idle', isDirty: true });
    await act(async () => {
      resolveSave({});
      await Promise.resolve();
    });
    expect(useEditorStore.getState().autoSaveStatus).toBe('idle');
    expect(useEditorStore.getState().isDirty).toBe(true);
  });

  it('skips saving when content is unchanged since the last save', async () => {
    const { hook } = renderAutoSave(1, 'same text');

    act(() => hook.result.current.scheduleAutoSave());
    await act(() => vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY));
    expect(mockApiPut).toHaveBeenCalledTimes(1);

    act(() => hook.result.current.scheduleAutoSave());
    await act(() => vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY));
    expect(mockApiPut).toHaveBeenCalledTimes(1);
  });

  it('does not schedule a save when chapterId is null', async () => {
    const { hook } = renderAutoSave(null, 'orphan text');

    act(() => hook.result.current.scheduleAutoSave());
    await act(() => vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY));

    expect(mockApiPut).not.toHaveBeenCalled();
  });
});
