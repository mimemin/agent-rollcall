// The registry folder watch, with `node:fs`'s `watch` replaced: events are fired by hand and time is fake.
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ClaudeCodeSource, WATCH_DEBOUNCE_MS } from '../../src/sources/claude/claudeSource';
import { makeClaudeHome } from '../helpers/claudeHome';

const fired = vi.hoisted(() => ({ listener: undefined as (() => void) | undefined }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    watch: (_path: string, listener: () => void) => {
      fired.listener = listener;
      return Object.assign(new EventEmitter(), { close: () => { fired.listener = undefined; } });
    },
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  fired.listener = undefined;
});

async function started(): Promise<{ source: ClaudeCodeSource; refresh: ReturnType<typeof vi.spyOn> }> {
  const made = await makeClaudeHome([]);
  onTestFinished(made.cleanup);
  const source = new ClaudeCodeSource({ home: made.home, seenAt: () => undefined, isAlive: () => true, pollMs: 0 });
  onTestFinished(() => source.dispose());
  await source.start();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const refresh = vi.spyOn(source, 'refresh').mockResolvedValue(undefined);
  return { source, refresh };
}

describe('ClaudeCodeSource registry watch', () => {
  it('reads once, 200 ms after the last of a burst of folder events', async () => {
    const { refresh } = await started();

    for (let n = 0; n < 5; n++) {
      fired.listener?.();
      vi.advanceTimersByTime(50);
    }
    const duringBurst = refresh.mock.calls.length;
    vi.advanceTimersByTime(WATCH_DEBOUNCE_MS - 51);
    const justBefore = refresh.mock.calls.length;
    vi.advanceTimersByTime(1);

    expect(duringBurst).toBe(0);
    expect(justBefore).toBe(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(WATCH_DEBOUNCE_MS).toBe(200);
  });

  it('drops a pending read on dispose', async () => {
    const { source, refresh } = await started();

    fired.listener?.();
    source.dispose();
    vi.advanceTimersByTime(WATCH_DEBOUNCE_MS * 2);

    expect(refresh).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
