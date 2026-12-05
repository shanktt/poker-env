import { analyzeRuns, formatStatsTable } from './analytics.ts';
import { loadConfig } from './config.ts';
import type { RunEvent } from './events.ts';
import { runSuite } from './runner.ts';

try {
  process.loadEnvFile();
} catch {
  // .env is optional; keys may already be in process.env
}

const USAGE = 'Usage:\n  npm run cli -- run <config.yaml>\n  npm run cli -- analyze <run_dir...> [--json]';

function progress(totalHands: number, names: Record<number, string>) {
  return (e: RunEvent) => {
    if (e.type === 'run_start') {
      names = Object.fromEntries(e.seats.map((s) => [s.seat, `${s.displayName}${s.displayName === s.label ? '' : ` (${s.label})`}`]));
      console.log(`\n▶ ${e.runId}\n  ${Object.values(names).join(' | ')}`);
    } else if (e.type === 'decision' && e.fallbackReason) {
      console.log(`  ! hand ${e.handNumber} ${names[e.seat]}: fallback (${e.fallbackReason})${e.error ? ` ${e.error}` : ''}`);
    } else if (e.type === 'hand_end') {
      const net = Object.entries(e.payoffsBySeat)
        .filter(([, p]) => p !== 0)
        .map(([s, p]) => `${names[+s]} ${p > 0 ? '+' : ''}${p}`)
        .join(', ');
      console.log(`  hand ${String(e.handNumber).padStart(3)}/${totalHands}  pot ${String(e.potTotal).padStart(5)}  ${net}`);
    } else if (e.type === 'run_end') {
      console.log(`■ ${e.handsPlayed} hands in ${(e.totalDurationMs / 1000).toFixed(1)}s`);
    }
  };
}

async function main([command, ...args]: string[]) {
  if (command === 'run' && args.length === 1) {
    const config = await loadConfig(args[0]);
    const results = await runSuite(config, { onEvent: progress(config.hands, {}) });
    console.log(`\n${formatStatsTable(await analyzeRuns(results.map((r) => r.runDir)))}`);
    console.log(`\nRun dir(s):\n${results.map((r) => `  ${r.runDir}`).join('\n')}`);
  } else if (command === 'analyze' && args.some((a) => a !== '--json')) {
    const stats = await analyzeRuns(args.filter((a) => a !== '--json'));
    console.log(args.includes('--json') ? JSON.stringify(stats, null, 2) : formatStatsTable(stats));
  } else {
    console.error(USAGE);
    process.exitCode = 1;
  }
}

await main(process.argv.slice(2));
