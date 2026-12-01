# QQ 机器人独立后台页面 + 粉丝群上新推送

## Summary
1. 将 QQ 机器人配置从「系统设置」拆出为独立后台页面 `/admin/qq-bot`（后端路由同步拆出，API 进程内运行方式不变）。
2. 新增「粉丝群推送」：新粉丝群（Group CREATE）、新站点收录（Site CREATE）审核通过后，立即推送到后台勾选的粉丝群（`BotBoundGroup.fanPushEnabled`）。消息带**群号、二维码图片、加群链接、空间站页面链接**；站点推送带站点链接与空间站页面链接。画廊作品不推送（用户已确认）。
3. 群事件通道改用 **WebSocket**（用户已确认）：API 进程内长连接实时接收 GROUP_ADD_ROBOT / GROUP_AT_MESSAGE_CREATE / GROUP_DEL_ROBOT，自动捕获群 openid，无需在开放平台配置回调地址；首次捕获时被动回复「本群已接入」确认（不占主动消息额度）。官方无"列出所有已加群"接口（WS 也不能补历史），已加入的群需 @一次机器人或后台手动录入兜底。webhook 路由保留为备选通道，与 WS 共用事件处理逻辑。

## Current State Analysis
- 机器人代码：`apps/api/src/services/qq-bot/`（client.ts / settings.ts / notify.ts / scheduler.ts），webhook 在 `apps/api/src/routes/qq-bot-webhook.ts`（已自动捕获群 openid 到 `BotBoundGroup` 表，schema.prisma L389-396）。
- `broadcastQQBotMessage`（client.ts L276-297）只发 settings 里单个 groupOpenId + channelId —— 管理提醒目标，保持不动。
- 配置存 `SystemSetting` key=`'qq-bot'`；6 个管理端点混在 `apps/api/src/routes/admin/settings.ts` L221-324；前端 QQBotSettingsCard 混在 `apps/web/src/pages/admin/AdminSettingsPage.tsx` 约 L1180-1630。
- 上新落库点：`apps/api/src/routes/admin/review.ts` `approveOne`（L58-121，单条与批量共用，事务内返回 targetId）。管理员直传画廊不推（不在范围）。
- 现成推送模式：notify.ts 的 fire-and-forget（`notifySubmissionInBackground`），失败仅记日志。
- 前台路由：`/groups/:id` 有详情页，Site 无详情页（列表 `/sites`）。env 无站点公网 URL 配置。
- 部署：单进程 pm2 `spaceport-api`，node-cron 进程内调度，不变。

## Proposed Changes

### 1. 数据模型（apps/api/prisma/schema.prisma）
- `BotBoundGroup` 增加 `fanPushEnabled Boolean @default(false)`（是否作为粉丝推送目标）。
- 迁移：`npx prisma migrate dev --name add_bot_bound_group_fan_push`（在 apps/api 下）。

### 2. shared（packages/shared/src/index.ts L1179-1233）
- `QQBotNotifySettings` 增加 `newGroup: boolean`、`newSite: boolean`；`QQ_BOT_DEFAULT_NOTIFY` 补 `newGroup: true, newSite: true`。
- `QQBotSettings` 增加 `siteBaseUrl: string`（站点公网地址，用于推送里的详情链接；空串表示不带链接）。
- `qqBotSettingsSchema`：notify 对象补两个 boolean（带 default 兼容旧数据）；`siteBaseUrl: z.union([z.literal(''), z.string().trim().url('站点地址需为完整 URL，如 https://example.com')]).default('')`。
- `QQBotTestType` 增加 `'newGroup' | 'newSite'`。

### 3. 设置服务（apps/api/src/services/qq-bot/settings.ts）
- `StoredQQBotSettings` 增加 `siteBaseUrl: string`（默认 ''）。
- `normalizeNotify` 补 `newGroup: raw.newGroup !== false`、`newSite: raw.newSite !== false`（旧数据缺省视为开，与现有字段一致）。
- `parseStoredSettings` / `emptySettings` / `saveStoredQQBotSettings` 脱敏输出同步补 siteBaseUrl。

