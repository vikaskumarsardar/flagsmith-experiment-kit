import { Flagsmith } from '@flagsmith/nodejs';
import { apiUrl, env } from './env.js';
import { selfHostedEventsUrl } from '../../../shared/self-hosted.js';

/**
 * Node SDK client for self-hosted Flagsmith with experiment events on.
 * The SDK swallows events-API errors, so we wrap fetch and count what the server accepted.
 */
export function createFlagsmith() {
  const stats = { batches: 0, accepted: 0, failed: [] as string[] };
  const fetchWithStats: typeof fetch = async (input, init) => {
    const res = await fetch(input, init);
    if (String(input).includes('/events/')) {
      stats.batches++;
      if (res.ok) {
        const body = await res.clone().json().catch(() => ({}));
        stats.accepted += Number(body.accepted ?? 0);
        if (body.rejected?.length) stats.failed.push(`rejected: ${JSON.stringify(body.rejected).slice(0, 200)}`);
      } else {
        stats.failed.push(`HTTP ${res.status}: ${(await res.clone().text()).slice(0, 200)}`);
      }
    }
    return res;
  };
  const client = new Flagsmith({
    environmentKey: env('FLAGSMITH_SERVER_KEY'),
    apiUrl: apiUrl(),
    enableEvents: true,
    eventProcessorConfig: { eventsApiUrl: selfHostedEventsUrl(apiUrl()) },
    fetch: fetchWithStats as any,
  });
  return { client, stats };
}
