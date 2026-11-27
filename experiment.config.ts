/**
 * The one experiment this kit runs. Edit this, then `npm run setup`.
 * Used by the app (to render + track) and by the scripts (setup, doctor, traffic).
 */
export const experiment = {
  /** Multivariate flag. Lowercase, underscores. */
  flag: 'pricing_cta',
  name: 'Pricing CTA copy',
  hypothesis:
    'Naming the outcome ("Start building in 2 minutes") gets more signup clicks than naming the action ("Start free trial").',
  /** Control = the flag's own value. Its copy is what users see when not in the experiment. */
  control: { key: 'control', value: 'Start free trial' },
  /** Other variations and their share of traffic in %. Control gets the rest. */
  variations: [{ key: 'outcome', value: 'Start building in 2 minutes', weight: 50 }],
  /** % of identities enrolled in the experiment. */
  rolloutPercentage: 100,
  metric: {
    name: 'Signup clicks',
    /** Event name sent with trackEvent: case-sensitive and must match exactly. */
    event: 'signup_clicked',
    aggregation: 'occurrence' as const,
    direction: 'up' as const,
  },
};

export type ExperimentConfig = typeof experiment;
