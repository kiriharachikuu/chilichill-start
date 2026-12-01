import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 直接在内存库上执行迁移 SQL，验证「114514 劫持序列」的数据修复本身
// （测试库由 db push 建表，不走 migrations，故这里独立回放 SQL）
const require = createRequire(import.meta.url);
// better-sqlite3 为 @prisma/adapter-better-sqlite3 的运行时依赖，无独立类型包，按用到的接口收窄
const Database = require('better-sqlite3') as new (path: string) => {
  exec(sql: string): void;
  prepare(sql: string): {
    all(): Array<{ id: string; uid: number | null }>;
    run(...params: unknown[]): unknown;
  };
};

const migrationSql = readFileSync(
  fileURLToPath(new URL('../prisma/migrations/20261202120000_compact_uid_after_manual/migration.sql', import.meta.url)),
  'utf8',
);

function setupDb(rows: Array<{ id: string; uid: number }>) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE "User" ("id" TEXT PRIMARY KEY, "uid" INTEGER UNIQUE);');
  const insert = db.prepare('INSERT INTO "User" ("id", "uid") VALUES (?, ?)');
  for (const row of rows) insert.run(row.id, row.uid);
  return db;
}

function uidMap(db: ReturnType<typeof setupDb>): Record<string, number | null> {
  return Object.fromEntries(db.prepare('SELECT "id", "uid" FROM "User"').all().map((row) => [row.id, row.uid]));
}

describe('UID 数据迁移：被 114514 劫持的自动号迁回前面号段', () => {
  it('114514 之后注册的用户按顺序接续前面最大 uid，114514 保留', () => {
    const db = setupDb([
      { id: 'a', uid: 100001 },
      { id: 'b', uid: 100002 },
      { id: 'vip', uid: 114514 },
      { id: 'c', uid: 114515 },
      { id: 'd', uid: 114516 },
    ]);
    db.exec(migrationSql);
    expect(uidMap(db)).toEqual({ a: 100001, b: 100002, vip: 114514, c: 100003, d: 100004 });
  });

  it('没有大号用户时不改动任何数据', () => {
    const db = setupDb([
      { id: 'a', uid: 100001 },
      { id: 'b', uid: 100002 },
    ]);
    db.exec(migrationSql);
    expect(uidMap(db)).toEqual({ a: 100001, b: 100002 });
  });

  it('前面号段为空时从 100001 开始', () => {
    const db = setupDb([
      { id: 'vip', uid: 114514 },
      { id: 'c', uid: 114515 },
    ]);
    db.exec(migrationSql);
    expect(uidMap(db)).toEqual({ vip: 114514, c: 100001 });
  });

  it('前面号段含其他手动指定号时接续其最大值', () => {
    const db = setupDb([
      { id: 'a', uid: 100001 },
      { id: 'vip2', uid: 100005 },
      { id: 'vip', uid: 114514 },
      { id: 'c', uid: 114515 },
    ]);
    db.exec(migrationSql);
    expect(uidMap(db)).toEqual({ a: 100001, vip2: 100005, vip: 114514, c: 100006 });
  });
});