/** Terminal colours for the CLI scripts. */
const wrap = (code: number) => (s: string) => `\x1b[${code}m${s}\x1b[0m`;

export const bold = wrap(1);
export const dim = wrap(2);
export const red = wrap(31);
export const green = wrap(32);
export const yellow = wrap(33);
export const cyan = wrap(36);
