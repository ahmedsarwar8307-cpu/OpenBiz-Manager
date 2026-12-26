const DB_NAME = 'openbiz_demo_db';
const DB_VERSION = 1;
const STORE_STATE = 'state';
const STORE_META = 'meta';
const STATE_KEY = 'current';
const MIGRATION_KEY = 'localstorage_migration_v1';
const STATE_UPDATED_AT_KEY = 'state_updated_at';
export const DEMO_FALLBACK_LOCALSTORAGE_KEY = 'openbiz_demo_fallback_v1';

export interface DemoStorageHealth {
  backend: 'indexeddb' | 'localStorage_fallback' | 'memory';
  status: 'ok' | 'migrated' | 'fallback' | 'corrupted';
  migratedFromLocalStorage: boolean;
  pendingIdbSync: boolean;
  corruptionError: string | null;
  corruptedRawPayload: string | null;
  lastWriteError: string | null;
  idbUpdatedAt: string | null;
  fallbackUpdatedAt: string | null;
}

export interface DemoIdbLoadResult<T> {
  state: T | null;
  health: DemoStorageHealth;
}

interface FallbackEnvelope<T> {
  updatedAt: string;
  state: T;
}

function getIndexedDbFactory(): IDBFactory | null {
  if (typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && globalThis.indexedDB) {
    return globalThis.indexedDB;
  }
  return null;
}

function hasWindowLocalStorage(): boolean {
  return typeof window !== 'undefined' && Boolean(window.localStorage);
}

function openDemoDatabase(): Promise<IDBDatabase> {
  const idb = getIndexedDbFactory();
  if (!idb) {
    return Promise.reject(new Error('IndexedDB is unavailable in this environment.'));
  }
  return new Promise((resolve, reject) => {
    const req = idb.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_STATE)) {
        db.createObjectStore(STORE_STATE);
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open Demo IndexedDB database.'));
  });
}

function idbGet<T>(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error ?? new Error(`Failed reading ${storeName}/${String(key)}`));
  });
}

function idbDelete(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error(`Failed deleting ${storeName}/${String(key)}`));
  });
}

function looksLikeValidStateShape(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return (
    Array.isArray(obj.businesses) &&
    Array.isArray(obj.settings) &&
    Array.isArray(obj.modules) &&
    Array.isArray(obj.taxRates) &&
    Array.isArray(obj.sequences)
  );
}

export function writeDemoFallbackLocalStorage<T>(state: T, updatedAt: string): boolean {
  if (!hasWindowLocalStorage()) return false;
  try {
    const envelope: FallbackEnvelope<T> = { updatedAt, state };
    window.localStorage.setItem(DEMO_FALLBACK_LOCALSTORAGE_KEY, JSON.stringify(envelope));
    return true;
  } catch {
    return false;
  }
}

export function clearDemoFallbackLocalStorage(): void {
  if (!hasWindowLocalStorage()) return;
  try {
    window.localStorage.removeItem(DEMO_FALLBACK_LOCALSTORAGE_KEY);
  } catch {
    // ignore storage removal failure
  }
}

function readDemoFallbackEnvelope<T>():
  | { kind: 'none' }
  | { kind: 'valid'; updatedAt: string; state: T }
  | { kind: 'corrupted'; raw: string; error: string } {
  if (!hasWindowLocalStorage()) return { kind: 'none' };
  const raw = window.localStorage.getItem(DEMO_FALLBACK_LOCALSTORAGE_KEY);
  if (!raw) return { kind: 'none' };
  try {
    const parsed = JSON.parse(raw) as Partial<FallbackEnvelope<T>> & Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && 'state' in parsed && typeof parsed.updatedAt === 'string') {
      if (!looksLikeValidStateShape(parsed.state)) {
        return { kind: 'corrupted', raw, error: 'Fallback Demo Workspace payload is missing required business tables.' };
      }
      return { kind: 'valid', updatedAt: parsed.updatedAt, state: parsed.state as T };
    }
    if (!looksLikeValidStateShape(parsed)) {
      return { kind: 'corrupted', raw, error: 'Fallback Demo Workspace payload failed structural validation.' };
    }
    return { kind: 'valid', updatedAt: new Date(0).toISOString(), state: parsed as T };
  } catch (err) {
    return {
      kind: 'corrupted',
      raw,
      error: err instanceof Error ? err.message : 'Corrupted JSON in Demo localStorage fallback.',
    };
  }
}

