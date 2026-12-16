/**
 * Tiny TTY-aware ANSI styling (no dependency).
 * Honors NO_COLOR / FORCE_COLOR and non-TTY stdout.
 */

const ESC = '\u001b[';

function envForce(): boolean | null {
  const force = process.env.FORCE_COLOR;
  if (force === '0' || force === 'false') return false;
  if (force && force !== '') return true;
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== '') {
    return false;
  }
  return null;
}

/** True when we should emit ANSI codes on stdout. */
export function colorEnabled(stream: NodeJS.WriteStream = process.stdout): boolean {
  const forced = envForce();
  if (forced !== null) return forced;
  return Boolean(stream.isTTY);
}

function wrap(open: number, close: number) {
  return (text: string, stream: NodeJS.WriteStream = process.stdout): string => {
    if (!colorEnabled(stream) || text === '') return text;
    return `${ESC}${open}m${text}${ESC}${close}m`;
  };
}

export const style = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  underline: wrap(4, 24),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  blue: wrap(34, 39),
  magenta: wrap(35, 39),
  cyan: wrap(36, 39),
  gray: wrap(90, 39),
};

/** [ok] / [FAIL] badges for doctor-style checks. */
export function badgeOk(label = 'ok'): string {
  return style.green(`[${label}]`);
}

export function badgeFail(label = 'FAIL'): string {
  return style.red(`[${label}]`);
}

/** Dual-vault source tags. */
export function vaultTag(vault?: string): string {
  if (vault === 'personal') return style.magenta('[E]');
  if (vault === 'project') return style.cyan('[P]');
  return style.gray('[?]');
}

/** Score / meta numbers. */
export function score(n: number): string {
  return style.dim(`[${n.toFixed(3)}]`);
}

export function id(text: string): string {
  return style.cyan(text);
}

export function title(text: string): string {
  return style.bold(text);
}

export function hint(text: string): string {
  return style.yellow(text);
}

export function successLine(text: string): string {
  return style.green(text);
}

export function errorLine(text: string): string {
  return style.red(text);
}

export function muted(text: string): string {
  return style.dim(text);
}
