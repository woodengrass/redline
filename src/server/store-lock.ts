import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

function errorCode(error: unknown) { return (error as NodeJS.ErrnoException).code; }

function ownerExited(pid: number) {
  try { process.kill(pid, 0); return false; }
  catch (error) {
    if (errorCode(error) === 'ESRCH') return true;
    if (errorCode(error) === 'EPERM') return false;
    throw error;
  }
}

async function removeEmptyLock(lock: string) {
  try { await fs.rmdir(lock); }
  catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(errorCode(error) ?? '')) throw error;
  }
}

export function createStoreLock(base: string) {
  const lock = path.join(base, '.write-lock');
  const owner = `${process.pid}-${randomUUID()}`;
  const candidate = path.join(base, `.write-${owner}`);
  const staging = path.join(lock, owner);

  async function acquire() {
    await fs.mkdir(path.join(candidate, owner), { recursive: true });
    const deadline = Date.now() + 30_000;
    try {
      for (;;) {
        try { await fs.rename(candidate, lock); return; }
        catch (error) {
          if (!['ENOTEMPTY', 'EEXIST', 'EPERM'].includes(errorCode(error) ?? '')) throw error;
          if (Date.now() >= deadline) throw new Error('Timed out waiting for the Redline note store.');
        }
        const holders = await fs.readdir(lock).catch(error => {
          if (errorCode(error) === 'ENOENT') return [];
          throw error;
        });
        const holder = holders[0];
        const pid = holder && /^([1-9]\d*)-[a-f0-9-]+$/.exec(holder)?.[1];
        if (pid && ownerExited(Number(pid))) {
          // Remove only that unique owner. A second reaper cannot touch its successor.
          await fs.rm(path.join(lock, holder), { recursive: true, force: true });
          await removeEmptyLock(lock);
        } else if (!holder) {
          await removeEmptyLock(lock);
        } else {
          await delay(5);
        }
      }
    } catch (error) {
      await fs.rm(candidate, { recursive: true, force: true });
      throw error;
    }
  }

  async function reapCandidates() {
    for (const entry of await fs.readdir(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pid = /^\.write-([1-9]\d*)-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.exec(entry.name)?.[1];
      if (pid && ownerExited(Number(pid))) await fs.rm(path.join(base, entry.name), { recursive: true, force: true });
    }
  }

  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      // Rename publishes the nonempty lock and its owner together (D95).
      await acquire();
      try {
        await reapCandidates();
        return await fn();
      }
      finally {
        await fs.rmdir(staging);
        await removeEmptyLock(lock);
      }
    },
    // Only called inside run(), with one write at a time.
    async write(file: string, data: string | Buffer) {
      const temp = path.join(staging, 'pending');
      let mode: number | undefined;
      try { mode = (await fs.stat(file)).mode & 0o7777; }
      catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
      try {
        await fs.writeFile(temp, data, { mode });
        // Restore bits masked at creation or cleared by writing before publishing the file.
        if (mode !== undefined) await fs.chmod(temp, mode);
        await fs.rename(temp, file);
      } catch (error) {
        await fs.rm(temp, { force: true });
        throw error;
      }
    },
  };
}
