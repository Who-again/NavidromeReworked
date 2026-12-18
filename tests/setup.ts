// Node 25+ defines an experimental global `localStorage` getter that returns
// `undefined` (or an incomplete stub) unless `--localstorage-file` is passed,
// breaking Zustand persist middleware and jsdom tests. Provide a spec-compliant
// in-memory Storage shim whenever `globalThis.localStorage.setItem` is missing.
function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(String(key)) ? store.get(String(key))! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(String(key));
    },
    setItem(key: string, value: string) {
      store.set(String(key), String(value));
    },
  };
}

const currentStorage = (() => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
})();

if (!currentStorage || typeof currentStorage.setItem !== 'function') {
  const mem = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: mem,
    configurable: true,
    writable: true,
  });
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'localStorage', {
      value: mem,
      configurable: true,
      writable: true,
    });
  }
}