### 4. client.ts 扩展：群富媒体（二维码图片）发送
QQ 官方群机器人发图流程：先 `POST /v2/groups/{group_openid}/files` 上传素材拿 `file_info`（素材按群隔离，每群各传一次），再 `POST /v2/groups/{openid}/messages` 以 `msg_type: 7` + `media: { file_info }` 发送（可附 content 文本）。新增：
- `uploadQQBotGroupImage(groupOpenId, source: { url: string } | { fileData: string }): Promise<{ ok: boolean; fileInfo?: string; error?: string }>`：body `{ file_type: 1, url 或 file_data(base64), srv_send_msg: false }`，取返回 `file_info`。
- `sendQQBotGroupRichMessage(groupOpenId, content, fileInfo): Promise<QQBotSendResult>`：`{ content, msg_type: 7, media: { file_info: fileInfo }, msg_seq: 1 }`。
- 现有 `sendQQBotGroupMessage`（纯文本）保留，作为富媒体失败时的降级通道。

### 4b. 新粉丝推送服务（新文件 apps/api/src/services/qq-bot/fan-push.ts）
- `broadcastQQBotFanMessage(content: string, image?: FanPushImage): Promise<QQBotBroadcastResult>`：
  - `FanPushImage = { kind: 'local', filePath: string } | { kind: 'url', url: string }`（由 notify 层解析好）；
  - 读 settings，未配置 appId/appSecret 返回错误；
  - `prisma.botBoundGroup.findMany({ where: { fanPushEnabled: true } })`，无目标返回错误「请先在群列表勾选粉丝推送群」；
  - 逐群：有 image 时先 upload（local → readFile 转 base64 fileData；url → 直传）再 `sendQQBotGroupRichMessage(content, fileInfo)`；上传或富媒体发送失败则**降级为纯文本** `sendQQBotGroupMessage(content)`（保证群号/链接文字信息仍送达）；无 image 直接文本；
  - `Promise.all`，任一成功即 ok，返回 sent 标签与首个错误（结构与 broadcastQQBotMessage 一致）。
- 图片解析辅助 `resolveGroupQrcodeImage(qrcodeUrl, siteBaseUrl): FanPushImage | null`（放 fan-push.ts 或 notify.ts）：
  - `/uploads/...` 相对路径 → 本地文件 `apps/api/public/uploads/...`（与 app.ts L48-49 静态目录一致），文件不存在返回 null；
  - `http(s)://` 绝对地址 → url 直传；
  - 其他相对路径且配置了 siteBaseUrl → 拼接为绝对 url；否则 null（跳过图片，仅文本）。
- client.ts 保持不依赖 prisma，粉丝目标查询放在本文件。

### 4c. WebSocket 客户端（新文件 apps/api/src/services/qq-bot/ws-client.ts）
- 依赖：apps/api 增加 `ws`（dependencies）与 `@types/ws`（devDependencies）。
- 事件处理复用：把 `qq-bot-webhook.ts` 的 `handleQQBotEvent`（L69-105）抽到新文件 `apps/api/src/services/qq-bot/events.ts`，webhook 路由与 WS 客户端共用（upsert 幂等，双通道不冲突）。
- 连接流程（官方 api-v2 WebSocket 协议）：
  1. `GET https://api.bot.qq.com/gateway` 取 wss 地址（client.ts 导出 `getQQBotAccessToken()` 复用现有 token 缓存）；
  2. 连接后收 op 10 Hello，按 `heartbeat_interval` 起心跳（op 1，d=最近事件 seq，无事件为 null），收 op 11 ACK；
  3. 发 op 2 Identify：`{ token: "QQBot {access_token}", intents: 1 << 25 (GROUP_AND_C2C_EVENT), shard: [0, 1] }`；
  4. op 0 Dispatch：READY 记日志；群事件交 `events.ts` 处理；记录 seq；
  5. op 7 Reconnect / op 9 Invalid Session / 连接断开：关闭后重连（op 9 先 `invalidateQQBotTokenCache`），指数退避 1s→30s 上限，重连重新走 gateway+identify（不做 resume）。
