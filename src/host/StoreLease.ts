import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

/** One host process owns private state and the scheduler; windows are subscribers. */
export async function acquireStoreLease(dataDir: string): Promise<() => Promise<void>> {
  const path = `${dataDir}.owner`; const token = randomUUID();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(path, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify({ pid: process.pid, token })); await handle.sync(); } finally { await handle.close(); }
      return async () => { try { if (JSON.parse(await readFile(path, 'utf8')).token === token) await unlink(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let owner: { pid: number };
      try { owner = JSON.parse(await readFile(path, 'utf8')); } catch { throw new Error('STORE_LOCK_INVALID: 数据所有者记录损坏，请先检查备份，不自动覆盖。'); }
      if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0) throw new Error('STORE_LOCK_INVALID: 数据所有者记录无效。');
      let alive = true; try { process.kill(owner.pid, 0); } catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ESRCH') alive = false; }
      if (alive) throw new Error('STORE_IN_USE: 另一鲸归宿主正在使用这份数据；请使用不同测试 profile。');
      await unlink(path).catch(cause => { if (cause.code !== 'ENOENT') throw cause; });
    }
  }
  throw new Error('STORE_IN_USE: 数据所有权发生竞争，请稍后重试。');
}
