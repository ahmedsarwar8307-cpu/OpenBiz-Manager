const DB_NAME = 'openbiz_demo_db';
const DB_VERSION = 1;
const STORE_STATE = 'state';
const STORE_META = 'meta';
const STATE_KEY = 'current';
const MIGRATION_KEY = 'localstorage_migration_v1';

export interface DemoStorageHealth {
  backend: 'indexeddb' | 'memory';
  status: 'ok' | 'migrated' | 'corrupted';
  migratedFromLocalStorage: boolean;
  corruptionError: string | null;
  corruptedRawPayload: string | null;
}

export interface DemoIdbLoadResult<T> {
  state: T | null;
  health: DemoStorageHealth;
}

function getIndexedDbFactory(): IDBFactory | null {
  if (typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && globalThis.indexedDB) {
    return globalThis.indexedDB;
  }
  return null;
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

function idbPut(db: IDBDatabase, storeName: string, key: IDBValidKey, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error(`Failed writing ${storeName}/${String(key)}`));
    tx.onabort = () => reject(tx.error ?? new Error(`Aborted writing ${storeName}/${String(key)}`));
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

export async function loadOrMigrateDemoState<T>(
  legacyLocalStorageKey: string,
  createSeed: () => T,
  hydrate: (raw: T) => T,
): Promise<DemoIdbLoadResult<T>> {
  const idb = getIndexedDbFactory();
  const hasLocalStorage = typeof window !== 'undefined' && Boolean(window.localStorage);

  if (!idb) {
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
                corruptionError: 'Stored Demo Workspace data is missing required business tables.',
                corruptedRawPayload: legacyRaw,
              },
            };
          }
          return {
            state: hydrate(parsed as T),
            health: {
              backend: 'memory',
              status: 'ok',
              migratedFromLocalStorage: false,
              corruptionError: null,
              corruptedRawPayload: null,
            },
          };
        } catch (err) {
          return {
            state: null,
            health: {
              backend: 'memory',
              status: 'corrupted',
              migratedFromLocalStorage: false,
              corruptionError: err instanceof Error ? err.message : 'Corrupted JSON in Demo localStorage.',
              corruptedRawPayload: legacyRaw,
            },
          };
        }
      }
    }
    return {
      state: createSeed(),
      health: {
        backend: 'memory',
        status: 'ok',
        migratedFromLocalStorage: false,
        corruptionError: null,
        corruptedRawPayload: null,
      },
    };
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openDemoDatabase();
    const existingRaw = await idbGet<unknown>(db, STORE_STATE, STATE_KEY);
    const migrationMeta = await idbGet<{ migratedAt: string }>(db, STORE_META, MIGRATION_KEY);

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
              corruptionError: err instanceof Error ? err.message : 'Corrupted JSON record in Demo IndexedDB.',
              corruptedRawPayload: existingRaw,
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
            corruptionError: 'IndexedDB Demo Workspace record failed structural integrity checks.',
            corruptedRawPayload: typeof existingRaw === 'string' ? existingRaw : JSON.stringify(existingRaw, null, 2),
          },
        };
      }
      const hydrated = hydrate(decoded as T);
      return {
        state: hydrated,
        health: {
          backend: 'indexeddb',
          status: 'ok',
          migratedFromLocalStorage: Boolean(migrationMeta),
          corruptionError: null,
          corruptedRawPayload: null,
        },
      };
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
              corruptionError: err instanceof Error ? err.message : 'Legacy localStorage Demo data contains invalid JSON.',
              corruptedRawPayload: legacyRaw,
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
              corruptionError: 'Legacy localStorage Demo data is missing required business structure.',
              corruptedRawPayload: legacyRaw,
            },
          };
        }

        const hydrated = hydrate(parsed as T);
        // Write state and migration marker in a single atomic transaction
        await new Promise<void>((resolve, reject) => {
          const tx = db!.transaction([STORE_STATE, STORE_META], 'readwrite');
          tx.objectStore(STORE_STATE).put(hydrated, STATE_KEY);
          tx.objectStore(STORE_META).put({ migratedAt: new Date().toISOString(), sourceKey: legacyLocalStorageKey }, MIGRATION_KEY);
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
            corruptionError: null,
            corruptedRawPayload: null,
          },
        };
      }
    }

    const seeded = createSeed();
    await idbPut(db, STORE_STATE, STATE_KEY, seeded);
    return {
      state: seeded,
      health: {
        backend: 'indexeddb',
        status: 'ok',
        migratedFromLocalStorage: false,
        corruptionError: null,
        corruptedRawPayload: null,
      },
    };
  } finally {
    db?.close();
  }
}

export async function saveDemoStateToIdb<T>(state: T): Promise<void> {
  const idb = getIndexedDbFactory();
  if (!idb) return;
  const db = await openDemoDatabase();
  try {
    await idbPut(db, STORE_STATE, STATE_KEY, JSON.parse(JSON.stringify(state)));
  } finally {
    db.close();
  }
}

export async function clearDemoIdbStorage(legacyLocalStorageKey: string): Promise<void> {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(legacyLocalStorageKey);
  }
  const idb = getIndexedDbFactory();
  if (!idb) return;
  const db = await openDemoDatabase();
  try {
    await idbDelete(db, STORE_STATE, STATE_KEY);
    await idbDelete(db, STORE_META, MIGRATION_KEY);
  } finally {
    db.close();
  }
}
