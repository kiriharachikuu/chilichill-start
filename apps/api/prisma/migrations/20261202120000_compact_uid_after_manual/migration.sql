-- 数据修复：自动取号曾用 max(uid)+1，手动指定 UID 114514 后序列被劫持到 114515+。
-- 把 114514 之后注册（uid > 114514）的用户按注册顺序迁回前面连续号段：
-- 新 uid = 114514 以下现有最大 uid + 序号；114514 本身保留不动。
-- CTE 用 MATERIALIZED 固定基值与序号，避免 UPDATE 过程中子查询读到已改写的行。
WITH base AS MATERIALIZED (
  SELECT COALESCE(MAX("uid"), 100000) AS b FROM "User" WHERE "uid" < 114514
),
ranked AS MATERIALIZED (
  SELECT "id", ROW_NUMBER() OVER (ORDER BY "uid") AS rn FROM "User" WHERE "uid" > 114514
)
UPDATE "User"
SET "uid" = (SELECT b FROM base) + (SELECT rn FROM ranked WHERE ranked."id" = "User"."id")
WHERE "uid" > 114514;