# 成就勋章墙系统 — 架构设计与实施计划

## 一、摘要

为空间站新增成就勋章体系：

- 用户完成指定条件自动获得勋章（首期：**首次注册自动发放「欢迎加入」**）
- 勋章墙展示：MePage 新增「勋章墙」模块 tab（自己：已获得+未获得），SpacePage 新增 tab（他人：仅已获得），共用组件，响应式网格，详情弹窗，已获得展示获取时间
- 后台管理：管理员配置勋章名称/图标/描述/获取条件/启用状态，手动发放与撤销
- 外部发放接口 `POST /api/open/badges/grant`：**双通道鉴权**（OAuth 应用凭证指定 uid / 用户 access_token 给自己发），幂等键防重，应用级「允许发放勋章」权限开关

已确认决策：外部鉴权两者都支持；自动触发仅「注册 + 外部/手动发放」两类（不做统计规则引擎）；页面放个人页 tab + 空间页 tab。

## 二、现状分析（已探明事实）

| 事实 | 位置 |
|------|------|
| 通行证 OAuth2 体系已存在：OAuthApp/OAuthAuthorizationCode/OAuthAccessToken 模型 | apps/api/prisma/schema.prisma:400-449 |
| 应用凭证校验 `verifyClient`、用户令牌校验 `resolveAccessToken`（实时查应用禁用/封号），secret 只存 SHA-256 摘要 | apps/api/src/services/oauth.ts:48 / :145 |
| 通行证路由（authorize/token/userinfo，Bearer 解析） | apps/api/src/routes/oauth.ts |
| 后台 OAuth 应用管理（可在此加「允许发勋章」开关） | apps/api/src/routes/admin/oauth-apps.ts、apps/web/src/pages/admin/AdminOAuthAppsPage.tsx |
| Prisma 约定：cuid 主键、createdAt 默认、SQLite 无 enum 用字符串+shared 约束、组合唯一（GalleryLike `@@unique([imageId,userId])` :192）、migrations 目录管理（db:migrate 脚本 apps/api/package.json:10-14） | schema.prisma |
| 注册流程：限流→查重→验证码→withQueue 内 `createUserWithUid`（非事务）→issueToken；勋章钩子挂 auth.ts:219-221 之间 | apps/api/src/routes/auth.ts:170-223 |
| 鉴权装饰器 authenticate/optionalAuthenticate/requireAdmin | apps/api/src/plugins/auth.ts:154-157 |
| 管理路由模式：`{ preHandler: [app.requireAdmin] }` + shared zod `.parse(request.body ?? {})` + HttpError + recordAudit(event, tx?) | apps/api/src/routes/admin/settings.ts:62-81、lib/audit.ts:22 |
| 路由注册：app.ts:108-134 逐函数注册 | apps/api/src/app.ts |
| 前端路由 App.tsx:86-125（后台 lazy）；MePage 模块 tab（ModuleKey 枚举，visited 保活）:1019-1096；SpacePage tabs :73-78；后台导航 AdminLayout.tsx:36-60（permission 字段，权限表 shared index.ts:623-646） | apps/web/src |
| 通用组件 Modal/Button/EmptyState/Toast/ConfirmDialog/Pagination/Badge/SectionHeading；样式 rounded-2xl border-white/8、色板 space/ink/muted/amber | apps/web/src/components、styles/index.css:11-35 |
| shared 约定：`X_S = [...] as const` + type + LABELS；`xxxInputSchema` + z.infer；响应 interface | packages/shared/src/index.ts:3-10, :1119-1130 |
| 测试：buildApp()+app.ready()+resetRateLimits()，prisma 直造用户（bcrypt cost 4），cookie `spaceport_token`；无 helpers.ts，参照 test/oauth.test.ts:65-89；web 组件测试 jsdom | apps/api/test、apps/web/vitest.config.ts |
| 工具：`enforceRateLimit({key,limit,windowMs,code,message})` lib/rate-limit.ts:15；`HttpError(status,code,message,retryAfter?)` lib/errors.ts:11 | apps/api/src/lib |
| 无任何 Badge/Achievement 数据模型（web Badge.tsx 仅 UI 标签，命名需避让） | — |

