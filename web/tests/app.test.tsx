// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { forwardRef, useImperativeHandle } from 'react';
const f = vi.hoisted(() => ({
  user: {
    uid: 'alice',
    email: 'alice@example.com',
    displayName: 'Alice',
    photoURL: null,
  },
  map: {
    name: 'Office',
    width: 2,
    height: 2,
    pixels: Uint8Array.of(0, 255, 205, 0),
    keepout: Uint8Array.of(0, 100, 0, 0),
    speed: Uint8Array.of(0, 0, 30, 0),
    meta: {
      resolution: 0.05,
      origin: [0, 0, 0],
      negate: 0,
      free_thresh: 0.196,
      occupied_thresh: 0.65,
      mode: 'trinary',
    },
  },
  save: vi.fn(),
  load: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
  onLeases: (_rows: any[]) => {},
  login: vi.fn(),
  draftRead: vi.fn(),
  draftWrite: vi.fn(),
  draftDelete: vi.fn(),
  lease: vi.fn(),
  reserve: vi.fn(() => 'new-map'),
  extraNames: [] as string[],
  global: false,
  workspaces: [] as any[],
  leases: [] as any[],
}));
vi.mock('firebase/auth', () => ({
  onAuthStateChanged: (_auth: unknown, callback: (u: unknown) => void) => {
    callback(f.user);
    return () => {};
  },
}));
vi.mock('../src/firebase', () => ({
  auth: { currentUser: f.user },
  db: {},
  finishLogin: async () => null,
  refreshAdminRole: async () => f.global,
  login: (...args: any[]) => f.login(...args),
  logout: async () => {},
  watchMaps: (update: (rows: any[]) => void) => {
    update([
      {
        id: 'map1',
        name: 'Office',
        width: 2,
        height: 2,
        resolution: 0.05,
        bytes: 1024,
        preview: 'data:',
        revision: 'r1',
        previousRevision: '',
        chunks: 1,
        trashed: false,
        updatedAt: { toDate: () => new Date() },
      },
      ...f.extraNames.map((name, i) => ({
        id: `extra-${i}`,
        name,
        trashed: false,
        width: 2,
        height: 2,
        resolution: 0.05,
        bytes: 100,
        preview: 'data:',
        updatedAt: { toDate: () => new Date() },
      })),
    ]);
    return () => {};
  },
  loadMap: (id: string, workspaceId?: string) => f.load(id, workspaceId),
  saveMap: (...args: any[]) => f.save(...args),
  renameMap: vi.fn(),
  trashMap: vi.fn(),
  errorMessage: (e: Error) => e.message,
  network: async (p: Promise<any>) => p,
}));
vi.mock('../src/workspaces', async (importOriginal) => ({
  ...(await importOriginal<any>()),
  watchWorkspaces: (_admin: boolean, update: (rows: any[]) => void) => {
    update(f.workspaces);
    return () => {};
  },
  watchLeases: (_id: string, update: (rows: any[]) => void) => {
    update(f.leases);
    f.onLeases = update;
    return () => {
      f.onLeases = () => {};
    };
  },
  reserveMapId: (...args: any[]) => f.reserve(...args),
  withLease: (...args: any[]) => f.lease(...args),
  acquireLease: (workspaceId: string, mapId: string, sessionId: string) =>
    f.acquire(workspaceId, mapId, sessionId),
  releaseLease: (...args: any[]) => f.release(...args),
  maintainEditLease: () => () => {},
}));
vi.mock('../src/Editor', async (importOriginal) => {
  const original = await importOriginal<any>();
  return {
    ...original,
    Editor: forwardRef(function FakeEditor(props: any, ref) {
      useImperativeHandle(ref, () => ({ prepare: async () => props.doc }));
      return (
        <div data-testid="editor" data-disabled={props.disabled} data-read-only={props.readOnly} />
      );
    }),
  };
});
vi.mock('../src/login-draft', () => ({
  readLoginDraft: (...args: any[]) => f.draftRead(...args),
  writeLoginDraft: (...args: any[]) => f.draftWrite(...args),
  deleteLoginDraft: (...args: any[]) => f.draftDelete(...args),
}));
vi.mock('../src/jobs', () => ({
  job: async (task: { action: string }) =>
    ['import', 'unpack'].includes(task.action) ? { ...f.map } : new Uint8Array(4),
}));
import App from '../src/App';
beforeEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  f.login.mockReset().mockResolvedValue(true);
  f.draftRead.mockReset();
  f.draftWrite.mockReset().mockResolvedValue('draft-key');
  f.draftDelete.mockReset().mockResolvedValue(undefined);
  f.global = false;
  f.workspaces = [];
  f.leases = [];
  f.extraNames = [];
  f.reserve.mockClear();
  f.lease
    .mockReset()
    .mockImplementation(async (workspaceId, mapId, action) =>
      action({ workspaceId, sessionId: 'copy-session' }),
    );
  f.save.mockReset().mockResolvedValue({ id: 'map1', revision: 'r2' });
  f.load.mockReset().mockImplementation(async (id: string, workspaceId?: string) => ({
    map: f.map,
    cloud: { id, revision: 'r1', ...(workspaceId ? { workspaceId } : {}) },
  }));
  f.acquire.mockReset().mockImplementation(async (workspaceId: string, mapId: string) => ({
    acquired: false,
    context: { workspaceId, mapId, sessionId: 'new' },
  }));
  f.release.mockReset().mockResolvedValue(undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      ({
        createImageData: (w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
        }),
        putImageData: () => {},
      }) as any,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/webp;base64,a');
});
async function open() {
  fireEvent.click(await screen.findByRole('button', { name: /^Office(?:\s|$)/ }));
  await screen.findByRole('textbox', { name: '지도 이름' });
}
describe('library and editor integration', () => {
  it('stores the source point cloud and the separate height range with the map', async () => {
    render(<App />);
    await open();
    fireEvent.click(screen.getByRole('button', { name: '지도 정보' }));
    const dialog = within(screen.getByRole('dialog', { name: '지도 정보' }));
    fireEvent.change(dialog.getByRole('combobox', { name: '원본 점군' }), {
      target: { value: '3d' },
    });
    fireEvent.change(dialog.getByRole('spinbutton', { name: 'LiDAR 설치 높이' }), {
      target: { value: '0.85' },
    });
    fireEvent.change(dialog.getByRole('spinbutton', { name: '포함한 최소 높이' }), {
      target: { value: '0.2' },
    });
    const max = dialog.getByRole('spinbutton', { name: '포함한 최대 높이' });
    fireEvent.change(max, { target: { value: '0.1' } });
    fireEvent.click(dialog.getByRole('button', { name: '적용' }));
    expect(dialog.getByRole('alert').textContent).toMatch(/최소 높이/);
    fireEvent.change(max, { target: { value: '1.4' } });
    fireEvent.click(dialog.getByRole('button', { name: '적용' }));
    expect(screen.queryByRole('dialog', { name: '지도 정보' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '저장', exact: true }));
    await waitFor(() => expect(f.save).toHaveBeenCalledOnce());
    expect(f.save.mock.calls[0][0].info.mapping).toMatchObject({
      dimension: '2d',
      point_cloud_dimension: '3d',
      lidar_height_m: 0.85,
      min_height_m: 0.2,
      max_height_m: 1.4,
    });
  });
  it('saves an inline name edit with Ctrl+S before the input loses focus', async () => {
    render(<App />);
    await open();
    const name = screen.getByRole('textbox', { name: '지도 이름' });
    fireEvent.change(name, { target: { value: 'Updated' } });
    fireEvent.keyDown(name, { key: 's', ctrlKey: true });
    await waitFor(() => expect(f.save).toHaveBeenCalled());
    expect(f.save.mock.calls[0][0].name).toBe('Updated');
  });
  it('cancels inline name changes with Escape', async () => {
    render(<App />);
    await open();
    const name = screen.getByRole('textbox', {
      name: '지도 이름',
    }) as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Unwanted' } });
    fireEvent.keyDown(name, { key: 'Escape' });
    expect(name.value).toBe('Office');
    expect(f.save).not.toHaveBeenCalled();
  });
  it('closes card menus with an outside click or Escape', async () => {
    render(<App />);
    await screen.findByRole('button', { name: /^Office(?:\s|$)/ });
    const summary = screen.getByLabelText('More'),
      details = summary.parentElement as HTMLDetailsElement;
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    fireEvent.pointerDown(document.body);
    expect(details.open).toBe(false);
    fireEvent.click(summary);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(details.open).toBe(false);
  });
  it('closes a card menu when selecting Rename', async () => {
    render(<App />);
    await screen.findByRole('button', { name: /^Office(?:\s|$)/ });
    const summary = screen.getByLabelText('More'),
      details = summary.parentElement as HTMLDetailsElement;
    fireEvent.click(summary);
    fireEvent.click(screen.getByRole('button', { name: '이름 변경' }));
    expect(details.open).toBe(false);
    expect(screen.getByRole('dialog', { name: '이름 변경' })).toBeTruthy();
  });
  it('shows ZIP size without the removed marketing headings', async () => {
    render(<App />);
    await screen.findByRole('button', { name: /^Office(?:\s|$)/ });
    expect(screen.getByTitle('ZIP 파일 크기').textContent).toBe('1.0 KiB');
    expect(screen.queryByText('MAP LIBRARY')).toBeNull();
    expect(screen.queryByText('WEB')).toBeNull();
  });
  it('keeps map deletion hidden for workspace members and opens occupied maps read-only', async () => {
    f.workspaces = [
      {
        id: 'team',
        name: 'Team',
        memberIds: ['alice', 'bob'],
        adminIds: ['bob'],
        deleted: false,
      },
    ];
    f.leases = [
      {
        id: 'map1',
        uid: 'bob',
        sessionId: 'occupied',
        name: 'Bob',
        active: true,
        updatedAt: { toMillis: () => Date.now() },
      },
    ];
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Team' }));
    fireEvent.click(screen.getByLabelText('More'));
    expect(screen.queryByRole('button', { name: '휴지통으로 이동' })).toBeNull();
    await open();
    expect(screen.getByTestId('editor').getAttribute('data-disabled')).toBe('false');
    expect(screen.getByTestId('editor').getAttribute('data-read-only')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('보기 전용');
    expect(screen.getByText('Bob · 편집 중')).toBeTruthy();
    expect((screen.getByRole('textbox', { name: '지도 이름' }) as HTMLInputElement).disabled).toBe(
      true,
    );
  });
  it('waits for the shared lock release before showing the list and opens the map for editing again', async () => {
    f.workspaces = [
      { id: 'team', name: 'Team', memberIds: ['alice'], adminIds: ['alice'], deleted: false },
    ];
    let activeSession: string | undefined;
    f.acquire.mockImplementation(async (workspaceId, mapId, sessionId) => {
      const acquired = !activeSession;
      if (acquired) {
        activeSession = sessionId;
        f.onLeases([
          {
            id: mapId,
            uid: 'alice',
            name: 'Alice',
            sessionId,
            active: true,
            updatedAt: { toMillis: Date.now },
          },
        ]);
      }
      return { acquired, context: { workspaceId, mapId, sessionId } };
    });
    let completeRelease!: () => void;
    const releasePending = new Promise<void>((resolve) => {
      completeRelease = resolve;
    });
    f.release.mockImplementationOnce(async () => {
      await releasePending;
      activeSession = undefined;
      f.onLeases([]);
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Team' }));
    await open();
    expect(screen.getByTestId('editor').getAttribute('data-disabled')).toBe('false');
    const firstSession = activeSession;
    const back = screen.getByRole('button', { name: '지도 목록', exact: true });
    fireEvent.click(back);
    await waitFor(() => expect(f.release).toHaveBeenCalledTimes(1));
    expect((back as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Office', exact: true })).toBeNull();
    await act(async () => completeRelease());
    await open();
    expect(screen.getByTestId('editor').getAttribute('data-disabled')).toBe('false');
    expect(activeSession).not.toBe(firstSession);
    expect(f.release).toHaveBeenCalledTimes(1);
  });
  it('enables edit after the lock expires and reloads the newest saved revision before editing', async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    f.workspaces = [
      { id: 'team', name: 'Team', memberIds: ['alice', 'bob'], adminIds: ['bob'], deleted: false },
    ];
    f.leases = [
      {
        id: 'map1',
        uid: 'bob',
        sessionId: 'occupied',
        name: 'Bob',
        active: true,
        updatedAt: { toMillis: () => startedAt },
      },
    ];
    f.load.mockImplementationOnce(async () => ({
      map: f.map,
      cloud: { id: 'map1', revision: 'r1', workspaceId: 'team' },
    }));
    f.load.mockResolvedValueOnce({
      map: { ...f.map, name: 'Latest saved map' },
      cloud: { id: 'map1', revision: 'r2', workspaceId: 'team' },
    });
    const { unmount } = render(<App />);
    try {
      await act(async () => {});
      fireEvent.click(screen.getByRole('button', { name: 'Team' }));
      await act(async () =>
        fireEvent.click(screen.getByRole('button', { name: 'Office', exact: true })),
      );
      const start = screen.getByRole('button', { name: '편집 시작' }) as HTMLButtonElement;
      expect(start.disabled).toBe(true);
      expect(screen.getByText('30 s')).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(29_000);
      });
      expect(start.disabled).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(start.disabled).toBe(false);
      f.acquire.mockImplementationOnce(async () => {
        f.onLeases([
          {
            id: 'map1',
            uid: 'alice',
            name: 'Alice',
            sessionId: 'new',
            active: true,
            updatedAt: { toMillis: Date.now },
          },
        ]);
        return {
          acquired: true,
          context: { mapId: 'map1', workspaceId: 'team', sessionId: 'new' },
        };
      });
      await act(async () => fireEvent.click(start));
      expect((screen.getByRole('textbox', { name: '지도 이름' }) as HTMLInputElement).value).toBe(
        'Latest saved map',
      );
      expect(screen.getByTestId('editor').getAttribute('data-disabled')).toBe('false');
      expect(screen.getByTestId('editor').getAttribute('data-read-only')).toBe('false');
      expect(f.load).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });
});

describe('tutorial practice isolation', () => {
  function startFromAccount() {
    expect(screen.queryByRole('button', { name: '튜토리얼', exact: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '계정' }));
    const menu = within(screen.getByRole('dialog', { name: '계정' }));
    fireEvent.click(menu.getByRole('button', { name: '튜토리얼', exact: true }));
    expect(screen.queryByRole('dialog', { name: '계정' })).toBeNull();
  }
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(4),
      }),
    );
  });
  it('opens a practice map and never calls cloud save', async () => {
    render(<App />);
    startFromAccount();
    await screen.findByRole('region', { name: '튜토리얼' });
    expect(screen.getByText('예제 지도')).toBeTruthy();
    const name = screen.getByRole('textbox', { name: '지도 이름' });
    fireEvent.change(name, { target: { value: 'Practice only' } });
    fireEvent.keyDown(name, { key: 's', ctrlKey: true });
    await screen.findByText(/저장 동작을 연습했습니다/);
    expect(f.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '튜토리얼 종료' }));
    expect(screen.queryByTestId('editor')).toBeNull();
    expect(screen.queryByTestId('tutorial')).toBeNull();
  });
  it('advances instructions and restores the previous step', async () => {
    render(<App />);
    startFromAccount();
    await screen.findByRole('region', { name: '튜토리얼' });
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    expect(screen.getByText('세 가지 색')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '이전' }));
    expect(screen.getByText('예제 지도')).toBeTruthy();
  });
  it('keeps tutorial out of the compact editor map actions', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    render(<App />);
    await open();
    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    const mapActions = within(screen.getByRole('dialog', { name: '더 보기' }));
    expect(mapActions.getByRole('button', { name: /다운로드/ })).toBeTruthy();
    expect(mapActions.queryByRole('button', { name: '튜토리얼', exact: true })).toBeNull();
    fireEvent.pointerDown(document.body);
    startFromAccount();
    await screen.findByRole('region', { name: '튜토리얼' });
    fireEvent.click(screen.getByRole('button', { name: '계정' }));
    const menu = within(screen.getByRole('dialog', { name: '계정' }));
    expect(menu.getByRole<HTMLButtonElement>('button', { name: '튜토리얼' }).disabled).toBe(true);
  });
});

