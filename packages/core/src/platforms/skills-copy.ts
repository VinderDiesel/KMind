import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Recursively copy a directory.
 */
export async function copyDir(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const e of entries) {
    const from = path.join(src, e.name);
    const to = path.join(dest, e.name);
    if (e.isDirectory()) {
      await copyDir(from, to);
    } else {
      await fs.copyFile(from, to);
    }
  }
}

/**
 * List skill folder names that contain SKILL.md under pack root.
 */
export async function listSkillNames(packRoot: string): Promise<string[]> {
  const entries = await fs.readdir(packRoot, { withFileTypes: true });
  const names: string[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    try {
      await fs.access(path.join(packRoot, e.name, 'SKILL.md'));
      names.push(e.name);
    } catch {
      /* skip */
    }
  }
  return names.sort();
}

/**
 * Copy all bundled skills into a platform skills directory.
 */
export async function copySkillsToDir(
  packRoot: string,
  skillsRoot: string,
): Promise<string[]> {
  const skills = await listSkillNames(packRoot);
  await fs.mkdir(skillsRoot, { recursive: true });
  const installed: string[] = [];
  for (const skill of skills) {
    const dest = path.join(skillsRoot, skill);
    await copyDir(path.join(packRoot, skill), dest);
    installed.push(dest);
  }
  return installed;
}
