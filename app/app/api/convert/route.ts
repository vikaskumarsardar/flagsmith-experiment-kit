import { cookies } from 'next/headers';
import { trackConversion } from '@/lib/flagsmith';
import { UID_COOKIE } from '@/lib/identity';

/** The CTA calls this on click. Tracks the metric event with the same id that saw the variant. */
export async function POST() {
  const uid = (await cookies()).get(UID_COOKIE)?.value;
  if (!uid) return Response.json({ error: 'no identity cookie' }, { status: 400 });
  if (!trackConversion(uid)) return Response.json({ error: 'could not record conversion' }, { status: 503 });
  return new Response(null, { status: 204 });
}
