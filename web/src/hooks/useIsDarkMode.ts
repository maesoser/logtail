import { useState, useEffect } from 'react';

function checkDark(): boolean {
  return document.documentElement.getAttribute('data-mode') === 'dark';
}

// Observes the data-mode attribute set by useDarkMode so any component
// (e.g. canvas charts that cannot use CSS variables) can react to theme changes.
export function useIsDarkMode(): boolean {
  const [isDark, setIsDark] = useState(checkDark);

  useEffect(() => {
    const observer = new MutationObserver(() => setIsDark(checkDark()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-mode'],
    });
    return () => observer.disconnect();
  }, []);

  return isDark;
}