describe('map duplication', () => {
  async function copy() {
    await screen.findByRole('button', { name: 'Office', exact: true });
    const menu = screen.getAllByLabelText('More')[0];
    fireEvent.click(menu);
    fireEvent.click(within(menu.parentElement!).getByRole('button', { name: '복제', exact: true }));
    await waitFor(() => expect(f.save).toHaveBeenCalled());
    expect((menu.parentElement as HTMLDetailsElement).open).toBe(false);
    return f.save.mock.calls[0];
  }
  it('creates a separate map containing both masks and metadata without overwriting the original', async () => {
    render(<App />);
    const args = await copy();
    expect(args[0]).toEqual({ ...f.map, name: 'Office (복사본)' });
    expect(args[2]).toBeUndefined();
    expect(f.map.name).toBe('Office');
    expect(f.lease).not.toHaveBeenCalled();
  });
  it('numbers copies when a name is already used', async () => {
    f.extraNames = ['Office (복사본)', 'Office (복사본 2)'];
    render(<App />);
    expect((await copy())[0].name).toBe('Office (복사본 3)');
  });
  it('lets workspace members create a copy under a new map lease', async () => {
    f.workspaces = [
      { id: 'team', name: 'Team', memberIds: ['alice', 'bob'], adminIds: ['bob'], deleted: false },
    ];
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Team', exact: true }));
    const args = await copy();
    expect(f.lease.mock.calls[0].slice(0, 2)).toEqual(['team', 'new-map']);
    expect(args[2]).toEqual({ id: 'new-map', revision: '', workspaceId: 'team' });
    expect(args[3]).toEqual({ workspaceId: 'team', sessionId: 'copy-session' });
  });
});

