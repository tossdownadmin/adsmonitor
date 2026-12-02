'use client';
import { usePathname } from 'next/navigation';

type Item = { href: string; label: string; icon: string; admin?: boolean };
const GROUPS: { label: string; items: Item[] }[] = [
  {
    label: 'Monitor',
    items: [
      { href: '/brief', label: 'Daily brief', icon: 'M4 5h16v14H4zM8 9h8M8 13h5' },
      { href: '/', label: 'Overview', icon: 'M3 13h4v8H3zM10 3h4v18h-4zM17 9h4v12h-4z' },
      { href: '/alerts', label: 'Alerts', icon: 'M12 3a6 6 0 0 0-6 6v4l-2 3h16l-2-3V9a6 6 0 0 0-6-6zM10 19a2 2 0 0 0 4 0' },
      { href: '/tracking', label: 'Tracking', icon: 'M12 3l7 4v5c0 4-3 7.5-7 9-4-1.5-7-5-7-9V7z M9 12l2 2 4-4' },
    ],
  },
  {
    label: 'Setup',
    items: [
      { href: '/accounts', label: 'Accounts', icon: 'M4 6h16M4 12h16M4 18h16M8 6v12' },
      { href: '/skills', label: 'Skills', icon: 'M4 5h16M4 12h16M4 19h10' },
      { href: '/runs', label: 'Sync log', icon: 'M4 12a8 8 0 1 0 3-6.2M4 4v4h4M12 8v4l3 2' },
    ],
  },
  {
    label: 'Workspace',
    items: [
      { href: '/access', label: 'Access', icon: 'M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 21c1-4 4.5-6 8-6s7 2 8 6', admin: true },
      { href: '/help', label: 'Help', icon: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5v.5' },
    ],
  },
];

export default function Nav({ openCritical, isAdmin, authOn }: { openCritical: number; isAdmin: boolean; authOn: boolean }) {
  const path = usePathname();
  const isOn = (href: string) =>
    href === '/' ? path === '/' || path.startsWith('/accounts/') : href === '/accounts' ? path === '/accounts' : path.startsWith(href);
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
