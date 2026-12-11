'use client';
import { useState } from 'react';

/** Opens/closes the ad set and ad rows that sit in the same <tbody> as the button. */
export default function RowToggle({ adsets, ads }: { adsets: number; ads: number }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      className="rowtoggle"
      aria-expanded={open}
      onClick={(e) => {
        const tb = (e.currentTarget as HTMLElement).closest('tbody');
        tb?.toggleAttribute('data-open', !open);
        setOpen(!open);
      }}
    >
      <span aria-hidden="true">{open ? '▾' : '▸'}</span> {adsets} ad set{adsets === 1 ? '' : 's'}, {ads} ad{ads === 1 ? '' : 's'}
    </button>
  );
}
