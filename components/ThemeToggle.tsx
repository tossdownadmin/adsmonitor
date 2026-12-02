'use client';
import { useEffect, useState } from 'react';

type Mode = 'light' | 'dark' | 'system';

const ICONS: Record<Mode, string> = {
  light: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M5.6 5.6 4.2 4.2M19.8 19.8l-1.4-1.4M5.6 18.4l-1.4 1.4M19.8 4.2l-1.4 1.4M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  dark: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  system: 'M3 5h18v11H3zM8 20h8M12 16v4',
};

function apply(mode: Mode) {
  const dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export default function ThemeToggle() {
  const [mode, setMode] = useState<Mode>('system');

  useEffect(() => {
    let saved: Mode = 'system';
    try { saved = (localStorage.getItem('theme') as Mode) || 'system'; } catch {}
    setMode(saved);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => { if ((localStorage.getItem('theme') || 'system') === 'system') apply('system'); };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const choose = (m: Mode) => {
    setMode(m);
    try { localStorage.setItem('theme', m); } catch {}
    apply(m);
  };

  return (
    <div className="theme-toggle" role="group" aria-label="Theme">
      {(['light', 'dark', 'system'] as Mode[]).map((m) => (
        <button key={m} type="button" aria-pressed={mode === m} onClick={() => choose(m)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={ICONS[m]} />
          </svg>
          {m === 'light' ? 'Light' : m === 'dark' ? 'Dark' : 'System'}
        </button>
      ))}
    </div>
  );
}
