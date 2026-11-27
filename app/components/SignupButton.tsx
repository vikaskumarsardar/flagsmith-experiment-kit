'use client';
import { useState } from 'react';

/** The experiment's CTA. The label comes from Flagsmith; the click is the conversion. */
export function SignupButton({ label, variant }: { label: string; variant: string }) {
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');

  async function onClick() {
    if (state === 'sending' || state === 'done') return;
    setState('sending');
    const ok = await fetch('/api/convert', { method: 'POST' }).then((r) => r.ok, () => false);
    setState(ok ? 'done' : 'error');
  }

  return (
    <button
      onClick={onClick}
      data-testid="signup-cta"
      data-variant={variant}
      className="rounded-xl bg-violet-500 px-7 py-3.5 text-base font-semibold text-white shadow-lg shadow-violet-500/30 transition hover:bg-violet-400 disabled:opacity-80"
      disabled={state === 'sending' || state === 'done'}
    >
      {state === 'done' ? "You're in. Check your inbox ✉️" : state === 'error' ? 'Something went wrong. Try again' : label}
    </button>
  );
}