- 被动回复：`GROUP_AT_MESSAGE_CREATE` 且该群为**首次捕获**（upsert 前不存在）时，调 client.ts 新增 `sendQQBotGroupPassiveReply(groupOpenId, msgId, content)`：`POST /v2/groups/{openid}/messages`，`{ content, msg_type: 0, msg_id: 事件 d.id, msg_seq: 1 }`；文案「本群已接入 Chilichill 上新推送候选列表，管理员可在后台勾选开启推送」。后续 @ 仅刷新 lastSeenAt 不回复（防刷屏）。回复失败仅记日志。
- 生命周期：导出 `startQQBotWS()` / `stopQQBotWS()` / `restartQQBotWS()`；仅当 settings.enabled 且 appId/appSecret 已配置才连接；设置保存后 restart；进程关闭 stop。模式与 scheduler.ts 一致（单实例部署）。

### 5. 推送文案与触发（apps/api/src/services/qq-bot/notify.ts）
新增（沿用现有 fire-and-forget 模式，检查 `settings.enabled` + 对应 notify 开关，失败仅记日志）：
- `buildNewGroupMessage(group, siteBaseUrl)`：
  ```
  新粉丝群上架：{name}
  平台：{platform}｜类型：{type}
  群号：{groupNumber}
  加群链接：{joinUrl}
  简介：{description 截断 60}
  空间站详情：{siteBaseUrl}/groups/{id}
  ```
  群号/加群链接/简介为空时省略对应行；siteBaseUrl 为空时省略空间站链接行。二维码图片随消息以富媒体发送（见 4/4b），文案末尾注明「扫码见图片」仅在图片可用时追加。
- `buildNewSiteMessage(site, siteBaseUrl)`：`新站点收录：{title}\n简介：{description 截断 60}\n站点链接：{url}\n空间站页面：{siteBaseUrl}/sites`（Site 无详情页，链接到列表页）。
- `buildNewGroupsBatchMessage(groups, siteBaseUrl)` / `buildNewSitesBatchMessage(sites, siteBaseUrl)`：`本次上新 {n} 个粉丝群：\n· {name}（群号 {groupNumber}）…`（最多列 10 条，超出加「等」；链接指向 `/groups`、`/sites` 列表页；批量为纯文本，不带二维码图）。
- `notifyNewGroupInBackground(group, log)`：解析 qrcodeUrl → FanPushImage，调 `broadcastQQBotFanMessage(content, image)`。
- `notifyNewSiteInBackground(site, log)`：纯文本推送。
- `notifyNewGroupsBatchInBackground(groups, log)` / `notifyNewSitesBatchInBackground(sites, log)`：批量审核聚合为一条纯文本消息（降低群主动消息频控消耗）。

### 6. 审核挂点（apps/api/src/routes/admin/review.ts）
- `approveOne` 返回值从 `string` 改为 `{ targetId: string; entityType: string; mode: string }`（事务提交后由调用方触发推送，不在事务内发通知）。
- 单条 approve 路由（L232-244）：approveOne 成功后，若 `mode === 'CREATE'` 且 entityType 为 GROUP/SITE，查 `prisma.group/site.findUnique` 取实体，fire-and-forget 调对应 notify；响应仍返回 targetId。
- 批量路由（L261-286）：循环里收集成功的 `{ id, targetId, entityType, mode }`；循环结束后按 entityType 分组，仅 CREATE 的 GROUP/SITE 各查实体列表，调批量聚合 notify（每类型一条消息）。`result.succeeded` 结构不变。
- UPDATE 投稿、驳回、画廊不触发。

