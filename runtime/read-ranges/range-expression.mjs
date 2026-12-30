export const MAX_RANGES = 8;

export function parseExpression(expression) {
  const ranges = [];
  for (const entry of expression.replace(/\r?\n$/, '').split(/\r?\n/)) {
    const match = /^([^\r\n]+):([1-9]\d*(?:-[1-9]\d*)?(?:,[1-9]\d*(?:-[1-9]\d*)?)*)$/.exec(entry);
    if (!match) throw new Error('Use one path:start-end,start-end per line, or path:line for a single line.');
    const [, requested, windows] = match;
    for (const window of windows.split(',')) {
      const [start, end = start] = window.split('-').map(Number);
      ranges.push({ path: requested, start, end });
      if (ranges.length > MAX_RANGES) throw new Error(`Use at most ${MAX_RANGES} ranges per call.`);
    }
  }
  return ranges;
}
