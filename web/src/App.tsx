import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  ArrowLeft,
  CircleHelp,
  Download,
  Info,
  LoaderCircle,
  LockKeyhole,
  Save,
  MoreHorizontal,
  Pencil,
  Upload,
  X,
} from 'lucide-react';
import {
  auth,
  login,
  logout,
  finishLogin,
  watchMaps,
  saveMap,
  loadMap,
  renameMap,
  trashMap,
  errorMessage,
  refreshAdminRole,
  type CloudMap,
  type CloudRef,
} from './firebase';
import { Editor, IconButton, type EditorHandle } from './Editor';
import { AccountMenu } from './AccountMenu';
import { Library } from './Library';
import { WorkspaceDialog, JoinWorkspaceDialog } from './WorkspaceDialog';
import {
  reserveMapId,
  watchLeases,
  watchWorkspaces,
  canManage,
  leaseRemaining,
  withLease,
  forceReleaseLease,
  type Workspace,
  type EditLease,
} from './workspaces';
import { startWorkspaceEdit, type WorkspaceEdit } from './edit-lease';
import { safeName, type MapDoc, type NamedFile } from './map';
import { MapHistory, type PixelEdit } from './history';
import { MapInfoDialog } from './MapInfoDialog';
import { translator, type Lang } from './i18n';
import { job } from './jobs';
import { Tutorial } from './Tutorial';
import { Downloads } from './Downloads';
import { useCompact } from './mobile';
import { Popover } from './Popover';
import { writeLoginDraft, readLoginDraft, deleteLoginDraft } from './login-draft';
import { tutorialLabels, tutorialSteps } from './tutorial';

