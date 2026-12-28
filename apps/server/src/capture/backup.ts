import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export async function sha256File(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/**
 * Copies one capture day folder to `backupRoot/<day>/`, verifies each copy by SHA-256, and writes `SHA256SUMS` in both
 * folders (`sha256sum -c SHA256SUMS` checks them). Files already backed up with the same hash are skipped.
 * Nothing is ever deleted — not in the source, not in the backup.
 */
export async function backupDay(dayDir: string, backupRoot: string): Promise<{ copied: number; skipped: number; mismatched: string[]; manifest: string }> {
  const day = path.basename(dayDir);
  const target = path.join(backupRoot, day);
  await fs.promises.mkdir(target, { recursive: true });
  const names = (await fs.promises.readdir(dayDir)).filter(n => n !== 'SHA256SUMS').sort();
  const lines: string[] = [];
  let copied = 0, skipped = 0;
  const mismatched: string[] = [];
  for (const name of names) {
    const src = path.join(dayDir, name);
    if (!(await fs.promises.stat(src)).isFile()) continue;
    const hash = await sha256File(src);
    const dst = path.join(target, name);
    if (fs.existsSync(dst) && (await sha256File(dst)) === hash) skipped++;
    else {
      // A different file under the same name is kept: the new copy gets a suffix instead of overwriting it.
      const out = fs.existsSync(dst) ? `${dst}.${Date.now()}` : dst;
      await fs.promises.copyFile(src, out, fs.constants.COPYFILE_EXCL);
      if ((await sha256File(out)) !== hash) mismatched.push(name);
      copied++;
    }
    lines.push(`${hash}  ${name}`);
  }
  const manifest = lines.join('\n') + '\n';
  await fs.promises.writeFile(path.join(dayDir, 'SHA256SUMS'), manifest);
  await fs.promises.writeFile(path.join(target, 'SHA256SUMS'), manifest);
  return { copied, skipped, mismatched, manifest };
}
