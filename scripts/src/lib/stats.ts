/** Small stats helpers for doctor. No dependencies. */

/** erfc via Abramowitz & Stegun 7.1.26 (abs error < 1.5e-7). */
export function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * z);
  const y = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-z * z);
  return x >= 0 ? y : 2 - y;
}

/** Upper-tail p-value of a chi-square statistic. Exact for df=1, Wilson–Hilferty otherwise. */
export function chiSquareP(stat: number, df: number): number {
  if (stat <= 0) return 1;
  if (df === 1) return erfc(Math.sqrt(stat / 2));
  const z = (Math.cbrt(stat / df) - (1 - 2 / (9 * df))) / Math.sqrt(2 / (9 * df));
  return 0.5 * erfc(z / Math.SQRT2);
}

/** Sample-ratio-mismatch test: observed counts vs expected shares (summing to 1). */
export function srmPValue(observed: number[], shares: number[]): number {
  const total = observed.reduce((a, b) => a + b, 0);
  if (!total) return 1;
  const stat = observed.reduce((s, o, i) => {
    const e = total * shares[i];
    return e > 0 ? s + (o - e) ** 2 / e : s;
  }, 0);
  return chiSquareP(stat, observed.length - 1);
}

/**
 * Rough users per variation needed to detect an absolute difference `delta` between two
 * conversion rates around `p` (two-sided α=0.05, 80% power): n ≈ 16·p(1−p)/δ².
 */
export function sampleSizePerArm(p: number, delta: number): number {
  if (delta <= 0 || p <= 0 || p >= 1) return Infinity;
  return Math.ceil((16 * p * (1 - p)) / (delta * delta));
}

export const pct = (x: number, digits = 1) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(digits)}%`;