function thumbnail(doc: MapDoc) {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 180;
  const ctx = canvas.getContext('2d')!,
    out = ctx.createImageData(320, 180),
    z = Math.min(300 / doc.width, 160 / doc.height),
    ox = (320 - doc.width * z) / 2,
    oy = (180 - doc.height * z) / 2;
  for (let y = 0; y < 180; y++)
    for (let x = 0; x < 320; x++) {
      const p = (y * 320 + x) * 4,
        sx = Math.floor((x - ox) / z),
        sy = Math.floor((y - oy) / z);
      out.data[p + 3] = 255;
      if (sx < 0 || sy < 0 || sx >= doc.width || sy >= doc.height) {
        out.data[p] = 24;
        out.data[p + 1] = 26;
        out.data[p + 2] = 30;
        continue;
      }
      const index = sy * doc.width + sx,
        gray = doc.pixels[index];
      out.data[p] = out.data[p + 1] = out.data[p + 2] = gray;
      if (doc.keepout?.[index] && doc.keepout[index] !== 255) {
        out.data[p] = gray * 0.45 + 213 * 0.55;
        out.data[p + 1] = gray * 0.45 + 121 * 0.55;
        out.data[p + 2] = gray * 0.45 + 114 * 0.55;
      }
      if (doc.speed?.[index] && doc.speed[index] !== 255) {
        out.data[p] = gray * 0.45 + 114 * 0.55;
        out.data[p + 1] = gray * 0.45 + 154 * 0.55;
        out.data[p + 2] = gray * 0.45 + 201 * 0.55;
      }
    }
  ctx.putImageData(out, 0, 0);
  return canvas.toDataURL('image/webp', 0.75);
}
function downloadBytes(bytes: Uint8Array, name: string) {
  const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName(name)}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function preference(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const compact = useCompact(),
    redirecting = useRef(false);
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const resized = () => {
      if (view.scale === 1)
        document.documentElement.style.setProperty('--app-height', `${view.height}px`);
    };
    resized();
    view.addEventListener('resize', resized);
    return () => {
      view.removeEventListener('resize', resized);
      document.documentElement.style.removeProperty('--app-height');
    };
  }, []);
  const [lang, setLang] = useState<Lang>(() => {
    const value = preference('map-editor-language', 'ko');
    return ['ko', 'en', 'ja', 'zh'].includes(value) ? (value as Lang) : 'ko';
  });
  const [theme, setTheme] = useState(() => preference('map-editor-theme', 'dark')),
    t = useMemo(() => translator(lang), [lang]);
  const [user, setUser] = useState<User | null>(null),
    [authReady, setAuthReady] = useState(false),
    [globalAdmin, setGlobalAdmin] = useState(false),
    [roleReady, setRoleReady] = useState(false);
  const [records, setRecords] = useState<CloudMap[]>([]),
    [listReady, setListReady] = useState(false),
    [listError, setListError] = useState(''),
    [reload, setReload] = useState(0);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]),
    [workspaceId, setWorkspaceId] = useState<string>(),
    [workspaceDialog, setWorkspaceDialog] = useState<'create' | 'manage' | 'trash' | null>(null);
  const [current, setCurrent] = useState<MapDoc | null>(null),
    [cloud, setCloud] = useState<CloudRef>(),
    [dirty, setDirty] = useState(false),
    [draft, setDraft] = useState(false),
    [nameDraft, setNameDraft] = useState<string | null>(null),
    [session, setSession] = useState(0);
  const [editingWorkspaceId, setEditingWorkspaceId] = useState<string>(),
    [workspaceEdit, setWorkspaceEdit] = useState<WorkspaceEdit>(),
    [leaseWorkspace, setLeaseWorkspace] = useState<string>(),
    [leases, setLeases] = useState<EditLease[]>([]),
    [clock, setClock] = useState(Date.now());
  const [busy, setBusy] = useState(false),
    [desktop, setDesktop] = useState(() => location.pathname === '/desktop'),
    [tutorialIndex, setTutorialIndex] = useState<number | null>(null),
    [toast, setToast] = useState(''),
    [upload, setUpload] = useState(false),
    [infoOpen, setInfoOpen] = useState(false),
    [trash, setTrash] = useState(false),
    [rename, setRename] = useState<{ id: string; name: string } | null>(null),
    [online, setOnline] = useState(navigator.onLine),
    [joinLink, setJoinLink] = useState<string | null>(() =>
      new URLSearchParams(location.search).get('workspace'),
    );
  const currentRef = useRef<MapDoc | null>(null),
    historyRef = useRef(new MapHistory()),
    savedName = useRef<string | undefined>(undefined),
    previousWorkspaces = useRef<Workspace[]>([]),
    owner = useRef<string | null>(null),
    busyRef = useRef(false),
    editor = useRef<EditorHandle>(null),
    input = useRef<HTMLInputElement>(null);
  const tutorialScope = useRef<string | undefined>(undefined);
  const showDesktop = () => {
    setDesktop(true);
    window.history.pushState(null, '', `/desktop${location.search}`);
  };
  const closeDesktop = () => {
    setDesktop(false);
    if (location.pathname === '/desktop')
      window.history.replaceState(null, '', `/${location.search}`);
  };
  useEffect(() => {
    const changed = () => setDesktop(location.pathname === '/desktop');
    window.addEventListener('popstate', changed);
    return () => window.removeEventListener('popstate', changed);
  }, []);
  currentRef.current = current;
  const editContext = workspaceEdit?.context;
  const leaseScope = editingWorkspaceId ?? workspaceId;
  const activeLease =
    leaseWorkspace === leaseScope ? leases.find((lease) => lease.id === cloud?.id) : undefined;
  const remaining = leaseRemaining(activeLease, clock);
  const leaseHeld =
    online &&
    remaining > 0 &&
    !!editContext &&
    activeLease?.uid === user?.uid &&
    activeLease?.sessionId === editContext.sessionId;
  const holder = remaining > 0 ? activeLease : undefined;
  const showingCountdown = !!current && !!holder && !leaseHeld;
  const selectedWorkspace = workspaces.find((w) => w.id === workspaceId && !w.deleted),
    workspaceManager = canManage(selectedWorkspace, globalAdmin),
    nameChanged = !!nameDraft?.trim() && nameDraft.trim() !== current?.name,
    unsaved = dirty || draft || nameChanged,
    readOnly = !!editingWorkspaceId && !leaseHeld;
  const run = useCallback(async (task: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await task();
    } catch (e) {
      setToast(errorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = lang;
    try {
      localStorage.setItem('map-editor-theme', theme);
      localStorage.setItem('map-editor-language', lang);
    } catch {}
  }, [theme, lang]);
  useEffect(() => {
    const timer = setTimeout(() => setToast(''), 9000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    void finishLogin().catch((e) => setToast(errorMessage(e)));
    return onAuthStateChanged(auth, (next) => {
      if (owner.current && owner.current !== next?.uid) {
        setCloud(undefined);
        setRecords([]);
        setDirty(true);
        historyRef.current = new MapHistory();
        setWorkspaceEdit(undefined);
      }
      owner.current = next?.uid || null;
      setUser(next);
      setAuthReady(true);
    });
  }, []);
  useEffect(() => {
    let active = true;
    setRoleReady(false);
    setGlobalAdmin(false);
    if (!user) {
      setRoleReady(true);
      setWorkspaceId(undefined);
      setWorkspaceEdit(undefined);
      return;
    }
    void refreshAdminRole()
      .then((value) => {
        if (active) {
          setGlobalAdmin(value);
          setRoleReady(true);
        }
      })
      .catch(() => {
        if (active) setRoleReady(true);
      });
    return () => {
      active = false;
    };
  }, [user?.uid]);
  useEffect(() => {
    setWorkspaces([]);
    previousWorkspaces.current = [];
    if (!user || !roleReady) return;
    return watchWorkspaces(
      globalAdmin,
      (next) => {
        const previous = previousWorkspaces.current;
        setWorkspaceId((old) =>
          old && previous.some((w) => w.id === old) && !next.some((w) => w.id === old && !w.deleted)
            ? undefined
            : old,
        );
        previousWorkspaces.current = next;
        setWorkspaces(next);
      },
      (e) => setToast(errorMessage(e)),
    );
  }, [user?.uid, roleReady, globalAdmin]);
  useEffect(() => {
    setRecords([]);
    setListError('');
    setListReady(!user);
    if (!user) return;
    return watchMaps(
      (items) => {
        setRecords(items);
        setListReady(true);
      },
      (e) => {
        setListError(errorMessage(e));
        setListReady(true);
      },
      workspaceId,
    );
  }, [user?.uid, workspaceId, reload]);
  useEffect(() => {
    setLeases([]);
    setLeaseWorkspace(leaseScope);
    if (!leaseScope || !user) return;
    return watchLeases(
      leaseScope,
      (next) => {
        setClock(Date.now());
        setLeases(next);
      },
      () => setLeases([]),
    );
  }, [leaseScope, user?.uid]);
  useEffect(() => {
    if (!leaseScope || !leases.length) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const now = Date.now();
      setClock(now);
      let nextExpiry = Infinity;
      for (const lease of leases) {
        const left = leaseRemaining(lease, now);
        if (left > 0) nextExpiry = Math.min(left, nextExpiry);
      }
      if (Number.isFinite(nextExpiry)) {
        timer = setTimeout(tick, showingCountdown ? Math.min(1000, nextExpiry) : nextExpiry);
      }
    };
    const resync = () => {
      clearTimeout(timer);
      tick();
    };
    resync();
    document.addEventListener('visibilitychange', resync);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resync);
    };
  }, [leaseScope, leases, showingCountdown]);
  useEffect(() => {
    if (!workspaceEdit) return;
    return () => {
      void workspaceEdit.leave().catch(() => {});
    };
  }, [workspaceEdit]);
  useEffect(() => {
    const handler = () => setOnline(navigator.onLine);
    window.addEventListener('online', handler);
    window.addEventListener('offline', handler);
    return () => {
      window.removeEventListener('online', handler);
      window.removeEventListener('offline', handler);
    };
  }, []);
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (!redirecting.current && current && (unsaved || busy)) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [current, unsaved, busy]);
  const commit = useCallback((next: MapDoc, edit?: PixelEdit) => {
    const old = currentRef.current;
    if (!old || old === next || !historyRef.current.record(old, next, edit)) return;
    currentRef.current = next;
    setCurrent(next);
    setDirty(historyRef.current.dirty);
  }, []);
  const reset = (map: MapDoc, saved?: CloudRef, activeEdit?: WorkspaceEdit) => {
    currentRef.current = map;
    setCurrent(map);
    setCloud(saved);
    setDirty(!saved?.revision);
    setInfoOpen(false);
    setDraft(false);
    setNameDraft(null);
    setSession((v) => v + 1);
    setEditingWorkspaceId(saved?.workspaceId);
    setWorkspaceEdit(activeEdit);
    savedName.current = saved?.revision ? map.name : undefined;
    historyRef.current = new MapHistory(!!saved?.revision);
  };
  useEffect(() => {
    const key = new URLSearchParams(location.search).get('authDraft');
    if (!key) return;
    void run(async () => {
      const checkpoint = await readLoginDraft(key);
      if (!checkpoint) throw Error(t('draftMissing'));
      const map = await job<MapDoc>({ action: 'unpack', bytes: checkpoint.bytes });
      reset({ ...map, name: checkpoint.name });
      closeDesktop();
      const url = new URL(location.href);
      url.searchParams.delete('authDraft');
      window.history.replaceState(null, '', url);
      void deleteLoginDraft(key).catch(() => {});
      setToast(t('draftRestored'));
    });
  }, []);
  const signIn = async (prepared?: MapDoc) => {
    let key: string | undefined;
    try {
      return await login(async () => {
        const doc = currentRef.current;
        if (doc && tutorialIndex === null) {
          const map = prepared ?? (await editor.current!.prepare());
          const name = nameDraft?.trim() || map.name;
          const bytes = await job<Uint8Array>({ action: 'pack', doc: { ...map, name } });
          try {
            key = await writeLoginDraft(bytes, name);
          } catch {
            throw Error(t('draftFailed'));
          }
          const url = new URL(location.href);
          url.searchParams.set('authDraft', key);
          window.history.replaceState(null, '', url);
        }
        redirecting.current = true;
      });
    } catch (error) {
      redirecting.current = false;
      if (key) {
        const url = new URL(location.href);
        url.searchParams.delete('authDraft');
        window.history.replaceState(null, '', url);
        void deleteLoginDraft(key).catch(() => {});
      }
      throw error;
    }
  };
  const replay = (direction: 'undo' | 'redo') => {
    if (!currentRef.current || busyRef.current || readOnly) return;
    const next = historyRef.current[direction](currentRef.current);
    if (!next) return;
    currentRef.current = next;
    setCurrent(next);
    setDirty(historyRef.current.dirty);
  };
  const leave = () => !current || !unsaved || confirm(t('leave'));
  const leaveWorkspaceEdit = async () => {
    try {
      await workspaceEdit?.leave();
    } catch {
      setToast(t('leaseReleaseUnconfirmed'));
    } finally {
      setWorkspaceEdit(undefined);
    }
  };
  const closeTutorial = () => {
    setTutorialIndex(null);
    setCurrent(null);
    setCloud(undefined);
    setDirty(false);
    setDraft(false);
    setNameDraft(null);
    setWorkspaceEdit(undefined);
    setEditingWorkspaceId(undefined);
    setWorkspaceId(tutorialScope.current);
    setInfoOpen(false);
    historyRef.current = new MapHistory();
  };
  const startTutorial = () => {
    if (busyRef.current || !leave()) return;
    void run(async () => {
      const files: NamedFile[] = await Promise.all(
        ['office.yaml', 'office.pgm'].map(async (name) => {
          const response = await fetch(`/tutorial/${name}`);
          if (!response.ok) throw Error('Unable to load the tutorial map.');
          return { name, bytes: new Uint8Array(await response.arrayBuffer()) };
        }),
      );
      const map = await job<MapDoc>({ action: 'import', files });
      await leaveWorkspaceEdit();
      tutorialScope.current = workspaceId;
      setWorkspaceId(undefined);
      setTrash(false);
      closeDesktop();
      reset(map);
      setTutorialIndex(0);
    });
  };
  useEffect(() => {
    if (tutorialIndex === null) return;
    editor.current?.guide?.(tutorialSteps(lang)[tutorialIndex].setup);
  }, [tutorialIndex, session]);
  const closeMap = () => {
    if (desktop) {
      closeDesktop();
      return;
    }
    if (tutorialIndex !== null) {
      if (!busy) closeTutorial();
      return;
    }
    if (busyRef.current || !leave()) return;
    void run(async () => {
      await leaveWorkspaceEdit();
      setCurrent(null);
      setInfoOpen(false);
      historyRef.current = new MapHistory();
      setDirty(false);
      setDraft(false);
      setNameDraft(null);
      setEditingWorkspaceId(undefined);
    });
  };
  const openFiles = (files: FileList | File[]) => {
    if (tutorialIndex !== null) return;
    if (!files.length || busyRef.current || !leave()) return;
    void run(async () => {
      const selected = Array.from(files);
      if (selected.length > 12 || selected.reduce((sum, f) => sum + f.size, 0) > 128 * 1024 * 1024)
        throw Error('최대 128 MiB의 지도 파일을 선택하세요.');
      const data: NamedFile[] = await Promise.all(
        selected.map(async (f) => ({
          name: f.name,
          bytes: new Uint8Array(await f.arrayBuffer()),
        })),
      );
      const map = await job<MapDoc>({ action: 'import', files: data });
      if (workspaceId) {
        const uid = auth.currentUser?.uid,
          id = reserveMapId(workspaceId),
          lease = await startWorkspaceEdit(workspaceId, id);
        if (!lease) throw Error(t('editLocked'));
        try {
          await leaveWorkspaceEdit();
          if (auth.currentUser?.uid !== uid) throw Error(t('accountChanged'));
          reset(map, { id, revision: '', workspaceId }, lease);
        } catch (error) {
          await lease.leave().catch(() => {});
          throw error;
        }
      } else {
        await leaveWorkspaceEdit();
        reset(map);
      }
      setUpload(false);
      closeDesktop();
    });
  };
  const persist = async () => {
    if (!current || readOnly) throw Error(t('viewOnly'));
    const desiredName = (nameDraft ?? current.name).trim() || current.name,
      prepared = await editor.current!.prepare(),
      map = prepared.name === desiredName ? prepared : { ...prepared, name: desiredName };
    if (map !== prepared) commit(map);
    setNameDraft(null);
    if (tutorialIndex !== null) {
      historyRef.current.markSaved();
      setDirty(false);
      setDraft(false);
      setToast(tutorialLabels[lang].saved);
      return;
    }
    if (!auth.currentUser && !(await signIn(map))) return;
    const result = await saveMap(map, thumbnail(map), cloud, editContext);
    setCloud(result);
    savedName.current = map.name;
    historyRef.current.markSaved();
    setDirty(false);
    setDraft(false);
    setToast(t('saved'));
  };
  const save = () => {
    if (current && unsaved && !readOnly) void run(persist);
  };
  const openRecord = (record: CloudMap) =>
    void run(async () => {
      const uid = auth.currentUser?.uid;
      const lease = workspaceId ? await startWorkspaceEdit(workspaceId, record.id) : undefined;
      try {
        const result = await loadMap(record.id, workspaceId);
        if (auth.currentUser?.uid !== uid) throw Error(t('accountChanged'));
        reset(result.map, result.cloud, lease);
      } catch (error) {
        await lease?.leave().catch(() => {});
        throw error;
      }
    });
  const duplicate = (record: CloudMap) =>
    void run(async () => {
      const uid = auth.currentUser?.uid;
      const checkAccount = () => {
        if (!uid || auth.currentUser?.uid !== uid) throw Error(t('accountChanged'));
      };
      checkAccount();
      const source = await loadMap(record.id, workspaceId),
        names = new Set(records.map((r) => r.name));
      checkAccount();
      let name = '',
        number = 1;
      do {
        const suffix = ` (${t('copySuffix')}${number === 1 ? '' : ` ${number}`})`;
        name = source.map.name.slice(0, 120 - suffix.length).trimEnd() + suffix;
        number++;
      } while (names.has(name));
      const copy = { ...source.map, name },
        preview = thumbnail(copy);
      if (workspaceId) {
        const id = reserveMapId(workspaceId);
        await withLease(workspaceId, id, (scope) => {
          checkAccount();
          return saveMap(copy, preview, { id, revision: '', workspaceId }, scope);
        });
      } else await saveMap(copy, preview);
      setToast(t('duplicated'));
    });
  const download = (record?: CloudMap) =>
    void run(async () => {
      const map = record
          ? (await loadMap(record.id, workspaceId)).map
          : await editor.current!.prepare(),
        output = !record && nameDraft?.trim() ? { ...map, name: nameDraft.trim() } : map;
      downloadBytes(await job<Uint8Array>({ action: 'pack', doc: output }), output.name);
    });
  const editAgain = () =>
    void run(async () => {
      if (!editingWorkspaceId) return;
      const uid = auth.currentUser?.uid;
      const id = cloud?.id || reserveMapId(editingWorkspaceId),
        lease = await startWorkspaceEdit(editingWorkspaceId, id);
      if (!lease) throw Error(t('editLocked'));
      try {
        if (cloud?.revision) {
          const result = await loadMap(id, editingWorkspaceId);
          if (auth.currentUser?.uid !== uid) throw Error(t('accountChanged'));
          const changed =
            result.cloud.revision !== cloud.revision || result.map.name !== savedName.current;
          if (changed) {
            if (unsaved) throw Error(t('mapChangedWhileEditing'));
            reset(result.map, result.cloud, lease);
            return;
          }
        }
        setCloud(cloud || { id, revision: '', workspaceId: editingWorkspaceId });
        setWorkspaceEdit(lease);
      } catch (e) {
        await lease.leave().catch(() => {});
        throw e;
      }
    });
  const finishEditing = () =>
    void run(async () => {
      if (unsaved) await persist();
      await workspaceEdit?.release();
      setWorkspaceEdit(undefined);
    });
  const remove = (record: CloudMap, trashed: boolean) =>
    void run(async () => {
      if (workspaceId)
        await withLease(workspaceId, record.id, (scope) => trashMap(record.id, trashed, scope));
      else await trashMap(record.id, trashed);
      setToast(t(trashed ? 'remove' : 'restore'));
    });
  const signout = () => {
    if (!leave()) return;
    void run(async () => {
      await leaveWorkspaceEdit();
      await logout();
      setCurrent(null);
      setInfoOpen(false);
      historyRef.current = new MapHistory();
      setCloud(undefined);
      setDirty(false);
      setTutorialIndex(null);
    });
  };
  const clearJoin = () => {
    setJoinLink(null);
    const url = new URL(location.href);
    url.searchParams.delete('workspace');
    window.history.replaceState(null, '', url);
  };
  const joined = (id: string) => {
    setWorkspaceId(id);
    setTrash(false);
    clearJoin();
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && current) {
        e.preventDefault();
        if (!busyRef.current && !upload && !infoOpen && !rename && !workspaceDialog) save();
      }
      if (e.key === 'Escape' && !busyRef.current) {
        setUpload(false);
        setInfoOpen(false);
        setRename(null);
        setWorkspaceDialog(null);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });
  return (
    <div
      className="app"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        openFiles(e.dataTransfer.files);
      }}
    >
      <header className={`app-header${current ? ' editing' : ''}`}>
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            closeMap();
          }}
        >
          <img src="/icon.svg" alt="" />
          <span>Map Editor</span>
        </a>
        {current && (
          <>
            <span className="header-divider" />
            <IconButton title={t('back')} disabled={busy} onClick={closeMap}>
              <ArrowLeft size={17} />
            </IconButton>
            <input
              className="document-name-input"
              aria-label={t('name')}
              title={t('name')}
              maxLength={120}
              disabled={busy || readOnly}
              size={Math.max(8, Math.min(26, (nameDraft ?? current.name).length + 2))}
              value={nameDraft ?? current.name}
              onChange={(e) => setNameDraft(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => {
                const name = e.currentTarget.value.trim();
                setNameDraft(null);
                if (name && name !== current.name) commit({ ...current, name });
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.value = current.name;
                  setNameDraft(null);
                  e.currentTarget.blur();
                }
              }}
            />
            <span className={`save-state${unsaved ? ' edited' : ''}`}>
              {tutorialIndex !== null
                ? t(unsaved ? 'unsaved' : 'saved')
                : !cloud?.revision
                  ? t('local')
                  : unsaved
                    ? t('unsaved')
                    : t('saved')}
            </span>
          </>
        )}
        <div className="spacer" />
        {current && (
          <>
            {!compact && (
              <>
                <IconButton
                  title={t('upload')}
                  disabled={busy || tutorialIndex !== null}
                  onClick={() => setUpload(true)}
                >
                  <Upload size={18} />
                </IconButton>
                <IconButton
                  data-tour="download"
                  title={`${t('download')} · ZIP`}
                  disabled={busy}
                  onClick={() => download()}
                >
                  <Download size={18} />
                </IconButton>
                <IconButton title={t('mapInfo')} disabled={busy} onClick={() => setInfoOpen(true)}>
                  <Info size={18} />
                </IconButton>
              </>
            )}

            <button
              className="primary save-button"
              aria-label={t('save')}
              title={!user && tutorialIndex === null ? t('loginSave') : t('save')}
              disabled={busy || readOnly || !unsaved}
              onClick={save}
            >
              <Save size={16} />
            </button>
            <span className="header-divider" />
          </>
        )}
        {current && compact && (
          <Popover
            label={t('more')}
            trigger={<MoreHorizontal size={21} />}
            tour="download"
            disabled={busy}
            className="editor-menu"
          >
            <button disabled={tutorialIndex !== null} onClick={() => setUpload(true)}>
              <Upload size={17} />
              {t('upload')}
            </button>
            <button onClick={() => download()}>
              <Download size={17} />
              {t('download')} · ZIP
            </button>
            <button onClick={() => setInfoOpen(true)}>
              <Info size={17} />
              {t('mapInfo')}
            </button>
            <button disabled={tutorialIndex !== null} onClick={startTutorial}>
              <CircleHelp size={17} />
              {tutorialLabels[lang].name}
            </button>
          </Popover>
        )}
        {(!current || !compact) && (
          <IconButton
            title={tutorialLabels[lang].name}
            disabled={busy || tutorialIndex !== null}
            onClick={startTutorial}
          >
            <CircleHelp size={19} />
          </IconButton>
        )}

        <AccountMenu
          user={user}
          serviceAdmin={globalAdmin}
          lang={lang}
          theme={theme}
          t={t}
          busy={busy || !authReady}
          onLang={setLang}
          onTheme={setTheme}
          onLogin={() =>
            void run(async () => {
              await signIn();
            })
          }
          onLogout={signout}
        />
      </header>
      {!online && <div className="offline-banner">{t('offline')}</div>}
      {desktop ? (
        <Downloads lang={lang} onBack={closeDesktop} />
      ) : current ? (
        <>
          {editingWorkspaceId && (
            <div className={`edit-lease-banner${leaseHeld ? ' is-editing' : ''}`}>
              {leaseHeld ? (
                <Pencil size={14} aria-hidden="true" />
              ) : (
                <LockKeyhole size={14} aria-hidden="true" />
              )}
              <span className="lease-state" role="status">
                {t(leaseHeld ? 'editing' : 'viewOnly')}
              </span>
              {!leaseHeld && holder && (
                <span className="lease-holder" title={holder.name}>
                  {holder.name} · {t('editing')}
                </span>
              )}
              {showingCountdown && (
                <span className="lease-countdown" title={t('lockExpires')}>
                  {Math.ceil(remaining / 1000)} s
                </span>
              )}
              <div className="spacer" />
              <button
                className={!leaseHeld && !holder && online ? 'small-button primary' : 'small-button'}
                disabled={busy || !online || (!leaseHeld && !!holder)}
                onClick={leaseHeld ? finishEditing : editAgain}
              >
                {t(leaseHeld ? 'endEditing' : 'beginEditing')}
              </button>
            </div>
          )}
          <Editor
            key={session}
            ref={editor}
            doc={current}
            t={t}
            disabled={busy}
            readOnly={readOnly}
            undoCount={historyRef.current.undoCount}
            redoCount={historyRef.current.redoCount}
            onUndo={() => replay('undo')}
            onRedo={() => replay('redo')}
            onChange={commit}
            onDraft={setDraft}
            onMapInfo={() => setInfoOpen(true)}
            run={run}
          />
        </>
      ) : (
        <Library
          user={user}
          authReady={authReady}
          globalAdmin={globalAdmin}
          workspaceManager={workspaceManager}
          workspaces={workspaces}
          workspaceId={workspaceId}
          records={records}
          leases={leases}
          clock={clock}
          trash={trash}
          loading={!listReady}
          error={listError}
          busy={busy}
          t={t}
          lang={lang}
          onWorkspace={setWorkspaceId}
          onTrash={setTrash}
          onWorkspaceDialog={setWorkspaceDialog}
          onRetry={() => setReload((v) => v + 1)}
          onUpload={() => setUpload(true)}
          onLogin={() =>
            void run(async () => {
              await signIn();
            })
          }
          onDesktop={showDesktop}
          onOpen={openRecord}
          onRename={(record) => setRename({ id: record.id, name: record.name })}
          onDuplicate={duplicate}
          onDownload={(record) => download(record)}
          onRemove={remove}
          onForceUnlock={(record) =>
            void run(async () => {
              if (workspaceId) await forceReleaseLease(workspaceId, record.id);
            })
          }
        />
      )}
      <input
        ref={input}
        className="sr-only"
        type="file"
        multiple
        accept=".pgm,.yaml,.yml,.zip,.json"
        aria-label={t('chooseFiles')}
        onChange={(e) => {
          if (e.target.files) openFiles(e.target.files);
          e.target.value = '';
        }}
      />
      {infoOpen && current && (
        <MapInfoDialog
          name={current.name}
          info={current.info}
          readOnly={readOnly || busy}
          t={t}
          onClose={() => setInfoOpen(false)}
          onApply={(info) => {
            const map = currentRef.current;
            if (!map || readOnly || busyRef.current) return;
            if (JSON.stringify(info) !== JSON.stringify(map.info)) commit({ ...map, info });
            setInfoOpen(false);
          }}
        />
      )}
      {upload && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!busy) setUpload(false);
          }}
        >
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="upload-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-heading">
              <h2 id="upload-title">{t('upload')}</h2>
              <IconButton title={t('close')} disabled={busy} onClick={() => setUpload(false)}>
                <X size={19} />
              </IconButton>
            </div>
            <p>{t('importHint')}</p>
            <button className="drop-area" disabled={busy} onClick={() => input.current?.click()}>
              <Upload size={30} />
              <strong>{t('drop')}</strong>
              <span>PGM + YAML / ZIP</span>
              <span className="small-button">{t('chooseFiles')}</span>
            </button>
            <p className="muted">{t('yamlHint')}</p>
          </section>
        </div>
      )}
      {rename && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!busy) setRename(null);
          }}
        >
          <form
            className="modal compact"
            role="dialog"
            aria-modal="true"
            aria-label={t('rename')}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              const name = rename.name.trim();
              if (!name) return;
              void run(async () => {
                if (workspaceId)
                  await withLease(workspaceId, rename.id, (scope) =>
                    renameMap(rename.id, name, scope),
                  );
                else await renameMap(rename.id, name);
                setRename(null);
              });
            }}
          >
            <div className="modal-heading">
              <h2>{t('rename')}</h2>
              <IconButton title={t('close')} disabled={busy} onClick={() => setRename(null)}>
                <X size={18} />
              </IconButton>
            </div>
            <label className="form-field">
              {t('name')}
              <input
                autoFocus
                required
                disabled={busy}
                maxLength={120}
                value={rename.name}
                onChange={(e) => setRename({ ...rename, name: e.target.value })}
              />
            </label>
            <div className="modal-actions">
              <button type="button" disabled={busy} onClick={() => setRename(null)}>
                {t('cancel')}
              </button>
              <button className="primary" disabled={busy || !rename.name.trim()}>
                {t('apply')}
              </button>
            </div>
          </form>
        </div>
      )}
      {workspaceDialog && (
        <WorkspaceDialog
          mode={workspaceDialog}
          workspace={workspaceDialog === 'manage' ? selectedWorkspace : undefined}
          workspaces={workspaces}
          globalAdmin={globalAdmin}
          t={t}
          busy={busy}
          run={run}
          onClose={() => setWorkspaceDialog(null)}
          onCreated={(id) => {
            setWorkspaceId(id);
            setTrash(false);
            setWorkspaceDialog(null);
          }}
        />
      )}
      {joinLink && (
        <JoinWorkspaceDialog
          linkId={joinLink}
          t={t}
          userReady={authReady && roleReady}
          globalAdmin={globalAdmin}
          busy={busy}
          run={run}
          onLogin={() =>
            void run(async () => {
              await signIn();
            })
          }
          onClose={clearJoin}
          onJoined={joined}
        />
      )}
      {tutorialIndex !== null && current && (
        <Tutorial
          lang={lang}
          index={tutorialIndex}
          busy={busy}
          onStep={setTutorialIndex}
          onClose={closeTutorial}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          <span>{toast}</span>
          <IconButton title={t('close')} onClick={() => setToast('')}>
            <X size={16} />
          </IconButton>
        </div>
      )}
      {busy && (
        <div className="busy-indicator" role="status">
          <LoaderCircle className="spin" size={16} />
          {t('busy')}
        </div>
      )}
    </div>
  );
}