export async function saveDemoStateToIdb<T>(state: T, updatedAt = new Date().toISOString()): Promise<string> {
  const idb = getIndexedDbFactory();
  if (!idb) return updatedAt;
  const db = await openDemoDatabase();
  try {
    const cloned = JSON.parse(JSON.stringify(state));
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_STATE, STORE_META], 'readwrite');
      tx.objectStore(STORE_STATE).put(cloned, STATE_KEY);
      tx.objectStore(STORE_META).put({ updatedAt }, STATE_UPDATED_AT_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed writing Demo IndexedDB state.'));
      tx.onabort = () => reject(tx.error ?? new Error('Aborted writing Demo IndexedDB state.'));
    });
    return updatedAt;
  } finally {
    db.close();
  }
}

export async function loadOrMigrateDemoState<T>(
  legacyLocalStorageKey: string,
  createSeed: () => T,
  hydrate: (raw: T) => T,
): Promise<DemoIdbLoadResult<T>> {
  const idb = getIndexedDbFactory();
  const hasLocalStorage = hasWindowLocalStorage();
  const fallbackInfo = readDemoFallbackEnvelope<T>();

  if (fallbackInfo.kind === 'corrupted') {
    return {
      state: null,
      health: {
        backend: idb ? 'indexeddb' : 'localStorage_fallback',
        status: 'corrupted',
        migratedFromLocalStorage: false,
        pendingIdbSync: true,
        corruptionError: fallbackInfo.error,
        corruptedRawPayload: fallbackInfo.raw,
        lastWriteError: null,
        idbUpdatedAt: null,
        fallbackUpdatedAt: null,
      },
    };
  }

  if (!idb) {
    if (fallbackInfo.kind === 'valid') {
      return {
        state: hydrate(fallbackInfo.state),
        health: {
          backend: 'localStorage_fallback',
          status: 'ok',
          migratedFromLocalStorage: false,
          pendingIdbSync: false,
          corruptionError: null,
          corruptedRawPayload: null,
          lastWriteError: null,
          idbUpdatedAt: null,
          fallbackUpdatedAt: fallbackInfo.updatedAt,
        },
      };
    }
    if (hasLocalStorage) {
      const legacyRaw = window.localStorage.getItem(legacyLocalStorageKey);
      if (legacyRaw) {
        try {
          const parsed = JSON.parse(legacyRaw) as unknown;
          if (!looksLikeValidStateShape(parsed)) {
            return {
              state: null,
              health: {
                backend: 'memory',
                status: 'corrupted',
                migratedFromLocalStorage: false,
                pendingIdbSync: false,
                corruptionError: 'Stored Demo Workspace data is missing required business tables.',
                corruptedRawPayload: legacyRaw,
                lastWriteError: null,
                idbUpdatedAt: null,
                fallbackUpdatedAt: null,
              },
            };
          }
          return {
            state: hydrate(parsed as T),
            health: {
              backend: 'memory',
              status: 'ok',
              migratedFromLocalStorage: false,
              pendingIdbSync: false,
              corruptionError: null,
              corruptedRawPayload: null,
              lastWriteError: null,
              idbUpdatedAt: null,
              fallbackUpdatedAt: null,
            },
          };
        } catch (err) {
          return {
            state: null,
            health: {
              backend: 'memory',
              status: 'corrupted',
              migratedFromLocalStorage: false,
              pendingIdbSync: false,
              corruptionError: err instanceof Error ? err.message : 'Corrupted JSON in Demo localStorage.',
              corruptedRawPayload: legacyRaw,
              lastWriteError: null,
              idbUpdatedAt: null,
              fallbackUpdatedAt: null,
            },
          };
        }
      }
    }
    return {
      state: hydrate(createSeed()),
      health: {
        backend: 'memory',
        status: 'ok',
        migratedFromLocalStorage: false,
        pendingIdbSync: false,
        corruptionError: null,
        corruptedRawPayload: null,
        lastWriteError: null,
        idbUpdatedAt: null,
        fallbackUpdatedAt: null,
      },
    };
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openDemoDatabase();
    const [existingRaw, migrationMeta, updatedMeta] = await Promise.all([
      idbGet<unknown>(db, STORE_STATE, STATE_KEY),
      idbGet<{ migratedAt: string }>(db, STORE_META, MIGRATION_KEY),
      idbGet<{ updatedAt: string }>(db, STORE_META, STATE_UPDATED_AT_KEY),
    ]);
    const idbUpdatedAt = updatedMeta?.updatedAt ?? null;

    if (existingRaw !== undefined) {
      let decoded: unknown = existingRaw;
      if (typeof existingRaw === 'string') {
        try {
          decoded = JSON.parse(existingRaw);
        } catch (err) {
          return {
            state: null,
            health: {
              backend: 'indexeddb',
              status: 'corrupted',
              migratedFromLocalStorage: Boolean(migrationMeta),
              pendingIdbSync: false,
              corruptionError: err instanceof Error ? err.message : 'Corrupted JSON record in Demo IndexedDB.',
              corruptedRawPayload: existingRaw,
              lastWriteError: null,
              idbUpdatedAt,
              fallbackUpdatedAt: fallbackInfo.kind === 'valid' ? fallbackInfo.updatedAt : null,
            },
          };
        }
      }
      if (!looksLikeValidStateShape(decoded)) {
        return {
          state: null,
          health: {
            backend: 'indexeddb',
            status: 'corrupted',
            migratedFromLocalStorage: Boolean(migrationMeta),
            pendingIdbSync: false,
            corruptionError: 'IndexedDB Demo Workspace record failed structural integrity checks.',
            corruptedRawPayload: typeof existingRaw === 'string' ? existingRaw : JSON.stringify(existingRaw, null, 2),
            lastWriteError: null,
            idbUpdatedAt,
            fallbackUpdatedAt: fallbackInfo.kind === 'valid' ? fallbackInfo.updatedAt : null,
          },
        };
      }

      // Never discard a newer fallback localStorage snapshot in favor of a stale IndexedDB copy
      if (fallbackInfo.kind === 'valid' && (!idbUpdatedAt || fallbackInfo.updatedAt > idbUpdatedAt)) {
        const newerHydrated = hydrate(fallbackInfo.state);
        try {
          const syncedAt = fallbackInfo.updatedAt;
          await new Promise<void>((resolve, reject) => {
            const tx = db!.transaction([STORE_STATE, STORE_META], 'readwrite');
            tx.objectStore(STORE_STATE).put(JSON.parse(JSON.stringify(newerHydrated)), STATE_KEY);
            tx.objectStore(STORE_META).put({ updatedAt: syncedAt }, STATE_UPDATED_AT_KEY);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error ?? new Error('Failed syncing newer fallback state to IndexedDB.'));
            tx.onabort = () => reject(tx.error ?? new Error('Aborted syncing newer fallback state to IndexedDB.'));
          });
          clearDemoFallbackLocalStorage();
          return {
            state: newerHydrated,
            health: {
              backend: 'indexeddb',
              status: 'ok',
              migratedFromLocalStorage: Boolean(migrationMeta),
              pendingIdbSync: false,
              corruptionError: null,
              corruptedRawPayload: null,
              lastWriteError: null,
              idbUpdatedAt: syncedAt,
              fallbackUpdatedAt: null,
            },
          };
        } catch (syncErr) {
          return {
            state: newerHydrated,
            health: {
              backend: 'localStorage_fallback',
              status: 'fallback',
              migratedFromLocalStorage: Boolean(migrationMeta),
              pendingIdbSync: true,
              corruptionError: null,
              corruptedRawPayload: null,
              lastWriteError: syncErr instanceof Error ? syncErr.message : 'Failed syncing fallback backup to IndexedDB.',
              idbUpdatedAt,
              fallbackUpdatedAt: fallbackInfo.updatedAt,
            },
          };
        }
      }

      // IDB is up-to-date or newer: clear any stale fallback artifact cleanly
      if (fallbackInfo.kind === 'valid') {
        clearDemoFallbackLocalStorage();
      }
      const beforeHydrateJson = JSON.stringify(decoded);
      const hydrated = hydrate(decoded as T);
      const afterHydrateJson = JSON.stringify(hydrated);
      let persistedUpdatedAt = idbUpdatedAt;
      if (afterHydrateJson !== beforeHydrateJson) {
        const syncedAt = new Date().toISOString();
        try {
          await new Promise<void>((resolve, reject) => {
            const tx = db!.transaction([STORE_STATE, STORE_META], 'readwrite');
            tx.objectStore(STORE_STATE).put(JSON.parse(afterHydrateJson), STATE_KEY);
            tx.objectStore(STORE_META).put({ updatedAt: syncedAt }, STATE_UPDATED_AT_KEY);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error ?? new Error('Failed persisting hydrated Demo state to IndexedDB.'));
            tx.onabort = () => reject(tx.error ?? new Error('Aborted persisting hydrated Demo state to IndexedDB.'));
          });
          persistedUpdatedAt = syncedAt;
        } catch {
          // Keep hydrated in-memory state usable even if IDB writeback is blocked; next write will persist.
        }
      }
      return {
        state: hydrated,
        health: {
          backend: 'indexeddb',
          status: 'ok',
          migratedFromLocalStorage: Boolean(migrationMeta),
          pendingIdbSync: false,
          corruptionError: null,
          corruptedRawPayload: null,
          lastWriteError: null,
          idbUpdatedAt: persistedUpdatedAt,
          fallbackUpdatedAt: null,
        },
      };
    }

    // IDB is empty — check fallback localStorage first if present
    if (fallbackInfo.kind === 'valid') {
      const hydratedFallback = hydrate(fallbackInfo.state);
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db!.transaction([STORE_STATE, STORE_META], 'readwrite');
          tx.objectStore(STORE_STATE).put(JSON.parse(JSON.stringify(hydratedFallback)), STATE_KEY);
          tx.objectStore(STORE_META).put({ updatedAt: fallbackInfo.updatedAt }, STATE_UPDATED_AT_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error('Failed restoring fallback Demo state to IndexedDB.'));
          tx.onabort = () => reject(tx.error ?? new Error('Aborted restoring fallback Demo state to IndexedDB.'));
        });
        clearDemoFallbackLocalStorage();
        return {
          state: hydratedFallback,
          health: {
            backend: 'indexeddb',
            status: 'ok',
            migratedFromLocalStorage: Boolean(migrationMeta),
            pendingIdbSync: false,
            corruptionError: null,
            corruptedRawPayload: null,
            lastWriteError: null,
            idbUpdatedAt: fallbackInfo.updatedAt,
            fallbackUpdatedAt: null,
          },
        };
      } catch (syncErr) {
        return {
          state: hydratedFallback,
          health: {
            backend: 'localStorage_fallback',
            status: 'fallback',
            migratedFromLocalStorage: Boolean(migrationMeta),
            pendingIdbSync: true,
            corruptionError: null,
            corruptedRawPayload: null,
            lastWriteError: syncErr instanceof Error ? syncErr.message : 'IndexedDB sync unavailable.',
            idbUpdatedAt: null,
            fallbackUpdatedAt: fallbackInfo.updatedAt,
          },
        };
      }
    }

    // Attempt atomic one-time migration from legacy localStorage if IndexedDB is empty
    if (hasLocalStorage) {
      const legacyRaw = window.localStorage.getItem(legacyLocalStorageKey);
      if (legacyRaw) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(legacyRaw);
        } catch (err) {
          return {
            state: null,
            health: {
              backend: 'indexeddb',
              status: 'corrupted',
              migratedFromLocalStorage: false,
              pendingIdbSync: false,
              corruptionError: err instanceof Error ? err.message : 'Legacy localStorage Demo data contains invalid JSON.',
              corruptedRawPayload: legacyRaw,
              lastWriteError: null,
              idbUpdatedAt: null,
              fallbackUpdatedAt: null,
            },
          };
        }
        if (!looksLikeValidStateShape(parsed)) {
          return {
            state: null,
            health: {
              backend: 'indexeddb',
              status: 'corrupted',
              migratedFromLocalStorage: false,
              pendingIdbSync: false,
              corruptionError: 'Legacy localStorage Demo data is missing required business structure.',
              corruptedRawPayload: legacyRaw,
              lastWriteError: null,
              idbUpdatedAt: null,
              fallbackUpdatedAt: null,
            },
          };
        }

        const hydrated = hydrate(parsed as T);
        const migratedAt = new Date().toISOString();
        await new Promise<void>((resolve, reject) => {
          const tx = db!.transaction([STORE_STATE, STORE_META], 'readwrite');
          tx.objectStore(STORE_STATE).put(JSON.parse(JSON.stringify(hydrated)), STATE_KEY);
          tx.objectStore(STORE_META).put({ migratedAt, sourceKey: legacyLocalStorageKey }, MIGRATION_KEY);
          tx.objectStore(STORE_META).put({ updatedAt: migratedAt }, STATE_UPDATED_AT_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error('Atomic migration transaction failed.'));
          tx.onabort = () => reject(tx.error ?? new Error('Atomic migration transaction aborted.'));
        });
        window.localStorage.removeItem(legacyLocalStorageKey);
        return {
          state: hydrated,
          health: {
            backend: 'indexeddb',
            status: 'migrated',
            migratedFromLocalStorage: true,
            pendingIdbSync: false,
            corruptionError: null,
            corruptedRawPayload: null,
            lastWriteError: null,
            idbUpdatedAt: migratedAt,
            fallbackUpdatedAt: null,
          },
        };
      }
    }

    const seeded = hydrate(createSeed());
    const seededAt = new Date().toISOString();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction([STORE_STATE, STORE_META], 'readwrite');
      tx.objectStore(STORE_STATE).put(JSON.parse(JSON.stringify(seeded)), STATE_KEY);
      tx.objectStore(STORE_META).put({ updatedAt: seededAt }, STATE_UPDATED_AT_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed seeding Demo IndexedDB state.'));
      tx.onabort = () => reject(tx.error ?? new Error('Aborted seeding Demo IndexedDB state.'));
    });
    return {
      state: seeded,
      health: {
        backend: 'indexeddb',
        status: 'ok',
        migratedFromLocalStorage: false,
        pendingIdbSync: false,
        corruptionError: null,
        corruptedRawPayload: null,
        lastWriteError: null,
        idbUpdatedAt: seededAt,
        fallbackUpdatedAt: null,
      },
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'IndexedDB failed to open or read.';
    if (fallbackInfo.kind === 'valid') {
      return {
        state: hydrate(fallbackInfo.state),
        health: {
          backend: 'localStorage_fallback',
          status: 'fallback',
          migratedFromLocalStorage: false,
          pendingIdbSync: true,
          corruptionError: null,
          corruptedRawPayload: null,
          lastWriteError: errMsg,
          idbUpdatedAt: null,
          fallbackUpdatedAt: fallbackInfo.updatedAt,
        },
      };
    }
    const seeded = hydrate(createSeed());
    return {
      state: seeded,
      health: {
        backend: hasLocalStorage ? 'localStorage_fallback' : 'memory',
        status: 'fallback',
        migratedFromLocalStorage: false,
        pendingIdbSync: true,
        corruptionError: null,
        corruptedRawPayload: null,
        lastWriteError: errMsg,
        idbUpdatedAt: null,
        fallbackUpdatedAt: null,
      },
    };
  } finally {
    db?.close();
  }
}

export async function clearDemoIdbStorage(legacyLocalStorageKey: string): Promise<void> {
  if (hasWindowLocalStorage()) {
    window.localStorage.removeItem(legacyLocalStorageKey);
    window.localStorage.removeItem(DEMO_FALLBACK_LOCALSTORAGE_KEY);
  }
  const idb = getIndexedDbFactory();
  if (!idb) return;
  const db = await openDemoDatabase();
  try {
    await idbDelete(db, STORE_STATE, STATE_KEY);
    await idbDelete(db, STORE_META, MIGRATION_KEY);
    await idbDelete(db, STORE_META, STATE_UPDATED_AT_KEY);
  } finally {
    db.close();
  }
}
