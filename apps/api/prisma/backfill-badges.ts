import 'dotenv/config';
import { isUniqueViolation } from '../src/lib/errors';
import { createPrismaClient } from '../src/prisma';

// 存量用户勋章补发 CLI：给全部已注册用户批量补发所有启用中的 REGISTER 类勋章。
// 部署勋章墙后运行一次即可覆盖老用户；幂等（已拥有的跳过），可安全重复执行。
// 用法：npm run badges:backfill
const prisma = createPrismaClient();

async function main() {
  const badges = await prisma.badge.findMany({
    where: { enabled: true, conditionType: 'REGISTER' },
    orderBy: { sortOrder: 'asc' },
  });
  if (badges.length === 0) {
    console.log('[backfill] 没有启用中的注册类勋章，无需补发');
    return;
  }

  const users = await prisma.user.findMany({ select: { id: true } });
  console.log(`[backfill] 共 ${users.length} 个用户，${badges.length} 枚注册类勋章`);

  for (const badge of badges) {
    const existing = await prisma.userBadge.findMany({
      where: { badgeId: badge.id },
      select: { userId: true },
    });
    const owned = new Set(existing.map((item) => item.userId));
    const missing = users.filter((user) => !owned.has(user.id)).map((user) => user.id);

    if (missing.length === 0) {
      console.log(`[backfill] ${badge.name}（${badge.key}）：全员已拥有，跳过`);
      continue;
    }

    // 与注册自动发放同口径：source=AUTO_REGISTER、actorType=SYSTEM。
    // SQLite 不支持 createMany skipDuplicates：批量插入撞唯一约束（脚本运行期间
    // 有新注册并发）时降级逐条插入，跳过已拥有的用户
    const row = (userId: string) => ({
      badgeId: badge.id,
      userId,
      source: 'AUTO_REGISTER',
      actorType: 'SYSTEM',
    });
    let grantedIds = missing;
    try {
      await prisma.userBadge.createMany({ data: missing.map(row) });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      grantedIds = [];
      for (const userId of missing) {
        try {
          await prisma.userBadge.create({ data: row(userId) });
          grantedIds.push(userId);
        } catch (rowError) {
          if (!isUniqueViolation(rowError)) throw rowError;
        }
      }
    }
    await prisma.badgeGrantLog.createMany({
      data: grantedIds.map((userId) => ({ ...row(userId), outcome: 'GRANTED' })),
    });
    console.log(`[backfill] ${badge.name}（${badge.key}）：补发 ${grantedIds.length} 人，已有 ${owned.size} 人`);
  }

  console.log('[backfill] 补发完成');
}

main()
  .catch((error) => {
    console.error('[backfill] 补发失败:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });