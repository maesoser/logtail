import { useState, useCallback } from 'react';

// useState backed by localStorage. Stored values that fail `isValid` fall back to the default.
export function usePersistedState<T extends string>(
  key: string,
  defaultValue: T,
  isValid: (value: string) => value is T,
): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key);
      if (stored !== null && isValid(stored)) return stored;
    } catch {
      // localStorage unavailable (e.g. privacy mode); use the default
    }
    return defaultValue;
  });

  const set = useCallback((next: T) => {
    setValue(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // ignore
    }
  }, [key]);

  return [value, set];
}