## 三、数据库设计（schema.prisma 新增 + 迁移）

```prisma
model Badge {
  id            String   @id @default(cuid())
  key           String   @unique            // 稳定标识（外部接口用），^[a-z0-9_-]{2,32}$
  name          String                      // ≤24 字
  description   String   @default("")       // ≤200 字，获取方式说明
  icon          String   @default("🏅")     // emoji 或 http(s) 图片 URL，前端按前缀区分渲染
  conditionType String   @default("EXTERNAL") // REGISTER | EXTERNAL（shared 约束）
  enabled       Boolean  @default(true)
  sortOrder     Int      @default(0)
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt
  grants        UserBadge[]
  grantLogs     BadgeGrantLog[]
}

model UserBadge {
  id        String   @id @default(cuid())
  badgeId   String
  userId    String
  source    String                          // AUTO_REGISTER | EXTERNAL | ADMIN
  actorType String?                         // SYSTEM | OAUTH_APP | ADMIN
  actorId   String?                         // 管理员 userId 或 OAuthApp id
  createdAt DateTime @default(now())        // 即「获取时间」
  badge     Badge @relation(fields: [badgeId], references: [id], onDelete: Cascade)
  user      User  @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@unique([badgeId, userId])               // 幂等核心：一人一勋章仅一条
  @@index([userId, createdAt])
}

model BadgeGrantLog {
  id        String   @id @default(cuid())
  badgeId   String
  userId    String
  source    String
  actorType String?
  actorId   String?
  requestId String?                         // 外部幂等键（仅外部发放必填）
  outcome   String                          // GRANTED | DUPLICATE
  createdAt DateTime @default(now())
  badge     Badge @relation(fields: [badgeId], references: [id], onDelete: Cascade)
  @@unique([actorId, requestId])            // 同应用同 requestId 仅一条 → 请求防重
  @@index([badgeId, createdAt])
  @@index([userId, createdAt])
}
```

OAuthApp 增加字段：`badgeGrantEnabled Boolean @default(false)`（后台按应用开启外部发勋章权限）。

迁移：`npx prisma migrate dev --name badge_wall`（apps/api 下）。迁移 SQL 末尾追加种子行：固定 id `badge-welcome`、key `welcome`、name `欢迎加入`、icon `🎉`、conditionType `REGISTER`、enabled 1，保证开箱即用。

删除勋章：UserBadge/GrantLog 级联删除；管理员操作本身由 recordAudit 留痕（ConfirmDialog 二次确认提示将清除用户已获得记录）。

## 四、shared 契约（packages/shared/src/index.ts 追加「勋章」段）

- `BADGE_CONDITION_TYPES = ['REGISTER','EXTERNAL'] as const` + type + `BADGE_CONDITION_TYPE_LABELS`（自动·注册 / 外部·手动）
- `BADGE_GRANT_SOURCES = ['AUTO_REGISTER','EXTERNAL','ADMIN'] as const` + labels
- `badgeAdminInputSchema`：key 正则、name 1-24、description ≤200 默认 ''、icon ≤500 默认 '🏅'、conditionType enum、enabled boolean、sortOrder int 默认 0；create 用全量，update 用 `.partial()`（key 创建后不可改，update schema omit key）
- `badgeManualGrantSchema`：`{ uid: z.number().int().positive() }`
- `openBadgeGrantSchema`：`{ badgeKey: key 正则, requestId: /^[A-Za-z0-9_-]{8,64}$/, uid: z.number().int().positive().optional() }`
- 响应类型：`BadgeView`（Badge 全字段）、`BadgeWallItem`（BadgeView + `earned: boolean` + `grantedAt: string | null`）、`BadgeWallResponse { items: BadgeWallItem[] }`、`AdminBadgeView`（BadgeView + `grantCount: number`）、`OpenBadgeGrantResponse { granted: boolean; duplicate: boolean; badgeKey: string; grantedAt: string }`
- 权限表（:623-646）按 AdminOAuthAppsPage 同款模式为勋章管理页加权限项（requireAdmin 级）

