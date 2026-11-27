/**
 * Events URL for self-hosted Flagsmith.
 *
 * The JS and Node SDKs post events to `${eventsApiUrl}v1/events` (no trailing slash), but
 * self-hosted Flagsmith only routes `/api/v1/events/` and answers 404 without the slash
 * (checked on 2.295.2 with @flagsmith/nodejs 9.5.0 and @flagsmith/flagsmith 12.6.0).
 * Ending the base URL in `/events/?_=` puts the SDK's suffix into a harmless query string:
 *   http://localhost:8000/api/v1/events/?_=/v1/events
 *
 * The SDKs swallow send errors, so a wrong URL fails silently. `npm run doctor` checks for that.
 */
export function selfHostedEventsUrl(apiUrl: string): string {
  if (!/\/api\/v1\/?$/.test(apiUrl)) {
    throw new Error(`FLAGSMITH_API_URL must end in /api/v1/ (got ${apiUrl})`);
  }
  return apiUrl.replace(/\/?$/, '/') + 'events/?_=';
}
