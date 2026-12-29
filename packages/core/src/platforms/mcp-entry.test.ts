import { describe, expect, it } from 'vitest';
import {
  buildKmindMcpEntry,
  isKmindStdioEntryForCli,
} from './mcp-entry.js';

describe('isKmindStdioEntryForCli', () => {
  it('given unpinned stdio entry for this CLI when checked then matches', () => {
    expect(
      isKmindStdioEntryForCli(
        { command: 'node', args: ['/cli.js', 'mcp-serve'] },
        '/cli.js',
      ),
    ).toBe(true);
  });

  it('given pinned stdio entry for this CLI when checked then matches', () => {
    expect(
      isKmindStdioEntryForCli(
        buildKmindMcpEntry({
          cliEntry: '/cli.js',
          vault: '/repo/.kmind-knowledge',
        }),
        '/cli.js',
      ),
    ).toBe(true);
  });

  it('given another CLI path when checked then rejects', () => {
    expect(
      isKmindStdioEntryForCli(
        { command: 'node', args: ['/mine.js', 'mcp-serve'] },
        '/cli.js',
      ),
    ).toBe(false);
  });
});
