import { promises as fs } from 'node:fs';
import path from 'node:path';

/** One JSONL row under `audit/freshness/`. */
export interface FreshnessAuditEvent {
  kind: 'suggestion' | 'outcome';
  project?: string;
  title?: string;
  candidateId?: string;
  rule?: 'duplicate' | 'supersede' | 'none';
  keywordHit?: boolean;
  modelLabel?: string;
  modelConfidence?: number;
  decidedBy?: 'rule' | 'model';
  action?: string;
  replacementId?: string;
}

/**
 * Append one freshness audit line. Failures are swallowed so capture and search stay up.
 */
export async function appendFreshnessAudit(
  auditDir: string | undefined,
  event: FreshnessAuditEvent,
): Promise<void> {
  if (!auditDir) return;
  try {
    const timestamp = new Date().toISOString();
    const day = timestamp.slice(0, 10);
    const dir = path.join(auditDir, 'freshness');
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${day}.jsonl`);
    await fs.appendFile(
      file,
      `${JSON.stringify({ ...event, timestamp })}\n`,
      'utf8',
    );
  } catch {
    // Observability must not break capture or retirement.
  }
}
