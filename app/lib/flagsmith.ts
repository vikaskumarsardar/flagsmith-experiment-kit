import 'server-only';
import { Flagsmith, type Flag } from '@flagsmith/nodejs';
import { experiment } from '../../experiment.config';
import { selfHostedEventsUrl } from '../../shared/self-hosted';

const apiUrl = process.env.FLAGSMITH_API_URL ?? 'http://localhost:8000/api/v1/';


/** One SDK client per server process (kept on globalThis so dev hot-reload doesn't leak clients). */
const g = globalThis as unknown as { __flagsmith?: Flagsmith };

function client(): Flagsmith {
  if (!process.env.FLAGSMITH_SERVER_KEY) {
    throw new Error('FLAGSMITH_SERVER_KEY is missing. Run `npm run bootstrap` at the repo root.');
  }
  // Where experiment events go. Unset (local default): Flagsmith's own API, which stores them in the
  // "Flagsmith database" warehouse. Production: the base URL of Flagsmith's ingestion server
  // (flagsmith/events-ingestion-api); the SDK appends `v1/events`. Computed here so a bad URL
  // surfaces through the callers' try/catch (page falls back to control) instead of at import.
  const eventsUrl = process.env.FLAGSMITH_EVENTS_URL || selfHostedEventsUrl(apiUrl);
  g.__flagsmith ??= new Flagsmith({
    environmentKey: process.env.FLAGSMITH_SERVER_KEY,
    apiUrl,
    enableEvents: true, // needed for getExperimentFlag / trackEvent
    // Flush every 2 s (default 10 s) so fewer events are lost when the server stops.
    eventProcessorConfig: { eventsApiUrl: eventsUrl, flushInterval: 2000 },
    requestTimeoutSeconds: 2,
  });
  return g.__flagsmith;
}

export type Assignment = {
  /** Text to render. */
  value: string;
  /** Variant key, e.g. "control" / "outcome". */
  variant: string;
  /** False when the user isn't in the experiment or Flagsmith couldn't be reached. */
  enrolled: boolean;
  /** Set when Flagsmith failed and we fell back to control. */
  fallback?: string;
};

/** What everyone sees outside the experiment. `fallback` says why, when something went wrong. */
export function controlAssignment(fallback?: string): Assignment {
  return { value: experiment.control.value, variant: experiment.control.key, enrolled: false, ...(fallback ? { fallback } : {}) };
}

/**
 * Which CTA copy should this user see? Calling it records an exposure for enrolled users
 * (results count each identity once, however often it is exposed).
 * Never throws. Control is rendered when Flagsmith is down, the flag is missing or disabled
 * (kill switch), or the user is outside the experiment's rollout.
 */
export async function getCtaAssignment(userId: string, opts: { recordExposure?: boolean } = {}): Promise<Assignment> {
  try {
    // getExperimentFlag records an exposure; getIdentityFlags evaluates the same way without one
    // (used by `npm run doctor`'s probe so health checks don't add fake users to the test).
    const raw = opts.recordExposure === false
      ? (await client().getIdentityFlags(userId)).getFlag(experiment.flag)
      : await client().getExperimentFlag(experiment.flag, userId);
    if (raw.isDefault) return controlAssignment('flag not found');
    const flag = raw as Flag; // identity evaluation → a full Flag with variant/experiment
    if (!flag.enabled) return controlAssignment('flag disabled');
    // Not enrolled users are still bucketed into a variant by the SDK; they must see control.
    if (!flag.experiment?.inExperiment) return controlAssignment();
    return {
      value: typeof flag.value === 'string' && flag.value ? flag.value : experiment.control.value,
      variant: flag.variant ?? experiment.control.key,
      enrolled: true,
    };
  } catch (e) {
    return controlAssignment(String((e as Error)?.message ?? e).slice(0, 120));
  }
}

/** Record the conversion for the same identity that was exposed. Returns false if it couldn't. */
export function trackConversion(userId: string): boolean {
  try {
    client().trackEvent(experiment.metric.event, { identifier: userId });
    return true;
  } catch (e) {
    console.error('[experiment] trackEvent failed:', (e as Error)?.message ?? e);
    return false;
  }
}
