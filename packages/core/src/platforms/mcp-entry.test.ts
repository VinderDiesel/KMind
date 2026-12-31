import { describe, expect, it } from 'vitest';
import {
  buildKmindMcpEntry,
  isKmindProjectLaunch,
  isKmindStdioEntryForCli,
  isMachineLocalKmindEntry,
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

describe('buildKmindMcpEntry launch modes', () => {
  it('given portable launch with relative vault when build then uses kmind command', () => {
    expect(
      buildKmindMcpEntry({
        cliEntry: '/Users/someone/kmind/packages/cli/dist/index.js',
        launch: 'portable',
        vault: '.kmind-knowledge',
      }),
    ).toEqual({
      command: 'kmind',
      args: ['--vault', '.kmind-knowledge', 'mcp-serve'],
    });
  });

  it('given local launch when build then keeps node plus cliEntry', () => {
    expect(buildKmindMcpEntry({ cliEntry: '/cli.js' })).toEqual({
      command: 'node',
      args: ['/cli.js', 'mcp-serve'],
    });
  });

  it('given portable project entry when isKmindProjectLaunch then true', () => {
    expect(
      isKmindProjectLaunch({
        command: 'kmind',
        args: ['--vault', '.kmind-knowledge', 'mcp-serve'],
      }),
    ).toBe(true);
  });

  it('given node absolute cli mcp entry when isMachineLocalKmindEntry then true', () => {
    expect(
      isMachineLocalKmindEntry({
        command: 'node',
        args: [
          '/Users/someone/kmind/packages/cli/dist/index.js',
          '--vault',
          '/Users/someone/app/.kmind-knowledge',
          'mcp-serve',
        ],
      }),
    ).toBe(true);
  });

  it('given portable entry when isMachineLocalKmindEntry then false', () => {
    expect(
      isMachineLocalKmindEntry({
        command: 'kmind',
        args: ['--vault', '.kmind-knowledge', 'mcp-serve'],
      }),
    ).toBe(false);
  });
});