it('cancels duplication if the signed-in account changes while loading the source', async () => {
  const { auth } = await import('../src/firebase');
  const original = auth.currentUser;
  try {
    render(<App />);
    await screen.findByRole('button', { name: 'Office', exact: true });
    fireEvent.click(screen.getByLabelText('More'));
    fireEvent.click(screen.getByRole('button', { name: '복제', exact: true }));
    Object.assign(auth, { currentUser: { uid: 'different-account' } });
    await screen.findByText('로그인 계정이 바뀌었습니다. 다시 시도하세요.');
    expect(f.save).not.toHaveBeenCalled();
  } finally {
    Object.assign(auth, { currentUser: original });
  }
});

afterEach(() => vi.unstubAllGlobals());
describe('mobile layout and redirect recovery', () => {
  it('resizes for the on-screen keyboard without forcing the page zoom back', async () => {
    const view = Object.assign(new EventTarget(), { height: 800, scale: 1 });
    vi.stubGlobal('visualViewport', view);
    const { unmount } = render(<App />);
    await screen.findByRole('button', { name: /^Office(?:\s|$)/ });
    view.height = 480;
    fireEvent(view, new Event('resize'));
    expect(document.documentElement.style.getPropertyValue('--app-height')).toBe('480px');
    view.scale = 2;
    view.height = 240;
    fireEvent(view, new Event('resize'));
    expect(document.documentElement.style.getPropertyValue('--app-height')).toBe('480px');
    unmount();
    expect(document.documentElement.style.getPropertyValue('--app-height')).toBe('');
  });
  function compact() {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  }
  it('moves download and upload into an outside-dismissible editor menu', async () => {
    compact();
    render(<App />);
    await open();
    expect(screen.queryByRole('button', { name: '다운로드 · ZIP' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '더 보기' }));
    expect(screen.getByRole('dialog', { name: '더 보기' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '다운로드 · ZIP' })).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog', { name: '더 보기' })).toBeNull();
  });
  it('opens a readable workspace switcher and closes it after a selection or Escape', async () => {
    compact();
    f.workspaces = [
      { id: 'team', name: 'Robot team', adminIds: ['alice'], memberIds: ['alice'], deleted: false },
    ];
    render(<App />);
    const trigger = await screen.findByRole('button', { name: '공유 워크스페이스' });
    fireEvent.click(trigger);
    expect(document.getElementById('library-navigation')!.classList.contains('open')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Robot team' }));
    expect(trigger.textContent).toBe('Robot team');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
  it('restores a redirect checkpoint locally without writing to any account', async () => {
    window.history.replaceState(null, '', '/?authDraft=abc');
    f.draftRead.mockResolvedValue({ bytes: Uint8Array.of(1, 2), name: 'Office' });
    render(<App />);
    expect(
      ((await screen.findByRole('textbox', { name: '지도 이름' })) as HTMLInputElement).value,
    ).toBe('Office');
    await waitFor(() => expect(f.draftDelete).toHaveBeenCalledWith('abc'));
    expect(location.search).toBe('');
    expect(f.save).not.toHaveBeenCalled();
    expect(
      (screen.getByRole('button', { name: '저장', exact: true }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });
  it('checkpoints a local map before redirecting and waits for another Save after return', async () => {
    const { auth } = await import('../src/firebase'),
      previous = auth.currentUser;
    Object.assign(auth, { currentUser: null });
    try {
      compact();
      render(<App />);
      await open();
      fireEvent.change(screen.getByRole('textbox', { name: '지도 이름' }), {
        target: { value: 'Unsaved mobile map' },
      });
      f.login.mockImplementation(async (before: () => Promise<void>) => {
        await before();
        return false;
      });
      fireEvent.click(screen.getByRole('button', { name: '저장', exact: true }));
      await waitFor(() => expect(location.search).toContain('authDraft=draft-key'));
      expect(f.draftWrite).toHaveBeenCalledWith(expect.any(Uint8Array), 'Unsaved mobile map');
      expect(f.save).not.toHaveBeenCalled();
      const unload = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(false);
    } finally {
      Object.assign(auth, { currentUser: previous });
    }
  });
  it('stays in the editor when local storage cannot protect the map', async () => {
    const { auth } = await import('../src/firebase'),
      previous = auth.currentUser;
    Object.assign(auth, { currentUser: null });
    try {
      render(<App />);
      await open();
      f.login.mockImplementation(async (before: () => Promise<void>) => {
        await before();
        return false;
      });
      f.draftWrite.mockRejectedValue(Error('Quota'));
      fireEvent.change(screen.getByRole('textbox', { name: '지도 이름' }), {
        target: { value: 'Keep my map' },
      });
      fireEvent.click(screen.getByRole('button', { name: '저장', exact: true }));
      await screen.findByText(/편집 내용을 임시 보관하지 못했습니다/);
      expect(location.search).toBe('');
      expect(f.save).not.toHaveBeenCalled();
      expect((screen.getByRole('textbox', { name: '지도 이름' }) as HTMLInputElement).value).toBe(
        'Keep my map',
      );
      const unload = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(true);
    } finally {
      Object.assign(auth, { currentUser: previous });
    }
  });
});
