import { useState } from 'react';

/** List or cards, remembered on this device. List unless cards were chosen. */
export function useSavedLayout(key: string) {
  const [layout, setLayout] = useState<'list' | 'cards'>(() => (localStorage.getItem(key) === 'cards' ? 'cards' : 'list'));
  const toggle = () => {
    const next = layout === 'list' ? 'cards' : 'list';
    localStorage.setItem(key, next);
    setLayout(next);
  };
  return [layout, toggle] as const;
}
