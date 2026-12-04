'use client';
import { usePathname } from 'next/navigation';

type Item = { href: string; label: string; icon: string; admin?: boolean };
// Only the daily screens live in the menu; setup screens are under /settings (link next to Sign out).
const GROUPS: { label: string; items: Item[] }[] = [
  {
    label: 'Monitor',
    items: [
      { href: '/', label: 'Overview', icon: 'M3 13h4v8H3zM10 3h4v18h-4zM17 9h4v12h-4z' },
      { href: '/alerts', label: 'Alerts', icon: 'M12 3a6 6 0 0 0-6 6v4l-2 3h16l-2-3V9a6 6 0 0 0-6-6zM10 19a2 2 0 0 0 4 0' },
      { href: '/tracking', label: 'Tracking', icon: 'M12 3l7 4v5c0 4-3 7.5-7 9-4-1.5-7-5-7-9V7z M9 12l2 2 4-4' },
    ],
  },
];

export default function Nav({ openCritical, isAdmin, authOn }: { openCritical: number; isAdmin: boolean; authOn: boolean }) {
  const path = usePathname();
  const isOn = (href: string) =>
    href === '/' ? path === '/' || path.startsWith('/accounts/') : path.startsWith(href);
  return (
    <>
      {GROUPS.map((g) => {
        const items = g.items.filter((it) => !it.admin || (authOn && isAdmin));
        if (!items.length) return null;
        return (
          <div key={g.label}>
            <div className="group">{g.label}</div>
            {items.map((it) => (
              <a key={it.href} href={it.href} className="nav" aria-current={isOn(it.href) ? 'page' : undefined}>
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={it.icon} />
                </svg>
                {it.label}
                {it.href === '/alerts' && openCritical > 0 ? <span className="count" title="Open critical and high alerts">{openCritical}</span> : null}
              </a>
            ))}
          </div>
        );
      })}
    </>
  );
}