## 五、后端设计

### 5.1 发放服务 apps/api/src/services/badges.ts（新建）

- `grantBadge(opts: { badgeId?, badgeKey?, userId, source, actorType?, actorId?, requestId?, outcome 判定内部做 }, tx = prisma)`：
  1. 查 badge（by id 或 key），不存在 → 404 `BADGE_NOT_FOUND`；`enabled=false` → 400 `BADGE_DISABLED`
  2. `$transaction`：先写 BadgeGrantLog（outcome 先按 GRANTED），再 create UserBadge；UserBadge P2002 → 事务内改记 DUPLICATE 并返回 `{ granted:false, duplicate:true, grantedAt: 既有记录时间 }`；外部通道 requestId 撞 `@@unique([actorId,requestId])` P2002 → 直接查既有记录返回 DUPLICATE（幂等回放）
  3. 返回 `{ granted, duplicate, grantedAt }`
  - 实现注意：SQLite 事务内 P2002 后事务仍可继续（Prisma 交互式事务），采用「先查 UserBadge 是否存在 → 存在即 DUPLICATE；不存在 create 兜底 P2002」两段式，避免依赖事务内异常恢复
- `grantRegisterBadges(userId, log)`：查 `enabled && conditionType='REGISTER'` 全部勋章逐个 grantBadge(source AUTO_REGISTER, actorType SYSTEM)；整体 try/catch 吞错只 log.error，**绝不阻断注册**

### 5.2 注册钩子 apps/api/src/routes/auth.ts

在 createUserWithUid 成功后、issueToken（:219-221）前插入 `await grantRegisterBadges(user.id, request.log)`。

### 5.3 用户端路由 apps/api/src/routes/badges.ts（新建，app.ts 注册）

| 方法/路径 | 鉴权 | 说明 |
|-----------|------|------|
| GET /api/me/badges | authenticate | 全部启用勋章 + 我的获得状态（含未获得），按 sortOrder,createdAt 排序 → BadgeWallResponse |
| GET /api/users/:uid/badges | 公开 | 该用户**仅已获得**勋章（earned=true, grantedAt），封号用户返回空列表（与现有空间页口径一致，实现时核对 SpacePage 对封号的处理并保持一致） |

详情弹窗数据全部来自列表项，无需单独详情接口。

### 5.4 管理端路由 apps/api/src/routes/admin/badges.ts（新建，requireAdmin + recordAudit）

| 方法/路径 | 说明 |
|-----------|------|
| GET /api/admin/badges | 全量（含禁用）+ grantCount（_count.grants） |
| POST /api/admin/badges | 创建，key 冲突 → 400 `BADGE_KEY_EXISTS` |
| PATCH /api/admin/badges/:id | 更新（不可改 key） |
| DELETE /api/admin/badges/:id | 删除（级联清理，审计留痕） |
| GET /api/admin/badges/:id/grants | 获得记录列表（uid/nickname/source/actor/时间，分页 pageQuery） |
| POST /api/admin/badges/:id/grant | 手动发放 `{uid}`，用户不存在 404，幂等（重复 → duplicate） |
| DELETE /api/admin/badges/:id/grants/:userId | 撤销指定用户该勋章（删 UserBadge，写审计；不删历史 GrantLog） |

oauth-apps 管理路由/页面增加 badgeGrantEnabled 开关字段（沿用现有 PATCH 模式）。

### 5.5 外部发放路由 apps/api/src/routes/open-badges.ts（新建）

`POST /api/open/badges/grant`，无 Cookie 鉴权，逻辑：

