import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import type { FastifyBaseLogger } from 'fastify';
import { prisma } from '../src/prisma';
import { generateRankingSnapshots } from '../src/services/gallery-rankings';

// 画廊榜单快照一次性回填 CLI：按当前周期（上海时区）生成周榜 + 月榜快照。
// 同 periodKey 重跑先删后写，幂等可安全重复执行；首次进榜 top10 会发站内通知。
// 用法：npm run rankings:backfill
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const log = {
    info: (obj: unknown, msg?: string) => console.log('[backfill]', obj ?? '', msg ?? ''),
    error: (obj: unknown, msg?: string) => console.error('[backfill]', obj ?? '', msg ?? ''),
  } as unknown as FastifyBaseLogger;
  generateRankingSnapshots(log)
    .then(() => {
      console.log('[backfill] 画廊榜单快照回填完成');
    })
    .catch((error) => {
      console.error('[backfill] 画廊榜单快照回填失败:', error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}