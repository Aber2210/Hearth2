// The pairing token and friends in localStorage, tolerating a browser that refuses to keep anything.

export function stored(key: string): string | undefined {
  try {
    return window.localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

export function store(key: string, value: string | undefined): void {
  try {
    if (value === undefined) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Storage the browser refuses to keep: the token is then asked for again next time.
  }
}
