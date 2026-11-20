import { auth } from './firebase';
import { acquireLease, maintainEditLease, releaseLease, type EditContext } from './workspaces';

const LEAVE_TIMEOUT_MS = 3_000;

export type WorkspaceEdit = {
  context: EditContext;
  release: () => Promise<void>;
  leave: () => Promise<void>;
};

function holdBrowserLock(name: string): Promise<(() => Promise<void>) | undefined> {
  return new Promise((resolve) => {
    const locks = globalThis.navigator?.locks;
    if (!locks) {
      resolve(undefined);
      return;
    }
    let release: () => void;
    const released = new Promise<void>((done) => {
      release = done;
    });
    const request = locks.request(name, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
      if (!lock) {
        resolve(undefined);
        return;
      }
      resolve(async () => {
        release();
        await request;
      });
      await released;
    });
    void request.catch(() => resolve(undefined));
  });
}

export async function startWorkspaceEdit(
  workspaceId: string,
  mapId: string,
): Promise<WorkspaceEdit | undefined> {
  const uid = auth.currentUser?.uid;
  if (!uid) throw Error('로그인하세요.');
  const key = 'map-editor:edit-lease:' + JSON.stringify([uid, workspaceId, mapId]);
  const sessionId = crypto.randomUUID();
  const browserLock = (id: string) => holdBrowserLock(key + ':' + id).catch(() => undefined);
  const stillSignedIn = () => auth.currentUser?.uid === uid;
  const forget = (id: string) => {
    try {
      if (sessionStorage.getItem(key) === id) sessionStorage.removeItem(key);
    } catch {}
  };

  let previous: string | null = null;
  try {
    previous = sessionStorage.getItem(key);
  } catch {}
  if (previous && /^[\da-f-]{36}$/i.test(previous)) {
    // A newly opened or duplicated tab can inherit sessionStorage. The old
    // document must have released its browser lock before the ID can be reused.
    const unlock = await browserLock(previous);
    if (unlock) {
      try {
        if (stillSignedIn()) {
          await releaseLease({ workspaceId, mapId, sessionId: previous }, uid);
          if (stillSignedIn()) forget(previous);
        }
      } finally {
        await unlock();
      }
    }
  }
  if (!stillSignedIn()) throw Error('로그인 계정이 바뀌었습니다. 다시 시도하세요.');

  // Rotate the Firestore session even when recovering the same tab. A request
  // still in flight from the old document can only release the previous ID.
  const unlock = await browserLock(sessionId);
  try {
    if (!stillSignedIn()) throw Error('로그인 계정이 바뀌었습니다. 다시 시도하세요.');
    if (unlock) {
      try {
        sessionStorage.setItem(key, sessionId);
      } catch {}
    }
    const { acquired, context } = await acquireLease(workspaceId, mapId, sessionId);
    if (!acquired) {
      if (unlock) forget(sessionId);
      await unlock?.();
      return undefined;
    }

    const stop = maintainEditLease(context);
    let releasing: Promise<void> | undefined;
    const release = () =>
      (releasing ??= (async () => {
        await releaseLease(context, uid);
        if (unlock && stillSignedIn()) forget(sessionId);
        stop();
        await unlock?.();
      })().catch((error) => {
        // A failed "Finish editing" leaves the session open so it can retry.
        releasing = undefined;
        throw error;
      }));
    let leaving: Promise<void> | undefined;
    const leave = () =>
      (leaving ??= (async () => {
        stop();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          if (navigator.onLine) {
            // The exact-session transaction can finish after navigation, but
            // cannot unlock a replacement session.
            await Promise.race([
              release(),
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(Error('Edit lock release timed out')),
                  LEAVE_TIMEOUT_MS,
                );
              }),
            ]);
          }
        } finally {
          clearTimeout(timer);
          await unlock?.();
        }
      })());
    if (!stillSignedIn()) {
      await leave();
      throw Error('로그인 계정이 바뀌었습니다. 다시 시도하세요.');
    }
    return { context, release, leave };
  } catch (error) {
    // A timed-out acquisition may still commit. Keep its ID for recovery.
    await unlock?.();
    throw error;
  }
}
