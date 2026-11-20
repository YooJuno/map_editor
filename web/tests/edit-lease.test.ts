// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startWorkspaceEdit } from '../src/edit-lease';

const f = vi.hoisted(() => ({
  auth: { currentUser: { uid: 'alice' } },
  activeSession: undefined as string | undefined,
  acquire: vi.fn(),
  release: vi.fn(),
  stop: vi.fn(),
}));
vi.mock('../src/firebase', () => ({ auth: f.auth }));
vi.mock('../src/workspaces', () => ({
  acquireLease: (...args: unknown[]) => f.acquire(...args),
  releaseLease: (...args: unknown[]) => f.release(...args),
  maintainEditLease: () => f.stop,
}));

function browserLocks() {
  const held = new Set<string>();
  const request = vi.fn(
    async (name: string, options: LockOptions, callback: (lock: Lock | null) => Promise<void>) => {
      expect(options).toEqual({ mode: 'exclusive', ifAvailable: true });
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        await callback({ name, mode: 'exclusive' });
      } finally {
        held.delete(name);
      }
    },
  );
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request },
  });
  // The browser drops outstanding Web Locks when the document goes away.
  return { unload: () => held.clear() };
}

beforeEach(() => {
  sessionStorage.clear();
  f.auth.currentUser = { uid: 'alice' };
  f.activeSession = undefined;
  f.stop.mockClear();
  f.acquire.mockReset().mockImplementation(async (workspaceId, mapId, sessionId) => {
    const acquired = !f.activeSession;
    if (acquired) f.activeSession = sessionId;
    return { acquired, context: { workspaceId, mapId, sessionId } };
  });
  f.release.mockReset().mockImplementation(async ({ sessionId }) => {
    if (f.activeSession === sessionId) f.activeSession = undefined;
  });
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'locks');
  Reflect.deleteProperty(navigator, 'onLine');
});

describe('tab-scoped shared map editing', () => {
  it('rotates the session ID on reload and fences an old release', async () => {
    const browser = browserLocks();
    const first = await startWorkspaceEdit('workspace', 'map');
    expect(first).toBeDefined();
    browser.unload();
    const reopened = await startWorkspaceEdit('workspace', 'map');
    expect(reopened).toBeDefined();
    expect(reopened?.context.sessionId).not.toBe(first?.context.sessionId);
    expect(f.release).toHaveBeenCalledExactlyOnceWith(first?.context, 'alice');
    const checkpoint = sessionStorage.getItem(sessionStorage.key(0)!);
    expect(checkpoint).toBe(reopened?.context.sessionId);
    await first?.leave();
    expect(f.activeSession).toBe(reopened?.context.sessionId);
    expect(sessionStorage.getItem(sessionStorage.key(0)!)).toBe(checkpoint);
    await reopened?.leave();
    expect(sessionStorage.length).toBe(0);
  });

  it('does not recover an inherited checkpoint while its original tab is still active', async () => {
    browserLocks();
    const first = await startWorkspaceEdit('workspace', 'map');
    const inheritedKey = sessionStorage.key(0)!;
    const inheritedValue = sessionStorage.getItem(inheritedKey)!;
    expect(inheritedValue).toBe(first?.context.sessionId);
    // The second tab receives a copy of the same checkpoint but shares Web Locks.
    expect(await startWorkspaceEdit('workspace', 'map')).toBeUndefined();
    expect(f.release).not.toHaveBeenCalled();
    expect(f.activeSession).toBe(first?.context.sessionId);
    expect(sessionStorage.length).toBe(0);
    sessionStorage.setItem(inheritedKey, inheritedValue);
    await first?.leave();
  });

  it('does not release a checkpoint from a different account', async () => {
    const browser = browserLocks();
    const first = await startWorkspaceEdit('workspace', 'map');
    browser.unload();
    f.auth.currentUser = { uid: 'bob' };
    expect(await startWorkspaceEdit('workspace', 'map')).toBeUndefined();
    expect(f.release).not.toHaveBeenCalled();
    f.auth.currentUser = { uid: 'alice' };
    await first?.leave();
  });

  it('allows a failed manual release to retry and skips network requests when leaving offline', async () => {
    browserLocks();
    const first = await startWorkspaceEdit('workspace', 'map');
    f.release.mockRejectedValueOnce(new Error('release failed'));
    await expect(first?.release()).rejects.toThrow('release failed');
    expect(f.stop).not.toHaveBeenCalled();
    await first?.release();
    expect(f.release).toHaveBeenCalledTimes(2);
    const offline = await startWorkspaceEdit('workspace', 'map');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    await offline?.leave();
    expect(f.release).toHaveBeenCalledTimes(2);
    expect(sessionStorage.length).toBe(1);
  });

  it('can recover after a departure timeout even if the old release completes later', async () => {
    vi.useFakeTimers();
    browserLocks();
    const first = await startWorkspaceEdit('workspace', 'map');
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    f.release.mockImplementationOnce(async ({ sessionId }) => {
      await pending;
      if (f.activeSession === sessionId) f.activeSession = undefined;
    });

    const timedOut = expect(first?.leave()).rejects.toThrow('Edit lock release timed out');
    await vi.advanceTimersByTimeAsync(3000);
    await timedOut;
    expect(sessionStorage.getItem(sessionStorage.key(0)!)).toBe(first?.context.sessionId);

    const reopened = await startWorkspaceEdit('workspace', 'map');
    expect(reopened).toBeDefined();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.activeSession).toBe(reopened?.context.sessionId);
    expect(sessionStorage.getItem(sessionStorage.key(0)!)).toBe(reopened?.context.sessionId);
    await reopened?.leave();
  });
});
