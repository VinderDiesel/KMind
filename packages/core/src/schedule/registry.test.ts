import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { KMindError } from '@kmind/shared';
import {
  installScheduleEntry,
  listScheduleRegistry,
  loadScheduleRegistry,
  uninstallScheduleEntry,
} from './registry.js';

describe('schedule registry', () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'kmind-home-'));
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it('given new vault when install then persists jobs', async () => {
    const vault = path.join(home, 'project', '.kmind-knowledge');
    const { registry, path: file } = await installScheduleEntry(
      vault,
      ['organize'],
      { homedir: home },
    );
    expect(file).toContain('schedules.yaml');
    expect(registry.entries).toHaveLength(1);
    expect(registry.entries[0]?.jobs).toEqual(['organize']);

    const loaded = await loadScheduleRegistry({ homedir: home });
    expect(loaded.entries[0]?.vault).toBe(path.resolve(vault));
  });

  it('given duplicate vault when install then merges jobs without duplicate vault rows', async () => {
    const vault = path.join(home, '.kmind');
    await installScheduleEntry(vault, ['experience_mine'], { homedir: home });
    await installScheduleEntry(vault, ['experience_digest'], { homedir: home });
    await installScheduleEntry(vault, ['experience_mine'], { homedir: home });

    const listed = await listScheduleRegistry({ homedir: home });
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries[0]?.jobs.sort()).toEqual(
      ['experience_digest', 'experience_mine'].sort(),
    );
  });

  it('given entry when uninstall jobs then removes entry or shrinks jobs', async () => {
    const vault = path.join(home, 'v');
    await installScheduleEntry(
      vault,
      ['organize', 'experience_mine'],
      { homedir: home },
    );

    await uninstallScheduleEntry(vault, ['organize'], { homedir: home });
    let reg = await loadScheduleRegistry({ homedir: home });
    expect(reg.entries[0]?.jobs).toEqual(['experience_mine']);

    await uninstallScheduleEntry(vault, undefined, { homedir: home });
    reg = await loadScheduleRegistry({ homedir: home });
    expect(reg.entries).toHaveLength(0);
  });

  it('given ingest job when install then persists it', async () => {
    const vault = path.join(home, 'project', '.kmind-knowledge');
    const { registry } = await installScheduleEntry(
      vault,
      ['ingest', 'organize'],
      { homedir: home },
    );
    expect(registry.entries[0]?.jobs).toEqual(['ingest', 'organize']);
  });

  it('given empty jobs when install then rejects', async () => {
    await expect(
      installScheduleEntry('/tmp/v', [], { homedir: home }),
    ).rejects.toBeInstanceOf(KMindError);
  });
});