1. **双通道鉴权**：
   - 通道 A（应用凭证）：头部 `X-Client-Id` + `X-Client-Secret` → `verifyClient`；body 必须带 `uid`，按 uid 查目标用户
   - 通道 B（用户令牌）：`Authorization: Bearer <access_token>` → `resolveAccessToken`；目标用户 = token 用户，body 若带 uid 且与 token 用户不一致 → 403 `UID_MISMATCH`
   - 两者都缺/都错 → 401 `INVALID_CLIENT` / `INVALID_TOKEN`
2. **权限校验**：应用 `badgeGrantEnabled=false` → 403 `BADGE_GRANT_FORBIDDEN`；应用禁用/用户封号 → 403（resolveAccessToken 已含部分校验，通道 A 需自查目标用户封禁状态）
3. **勋章约束**：badgeKey 查勋章，必须 `enabled && conditionType='EXTERNAL'`（防止外部滥发注册类勋章）→ 否则 400 `BADGE_NOT_GRANTABLE`
4. **限流**：`enforceRateLimit({ key: 'badge-grant:app:'+app.id, limit: 60, windowMs: 60_000, code: 'GRANT_RATE_LIMIT', message: '发放请求过于频繁，请稍后再试' })`
5. **防重**：requestId 必填（schema 校验）；grantBadge(source EXTERNAL, actorType OAUTH_APP, actorId app.id, requestId)
6. 响应 200 `OpenBadgeGrantResponse`；重复请求（同 requestId 或已有勋章）返回 `granted:false, duplicate:true`（幂等成功语义，不报错）

错误码汇总：400 VALIDATION_ERROR / BADGE_NOT_GRANTABLE / BADGE_DISABLED；401 INVALID_CLIENT / INVALID_TOKEN；403 BADGE_GRANT_FORBIDDEN / UID_MISMATCH / 封号；404 USER_NOT_FOUND / BADGE_NOT_FOUND；429 GRANT_RATE_LIMIT。

## 六、前端设计（apps/web）

### 6.1 共用组件

- `components/BadgeWall.tsx`：props `{ items: BadgeWallItem[], showUnearned: boolean, loading?, emptyText? }`。响应式网格 `grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5`；卡片 rounded-2xl border-white/8：icon（http 前缀渲染 img，否则 emoji 文本）、名称、已获得→彩色+获取时间（formatDateTime）、未获得→灰度 opacity-50 + 锁标（lucide Lock）；点击开详情弹窗。空态 EmptyState。
- `components/BadgeDetailModal.tsx`：复用 Modal，大图标 + 名称 + 描述 + 条件类型 Badge 标签 + 已获得时间 / 未获得获取方式说明。

### 6.2 页面接入

- MePage.tsx：ModuleKey 增 `BADGES`，tab「勋章墙」（lucide Award 图标），visited 保活模式一致；进入时 GET /api/me/badges，`showUnearned=true`；失败 toast.error + 重试按钮。
- SpacePage.tsx：tabs 增 `badges`，GET /api/users/:uid/badges，仅已获得（showUnearned=false），空态「还没有勋章」。

### 6.3 后台

- `pages/admin/AdminBadgesPage.tsx`（新建，lazy）：表格（图标/名称/key/条件类型/启用/发放数/操作），创建/编辑 Modal 表单（zod 校验错误 inline + toast），删除 ConfirmDialog（提示级联清除），「发放」Modal（输入 uid），「记录」Modal（分页列表 + 撤销按钮 ConfirmDialog）。参照 AdminOAuthAppsPage 的表格与表单模式。
- App.tsx 增 `/admin/badges` lazy 路由；AdminLayout.tsx 导航加「勋章管理」（Award 图标，permission 同 OAuth 应用管理级）。
- AdminOAuthAppsPage.tsx：应用编辑表单加「允许发放勋章」开关（badgeGrantEnabled）。

## 七、接口文档（交付物即本节，随实现同步核对）

用户端/管理端见 §5.3/§5.4 表格。外部接口完整示例：

```
POST /api/open/badges/grant
# 通道 A：应用凭证
X-Client-Id: <client_id>
X-Client-Secret: <client_secret>
Content-Type: application/json
{ "badgeKey": "event-2026", "requestId": "evt-8f3a01c2", "uid": 10001 }

# 通道 B：用户令牌
Authorization: Bearer <access_token>
{ "badgeKey": "event-2026", "requestId": "evt-8f3a01c2" }

# 200 响应（首次）
{ "granted": true, "duplicate": false, "badgeKey": "event-2026", "grantedAt": "2026-11-28T12:00:00.000Z" }
# 200 响应（重放/已有）
{ "granted": false, "duplicate": true, "badgeKey": "event-2026", "grantedAt": "<首次时间>" }
```

## 八、开发优先级与实施步骤

| 步骤 | 内容 | 依赖 |
|------|------|------|
| P1 | schema 三模型 + OAuthApp 字段 + 迁移与 welcome 种子；shared 契约段 | — |
| P2 | services/badges.ts 发放服务 + 注册钩子 + 专项测试（发放幂等/注册不被阻断） | P1 |
| P3 | 用户端路由 + BadgeWall/BadgeDetailModal + MePage/SpacePage tab + web 组件测试 | P2 |
| P4 | 管理端路由 + AdminBadgesPage + 导航/权限 + OAuth 应用开关 | P2 |
| P5 | 外部发放路由（双通道/限流/防重）+ 外部接口测试 | P2、P4(开关) |
| P6 | 全量验证：typecheck + api/web 测试 + build + 浏览器手动走查 | 全部 |

P3 与 P4 可并行。每步完成即跑对应测试，不积压。

## 九、功能测试点

**API（test/badges.test.ts、test/open-badges.test.ts，参照 oauth.test.ts 模式）**
1. 注册成功自动获得 welcome 勋章；重复触发不产生重复记录（幂等）
2. 禁用的 REGISTER 勋章不发放；发放服务抛错时注册仍成功
3. GET /api/me/badges 含未获得项；GET /api/users/:uid/badges 仅已获得且含 grantedAt
4. 管理 CRUD：key 冲突 400、update 不可改 key、删除级联清理 UserBadge、审计写入
5. 手动发放：uid 不存在 404、重复发放 duplicate、撤销后墙不再显示
6. 外部通道 A：正确凭证+uid 成功；错误 secret 401；badgeGrantEnabled=false 403；REGISTER 类勋章 400；uid 不存在 404
7. 外部通道 B：Bearer token 给自己发成功；带他人 uid 403；过期/无效 token 401
8. 防重：同 requestId 重放 → duplicate 且 GrantLog 不增；不同 requestId 同勋章 → duplicate（UserBadge 唯一）
9. 限流：同应用超 60 次/分 → 429
10. 并发：Promise.all 双发同勋章仅一条 UserBadge

**Web（BadgeWall.test.tsx）**
11. 已获得卡片显示获取时间；未获得灰态+锁；showUnearned=false 不渲染未获得
12. 点击卡片打开详情弹窗，展示描述与条件标签

**手动走查**：注册新号→勋章墙出现「欢迎加入」；后台建 EXTERNAL 勋章→curl 双通道发放→墙面即时可见；后台撤销→消失。

## 十、假设与决策记录

- 外部鉴权双通道、触发仅注册+外部/手动、页面双 tab —— 用户已确认
- 勋章图标用单字段 icon（emoji 或 URL），不做上传管道（现有头像/画廊上传可后续复用，不在本期）
- 外部只能发 EXTERNAL 类勋章；应用需后台显式开启 badgeGrantEnabled（默认关）
- requestId 外部必填、按应用维度唯一；UserBadge 组合唯一兜底幂等
- 删除勋章级联删获得记录与日志，管理员操作靠 AdminAuditLog 留痕
- 不做勋章等级/稀有度/积分，不做统计类自动条件（留扩展：conditionType 字符串可增枚举）
- 注册钩子同步 await 但吞错，不引入队列/事件总线（与项目现有复杂度匹配）