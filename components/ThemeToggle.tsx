'use client';
import { useEffect, useState } from 'react';

type Mode = 'light' | 'dark' | 'system';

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
          {m === 'light' ? 'Light' : m === 'dark' ? 'Dark' : 'Auto'}
        </button>
      ))}
    </div>
  );
}
