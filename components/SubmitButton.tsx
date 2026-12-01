'use client';
import { useFormStatus } from 'react-dom';
import type { ReactNode } from 'react';

export default function SubmitButton({ children, pending, className }: { children: ReactNode; pending?: string; className?: string }) {
  const { pending: busy } = useFormStatus();
  return (
    <button type="submit" disabled={busy} className={className} aria-busy={busy}>
      {busy ? (
        <>
          <span className="spin" aria-hidden="true" />
          {pending || 'Working'}
        </>
      ) : (
        children
      )}
    </button>
  );
}
