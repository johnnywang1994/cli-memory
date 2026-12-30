import { parseArgs } from 'node:util';
import { createRangeReader } from './core.mjs';

try {
  const { values, positionals } = parseArgs({
    options: { 'max-bytes': { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    allowPositionals: true,
  });
  if (values.help) {
    console.log('Usage: bun cli.mjs [--max-bytes N] <expression...>   (run from the checkout you want to read)');
    console.log('Expressions: path:start-end, path:line, path (whole file), or comma-separated ranges; up to 8 ranges.');
  } else {
    if (positionals.length < 1) throw new Error('Pass at least one Range Expression. Use --help for usage.');
    const read = await createRangeReader();
    if (!read) throw new Error('Checkout-confined reads require Bun on a supported macOS or Linux kernel.');
    const maxBytes = values['max-bytes'] === undefined ? undefined : Number(values['max-bytes']);
    const content = await read({ expression: positionals.join('\n'), maxBytes }, { directory: process.cwd() });
    process.stdout.write(content);
  }
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
}
