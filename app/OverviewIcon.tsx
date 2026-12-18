const icons = {
  card: 'M5 4h14a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM2 9h20M6 15h4',
  warning: 'M10.3 4.5a2 2 0 0 1 3.4 0L22 18.3a1.7 1.7 0 0 1-1.5 2.5h-17a1.7 1.7 0 0 1-1.5-2.5ZM12 9v4m0 3.5v.25',
  eye: 'M1.8 12S5.3 5 12 5s10.2 7 10.2 7S18.7 19 12 19 1.8 12 1.8 12ZM15.2 12a3.2 3.2 0 1 1-6.4 0 3.2 3.2 0 1 1 6.4 0',
  fall: 'm3 6 6 6 4-4 8 8m-6 0h6v-6',
  check: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 12l2.6 2.6L16.5 9',
  sync: 'M3 12a9 9 0 0 1 15-6l3 3m0-6v6h-6M21 12a9 9 0 0 1-15 6l-3-3m0 6v-6h6',
  table: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 9.5h18M3 15h18M10 4v16',
  trend: 'M3 18 10 11l4 4 7-9m-6 0h6v6',
  calendar: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM3 10h18M8 3v4m8-4v4',
  chevron: 'm9 6 6 6-6 6',
  down: 'm6.5 9.5 5.5 5.5 5.5-5.5',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  higher: 'M5 18 18.5 4.5M6.7 4.5h11.8v11.8',
  lower: 'M19 6 5.5 19.5M17.3 19.5H5.5V7.7',
};

export default function OverviewIcon({ name, size = 16 }: { name: keyof typeof icons; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={size < 15 ? 2.1 : 1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={icons[name]} />
    </svg>
  );
}
