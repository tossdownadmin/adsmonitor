'use client';
import { usePathname } from 'next/navigation';

const items = [
  { href: '/brief', label: 'Daily brief', icon: 'M4 5h16v14H4zM8 9h8M8 13h5' },
  { href: '/', label: 'Overview', icon: 'M3 13h4v8H3zM10 3h4v18h-4zM17 9h4v12h-4z' },
  { href: '/alerts', label: 'Alerts', icon: 'M12 3a6 6 0 0 0-6 6v4l-2 3h16l-2-3V9a6 6 0 0 0-6-6zM10 19a2 2 0 0 0 4 0' },
  { href: '/tracking', label: 'Tracking', icon: 'M12 3l7 4v5c0 4-3 7.5-7 9-4-1.5-7-5-7-9V7z M9 12l2 2 4-4' },
  { href: '/skills', label: 'Skills', icon: 'M4 5h16M4 12h16M4 19h10' },
  { href: '/runs', label: 'Sync log', icon: 'M4 12a8 8 0 1 0 3-6.2M4 4v4h4M12 8v4l3 2' },
];

export default function Nav({ openCritical }: { openCritical: number }) {
  const path = usePathname();
  return (
    <>
      {items.map((it) => {
        const on = it.href === '/' ? path === '/' || path.startsWith('/accounts') : path.startsWith(it.href);
        return (
          <a key={it.href} href={it.href} className="nav" aria-current={on ? 'page' : undefined}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={it.icon} />
            </svg>
            {it.label}
            {it.href === '/alerts' && openCritical > 0 ? <span className="count" title="Open critical and high alerts">{openCritical}</span> : null}
          </a>
        );
      })}
    </>
  );
}
