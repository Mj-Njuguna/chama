// Computes every colour pairing the theme uses (src/theme/contrast.ts) and fails below WCAG AA.
// Runs the TypeScript token files directly (Node 22.18+ strips types).
//   npm run check:contrast            table + exit code
//   npm run check:contrast -- --md    the same table as Markdown (for docs/design)
import { colors } from '../src/theme/colors.ts';
import { checkPairs, MINIMUM } from '../src/theme/contrast.ts';

const results = checkPairs(colors);
const md = process.argv.includes('--md');

if (md) {
  console.log('| Foreground | Background | Use | Kind | Ratio | Needs | Result |');
  console.log('|---|---|---|---|---|---|---|');
}
for (const r of results) {
  const ratio = `${r.ratio.toFixed(2)}:1`;
  const verdict = r.pass ? 'pass' : 'FAIL';
  if (md) {
    console.log(
      `| ${r.fg} \`${colors[r.fg]}\` | ${r.bg} \`${colors[r.bg]}\` | ${r.use} | ${r.kind} | ${ratio} | ${MINIMUM[r.kind]}:1 | ${verdict} |`,
    );
  } else {
    console.log(
      `${verdict.padEnd(5)} ${ratio.padStart(8)}  ${r.kind.padEnd(5)} ${r.fg} on ${r.bg}  (${r.use})`,
    );
  }
}

const failed = results.filter((r) => !r.pass);
if (failed.length > 0) {
  console.error(`\n${failed.length} pairing(s) below WCAG AA.`);
  process.exit(1);
}
if (!md) console.log(`\nAll ${results.length} pairings meet WCAG AA.`);
