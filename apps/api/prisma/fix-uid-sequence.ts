import 'dotenv/config';
import { createPrismaClient } from '../src/prisma';

// 一次性数据修复 CLI：自动取号曾用 max(uid)+1，手动指定 UID 114514 后序列被劫持到 114515+。
// 本脚本把 uid > 114514 的用户按注册顺序迁回前面连续号段：
// 新 uid = 114514 以下现有最大 uid + 序号（如前面注册到 100169，则从 100170 接续），114514 本身保留。
// 幂等，可安全重复执行；与迁移 20261202120000_compact_uid_after_manual 等价（先跑哪个都行）。
// 用法：npm run uid:fix            正式执行
//       npm run uid:fix -- --dry-run   仅预览映射，不写库
const MANUAL_UID = 114514;
const prisma = createPrismaClient();

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const movers = await prisma.user.findMany({
    where: { uid: { gt: MANUAL_UID } },
    orderBy: { uid: 'asc' },
    select: { id: true, uid: true, nickname: true },
  });
  if (movers.length === 0) {
    console.log(`[uid-fix] 没有 uid > ${MANUAL_UID} 的用户，无需迁移（可能已修复）`);
    return;
  }

  const base = await prisma.user.aggregate({ where: { uid: { lt: MANUAL_UID } }, _max: { uid: true } });
  const start = (base._max.uid ?? 100000) + 1;
  const end = start + movers.length - 1;
  // 目标号段必须完整落在 114514 以下的空闲区间，否则会撞保留号或被迁移的大号
  if (end >= MANUAL_UID) {
    console.error(`[uid-fix] 前面号段空闲不足：目标 ${start}..${end} 会触及保留号 ${MANUAL_UID}，已中止`);
    process.exit(1);
  }

  console.log(`[uid-fix] 共 ${movers.length} 个用户待迁移：${start}..${end}（保留 ${MANUAL_UID} 不动）`);
  movers.forEach((user, index) => {
    console.log(`[uid-fix] ${user.uid} → ${start + index}（${user.nickname}）`);
  });
  if (dryRun) {
    console.log('[uid-fix] --dry-run 仅预览，未写库');
    return;
  }

  await prisma.$transaction(
    movers.map((user, index) =>
      prisma.user.update({ where: { id: user.id }, data: { uid: start + index } }),
    ),
  );
  console.log(`[uid-fix] 完成：${movers.length} 个用户已迁移到 ${start}..${end}`);
}

main()
  .catch((error) => {
    console.error('[uid-fix] 修复失败:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });