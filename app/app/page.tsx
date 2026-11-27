import { cookies, headers } from 'next/headers';
import { SignupButton } from '@/components/SignupButton';
import { controlAssignment, getCtaAssignment } from '@/lib/flagsmith';
import { PROBE_HEADER, UID_COOKIE } from '@/lib/identity';
import { experiment } from '../../experiment.config';

const tiers = [
  { name: 'Hobby', price: '$0', blurb: 'For side projects', features: ['3 projects', 'Preview deploys', 'Community support'] },
  { name: 'Pro', price: '$19', blurb: 'For working developers', features: ['Unlimited projects', 'Custom domains', 'Instant rollbacks', 'Email support'], featured: true },
  { name: 'Team', price: '$49', blurb: 'For small teams', features: ['Everything in Pro', '5 seats included', 'Audit log', 'SSO'] },
];

export default async function Pricing() {
  const uid = (await cookies()).get(UID_COOKIE)?.value;
  // `npm run doctor` probes the page; those visits must not count as exposures.
  const isProbe = (await headers()).get(PROBE_HEADER) === '1';
  // No id (e.g. cookies blocked): render control without recording an exposure.
  const cta = uid ? await getCtaAssignment(uid, { recordExposure: !isProbe }) : controlAssignment('no visitor id');
  // Debug overlay: on in dev, opt-in elsewhere (SHOW_EXPERIMENT_BADGE=true).
  const showBadge = process.env.SHOW_EXPERIMENT_BADGE === 'true'
    || (process.env.NODE_ENV !== 'production' && process.env.SHOW_EXPERIMENT_BADGE !== 'false');

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100">
      <nav className="mx-auto flex max-w-5xl items-center justify-between px-6 py-6">
        <span className="text-lg font-bold tracking-tight">◐ Orbit</span>
        <span className="text-sm text-zinc-400">Docs · Changelog · Sign in</span>
      </nav>

      <section className="mx-auto max-w-3xl px-6 pb-16 pt-14 text-center">
        <p className="mb-4 text-sm font-medium uppercase tracking-widest text-violet-400">Pricing</p>
        <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">Preview every pull request. Ship with confidence.</h1>
        <p className="mx-auto mt-5 max-w-xl text-lg text-zinc-400">
          Orbit spins up a live preview for each PR so reviewers click, not imagine. Free for side projects.
        </p>
        <div className="mt-9 flex flex-col items-center gap-3">
          <SignupButton label={cta.value} variant={cta.variant} />
          <span className="text-xs text-zinc-500">No credit card required</span>
        </div>
      </section>

      <section className="mx-auto grid max-w-5xl gap-5 px-6 pb-24 sm:grid-cols-3">
        {tiers.map((t) => (
          <div key={t.name} className={`rounded-2xl border p-6 ${t.featured ? 'border-violet-500/60 bg-violet-500/5' : 'border-zinc-800 bg-zinc-900/40'}`}>
            <h2 className="font-semibold">{t.name}</h2>
            <p className="mt-1 text-sm text-zinc-400">{t.blurb}</p>
            <p className="mt-5 text-3xl font-bold">{t.price}<span className="text-sm font-normal text-zinc-500">/mo</span></p>
            <ul className="mt-5 space-y-2 text-sm text-zinc-300">
              {t.features.map((f) => <li key={f}>✓ {f}</li>)}
            </ul>
          </div>
        ))}
      </section>

      {showBadge && (
        <aside className="fixed bottom-4 right-4 rounded-lg border border-zinc-700 bg-zinc-900/95 px-3 py-2 font-mono text-[11px] leading-5 text-zinc-400 shadow-xl">
          <div>🧪 <b className="text-zinc-200">{experiment.flag}</b> → <b className="text-violet-300">{cta.variant}</b>{cta.enrolled ? '' : ' (not enrolled)'}</div>
          <div>user {uid ? `${uid.slice(0, 8)}…` : 'none'}{cta.fallback ? <span className="text-amber-400"> · fallback: {cta.fallback}</span> : null}</div>
        </aside>
      )}
    </main>
  );
}
