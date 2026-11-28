/**
 * Events URL for self-hosted Flagsmith.
 *
 * The Node SDK (@flagsmith/nodejs 9.5.0, sdk/events.js) does NOT derive its events URL from `apiUrl`:
 * - without `eventsApiUrl` it sends exposures and conversions to Flagsmith **Cloud**
 *   (`https://events.api.flagsmith.com/`), where a self-hosted key is rejected;
 * - it appends `v1/events`, so the natural guess `eventsApiUrl = apiUrl` (`…/api/v1/`) posts to
 *   `…/api/v1/v1/events`, which self-hosted Flagsmith 2.295.2 answers with 405.
 * The API's own events endpoint is `/api/v1/events` (with or without a trailing slash: both 202), so the base
 * URL is `apiUrl` without its `v1/`:  http://localhost:8000/api/v1/  →  http://localhost:8000/api/
 *
 * The SDK swallows send errors, so a wrong URL fails silently. `npm run doctor` checks for that.
 */
export function selfHostedEventsUrl(apiUrl: string): string {
  if (!/\/api\/v1\/?$/.test(apiUrl)) {
    throw new Error(`FLAGSMITH_API_URL must end in /api/v1/ (got ${apiUrl})`);
  }
  return apiUrl.replace(/v1\/?$/, '');
}
