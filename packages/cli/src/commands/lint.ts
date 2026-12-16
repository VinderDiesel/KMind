import { runHealthCheck } from '@kmind/core';
import type { AppContext } from '../context.js';
import { success } from '../exit.js';
import { style } from '../style.js';

/**
 * Run health checks and print Markdown report.
 */
export async function cmdLint(ctx: AppContext): Promise<void> {
  const report = await runHealthCheck(ctx.vault, ctx.store);
  if (ctx.json) {
    success(report, true);
  } else {
    const colored = report.markdown
      .replace(/^# .+$/m, (m) => style.bold(m))
      .replace(/^## .+$/gm, (m) => style.cyan(m))
      .replace(/\*\*\[high\]\*\*/g, style.red('**[high]**'))
      .replace(/\*\*\[medium\]\*\*/g, style.yellow('**[medium]**'))
      .replace(/\*\*\[low\]\*\*/g, style.dim('**[low]**'));
    process.stdout.write(`${colored}\n`);
  }
}
