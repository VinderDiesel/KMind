import { ExitCode, KMindError, exitCodeForError, type ExitCodeValue } from '@kmind/shared';
import { errorLine, hint, muted, successLine } from './style.js';

/**
 * Print error with three-element UX and exit.
 */
export function fail(err: unknown, json = false): never {
  if (err instanceof KMindError) {
    if (json) {
      process.stderr.write(`${JSON.stringify(err.toJSON())}\n`);
    } else {
      const msg = err.formatUserMessage();
      process.stderr.write(`${errorLine(msg)}\n`);
    }
    process.exit(exitCodeForError(err));
  }
  const message = err instanceof Error ? err.message : String(err);
  if (json) {
    process.stderr.write(`${JSON.stringify({ error: message })}\n`);
  } else {
    process.stderr.write(
      `${errorLine(`失败: ${message}`)}\n${muted('原因: unexpected error')}\n${hint('下一步: Re-run with --json for details or check logs')}\n`,
    );
  }
  process.exit(ExitCode.GENERAL);
}

export function success(payload: unknown, json: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  } else if (typeof payload === 'string') {
    process.stdout.write(`${successLine(payload)}\n`);
  } else {
    // Structured JSON pretty-print stays uncolored for copy/paste.
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  }
}

export { ExitCode, type ExitCodeValue };
