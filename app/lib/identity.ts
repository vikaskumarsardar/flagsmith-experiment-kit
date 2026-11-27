/** Cookie holding a stable, anonymous id per browser. Same id → same variant on every visit. */
export const UID_COOKIE = 'fs_uid';
export const UID_MAX_AGE = 60 * 60 * 24 * 365;
/** Header sent by `npm run doctor`: render normally but don't record an exposure. */
export const PROBE_HEADER = 'x-experiment-probe';
