import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { UID_COOKIE, UID_MAX_AGE } from './lib/identity';

/**
 * Give every visitor a stable anonymous id before the page renders.
 * A new random id per request would reassign people to variants all the time and ruin the test.
 */
export function proxy(request: NextRequest) {
  // DEMO ONLY: DEMO_BUG_UNSTABLE_ID=true re-creates the classic mistake (a new id on every
  // request) so `npm run doctor` can be shown catching it. Never set this for real.
  const demoBug = process.env.DEMO_BUG_UNSTABLE_ID === 'true';
  if (!demoBug && request.cookies.get(UID_COOKIE)?.value) return NextResponse.next();
  // Don't mint ids for prefetches or HEAD checks: those aren't visits.
  // (Next's own router prefetch, the legacy Purpose header, and Chrome's Sec-Purpose: prefetch / prefetch;prerender.)
  const isPrefetch = request.headers.get('next-router-prefetch') || request.headers.get('purpose') === 'prefetch'
    || request.headers.get('sec-purpose')?.includes('prefetch');
  if (request.method === 'HEAD' || isPrefetch) return NextResponse.next();

  const uid = crypto.randomUUID();
  // Make it visible to this same request's render (first visit)…
  request.cookies.set(UID_COOKIE, uid);
  const response = NextResponse.next({ request: { headers: request.headers } });
  // …and persist it in the browser.
  response.cookies.set({ name: UID_COOKIE, value: uid, path: '/', maxAge: UID_MAX_AGE, sameSite: 'lax', httpOnly: true });
  return response;
}

export const config = {
  // Pages only. API routes must NOT mint ids: a conversion without an existing id
  // would belong to someone who never saw a variant.
  matcher: ['/((?!api/|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|ico)$).*)'],
};