### 7. 后端路由拆分
- 新文件 `apps/api/src/routes/admin/qq-bot.ts`：迁移 settings.ts L221-324 全部逻辑，路径改为：
  - `GET/PUT /api/admin/qq-bot`（PUT 校验放宽：enabled 时「管理目标(groupOpenId/channelId)至少一个」或「已有勾选的粉丝推送群」满足其一即可；保存后仍 `rescheduleQQBotDailyReport`）
  - `POST /api/admin/qq-bot/test`：type 增加 newGroup/newSite（用示例数据走 buildNewGroupMessage/buildNewSiteMessage + `broadcastQQBotFanMessage`，newGroup 示例含群号/加群链接，图片用示例 qrcodeUrl 可选；其余类型仍走管理广播）
  - `GET /api/admin/qq-bot/guilds`、`GET /api/admin/qq-bot/guilds/:guildId/channels`
  - `GET /api/admin/qq-bot/groups`：返回项增加 `fanPushEnabled`
  - 新增 `PATCH /api/admin/qq-bot/groups/:groupOpenId`：body `{ fanPushEnabled: boolean }`，更新勾选（不存在返回 404）
  - 新增 `POST /api/admin/qq-bot/groups`：body `{ groupOpenId: string(1-64), name?: string }`，手动录入兜底，upsert（source='MANUAL'，已存在则仅补 name，不改 fanPushEnabled）
  - 新增 `DELETE /api/admin/qq-bot/groups/:groupOpenId`：删除失效/误录记录
  - 权限全部 `app.requireAdmin`（与原一致）
- `apps/api/src/routes/admin/settings.ts`：删除 qq-bot 区块与相关 import。
- `apps/api/src/app.ts`：注册 `adminQQBotRoutes(app)`（L137 adminSettingsRoutes 附近）；启动时 `startQQBotWS()`（try/catch 不阻塞启动，与日报调度同段 L142-148），`onClose` 钩子加 `stopQQBotWS`。
- `PUT /api/admin/qq-bot` 保存成功后调 `restartQQBotWS()`（appId/secret/enabled 可能变化）。
- `apps/api/src/routes/qq-bot-webhook.ts`：`handleQQBotEvent` 改为从 `services/qq-bot/events.ts` 导入，验签/op12/op13 逻辑不动（保留为备选通道）。

### 8. 前端
- 新页面 `apps/web/src/pages/admin/AdminQQBotPage.tsx`：整体迁移 AdminSettingsPage.tsx 中 QQBotSettingsCard 及其接口/常量（QQBotForm、EMPTY_QQ_BOT、QQBotBoundGroupItem、Guild/Channel 相关），API 路径改为 `/api/admin/qq-bot*`。页面分区：
  1. 基础配置：AppID / AppSecret（__KEEP__ 语义不变）/ 启用开关 / 站点地址 siteBaseUrl（提示：用于推送中的空间站页面链接与相对路径二维码补全，如 https://example.com）；
  2. 管理提醒：群 OpenID（捕获群下拉+手填）、频道两级选择、notify.submission/report/dailyReport 开关、日报时间、测试推送（类型含 newGroup/newSite）；
  3. 粉丝群推送（新）：notify.newGroup/newSite 开关；捕获群表格（群名/OpenID/来源/最近活跃 + 「粉丝推送」勾选即 PATCH，删除按钮）；手动录入表单（OpenID+可选群名）；刷新按钮；指引文案：「机器人通过 WebSocket 实时接入，无需配置回调地址。把机器人拉进群、或在群里@机器人即可自动识别群 OpenID（首次识别机器人会在群里回复确认）；此前已加入的群需 @一次机器人或在下方手动录入」。
- `apps/web/src/pages/admin/AdminSettingsPage.tsx`：删除 QQBot 区块及仅其使用的状态/接口/常量/import。
- `apps/web/src/App.tsx`：L35 附近加 `const AdminQQBotPage = lazy(...)`；L117 附近加 `<Route path="qq-bot" element={<AdminQQBotPage />} />`。
- `apps/web/src/pages/admin/AdminLayout.tsx`：「成员与系统」组（L58-63）加 `{ to: '/admin/qq-bot', label: 'QQ 机器人', icon: Bot, permission: PERMISSIONS.SYSTEM_MANAGE }`（lucide `Bot` 图标）。

### 9. 测试（apps/api/test/）
- 更新 `qq-bot.test.ts`、`qq-bot-notify.test.ts`、`qq-bot-webhook.test.ts` 中旧路径 `/api/admin/settings/qq-bot*` → `/api/admin/qq-bot*`；webhook 测试改用共享 events.ts 后行为不变。
- WS 相关用例（vi.mock('ws') 模拟 socket）：未启用/未配置不连接；Identify 报文 token/intents 正确；群事件入库、首次捕获触发被动回复（带 msg_id）、重复 @ 不回复；op 9 清 token 缓存并重连。
- 新增用例：notify 新开关缺省兼容；buildNewGroup/NewSite/Batch 文案（群号/加群链接/空间站链接齐全，空字段省略行）；resolveGroupQrcodeImage 三种来源（本地 uploads / 绝对 URL / 相对+siteBaseUrl）与不可用返回 null；粉丝推送仅发 fanPushEnabled 群、富媒体失败降级文本、与管理广播互不影响；PATCH 勾选 / POST 手动录入 / DELETE；批量审核聚合推送、UPDATE 不推送。

## Assumptions & Decisions
- 机器人仍运行在 API 进程内（用户选择「独立后台页面」而非独立进程）。
- 管理提醒（投稿/举报/日报）目标与文案完全不变；粉丝推送是独立通道、独立目标集合。
- 上新范围 = GROUP CREATE + SITE CREATE（审核通过时）；画廊、UPDATE、管理员直传不推。
- 批量审核每类型聚合一条消息；单条审核即时单条消息。
- 群 openid 获取 = WebSocket 实时事件捕获为主 + 后台手动录入兜底；官方无列出全部群的 API，WS 无法补历史已加群（需 @一次触发事件）。
- 平台侧事件订阅 webhook 与 WS 二选一；本方案主推 WS（不在开放平台配置回调地址即走 WS），webhook 代码保留兼容。
- WS 断线自动重连（指数退避），进程内单连接，与现有单实例部署一致。
- 风险：QQ 官方群主动消息有频控（非白名单机器人每群每月约 4 条主动消息），推送为 best-effort，失败记日志不重试；如需高频推送需向官方申请白名单。此限制在页面指引中提示。
- 二维码图片走官方富媒体接口（files 上传 + msg_type 7），素材按群隔离、有有效期，每次推送即时上传；富媒体任一环节失败自动降级纯文本，群号/加群链接/空间站链接仍可达。
- 单条上新推送 = 每群 1 条富媒体消息（文本+图合一），不拆成两条，节省频控额度。
- 旧 API 路径直接移除（前后端同仓库同步改，无外部调用方）。

## Verification
1. `apps/api`：`npx prisma migrate dev` 生成迁移；`npm run typecheck -w apps/api`；`npm test -w apps/api`（vitest）。
2. `apps/web`：typecheck/build 通过；本地起服务验证 `/admin/qq-bot` 页面（配置保存、群勾选、手动录入、测试推送 newGroup/newSite）、系统设置页不再出现 QQ 区块、导航入口权限正确。
3. 手动链路验证：提交一个 GROUP/SITE CREATE 投稿 → 审核通过 → 日志出现粉丝推送记录（无真实群时验证错误日志与开关 gating）；批量通过多条 → 聚合一条消息。
4. WS 验证：配置真实 appId/secret 并启用后启动 API，日志确认 gateway/READY；把机器人拉进测试群或群内@机器人 → 群列表出现该群且机器人回复确认 → 勾选粉丝推送 → 审核通过一条新群投稿 → 群内收到含群号/二维码/加群链接/空间站链接的推送。