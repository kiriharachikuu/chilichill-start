# 勋章墙模块接口文档

> 适用版本：badge_wall 迁移（20261128160013）及之后
> 后端实现：`apps/api/src/routes/badges.ts`、`apps/api/src/routes/admin/badges.ts`、`apps/api/src/routes/open-badges.ts`
> 共享契约：`packages/shared/src/index.ts`（勋章段）

---

## 1. 通用约定

### 1.1 Base URL

| 环境 | 地址 |
| --- | --- |
| 本地开发 | `http://localhost:3001` |
| 生产 | 站点 API 域名 |

所有接口路径以 `/api` 开头，请求与响应均为 JSON（`204` 无响应体）。

### 1.2 错误响应格式

所有非 2xx 响应统一为：

```json
{
  "error": {
    "code": "BADGE_NOT_FOUND",
    "message": "勋章不存在",
    "retryAfterSeconds": 42
  }
}
```

- `code`：机器可读错误码，客户端应以此做分支判断
- `message`：中文提示，可直接展示给用户
- `retryAfterSeconds`：仅限流类错误（429）返回，建议重试等待秒数

请求体参数校验失败统一返回 `400 VALIDATION_ERROR`，`message` 为具体校验失败原因（多条以「；」拼接）。

### 1.3 鉴权方式

| 通道 | 适用接口 | 凭证 |
| --- | --- | --- |
| 登录态 | 用户端 `/api/me/*`、管理端 `/api/admin/*` | Cookie `spaceport_token`（JWT，登录接口下发） |
| 应用凭证 | 外部发放接口通道 A | 请求头 `X-Client-Id` + `X-Client-Secret` |
| 用户令牌 | 外部发放接口通道 B | 请求头 `Authorization: Bearer <access_token>`（OAuth2 授权码流程签发） |

管理端接口额外要求账号角色为 `ADMIN`：未登录 `401 UNAUTHORIZED`，非管理员 `403 FORBIDDEN`。封禁账号访问登录态接口返回 `403 ACCOUNT_BANNED`。

### 1.4 时间与标识

- 所有时间字段为 ISO 8601 UTC 字符串（如 `2026-11-28T08:00:00.000Z`）
- `uid` 为对外公开的用户数字编号（注册自 100001 起递增）；`userId` 为内部 cuid，仅管理端使用
- `badgeKey` 为勋章对外唯一标识，正则 `^[a-z0-9][a-z0-9_-]{1,49}$`，创建后不可修改

---

## 2. 数据契约

### 2.1 枚举

| 枚举 | 取值 | 说明 |
| --- | --- | --- |
| `conditionType` 获取条件 | `REGISTER` / `EXTERNAL` | 注册自动发放 / 外部接口发放 |
| `source` 发放来源 | `AUTO_REGISTER` / `EXTERNAL` / `ADMIN` | 注册自动 / 外部接口 / 管理员手动 |
| `actorType` 发放主体 | `SYSTEM` / `OAUTH_APP` / `ADMIN` | 系统 / 接入应用 / 管理员 |

### 2.2 BadgeView（勋章基础信息）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 勋章内部 ID |
| `key` | string | 勋章唯一标识 |
| `name` | string | 名称（1-30 字符） |
| `description` | string | 描述（≤200 字符，默认空串） |
| `icon` | string | emoji 或 http(s) 图片 URL（≤500 字符，默认 🏅） |
| `conditionType` | enum | 获取条件类型 |
| `sortOrder` | number | 展示排序，越小越靠前（0-10000） |

### 2.3 BadgeWallItem（勋章墙条目）

`BadgeView` 全部字段，另加：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `earned` | boolean | 当前用户是否已获得 |
| `earnedAt` | string \| null | 获得时间；未获得为 `null` |

### 2.4 AdminBadgeView（管理端勋章视图）

`BadgeView` 全部字段，另加：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `enabled` | boolean | 是否启用（禁用后所有勋章墙不可见，外部接口不可发放） |
| `createdAt` / `updatedAt` | string | 创建 / 更新时间 |
| `grantCount` | number | 当前获得人数 |

---

## 3. 用户端接口

### 3.1 我的勋章墙

```
GET /api/me/badges
```

- **鉴权**：登录态
- **语义**：返回全部**启用中**勋章（含未获得），按 `sortOrder`、`createdAt` 升序，供「我的」页勋章墙渲染

**响应 `200`**：

```json
{
  "items": [
    {
      "id": "badge-welcome",
      "key": "welcome",
      "name": "欢迎加入",
      "description": "注册成为空间站的一员",
      "icon": "🎉",
      "conditionType": "REGISTER",
      "sortOrder": 0,
      "earned": true,
      "earnedAt": "2026-11-28T08:00:00.000Z"
    }
  ],
  "earnedCount": 1
}
```

**错误**：`401 UNAUTHORIZED`

### 3.2 公开用户勋章墙

```
GET /api/users/uid/:uid/badges
```

- **鉴权**：无（公开）
- **路径参数**：`uid` — 用户对外数字编号，须为正整数
- **语义**：仅返回该用户**已获得**且勋章**启用中**的条目（`earned` 恒为 `true`），按获得时间升序；封禁账号返回空列表；不存在/已注销账号返回 404。供个人空间「勋章」tab 渲染

**响应 `200`**：结构同 3.1（`items` 内不含未获得条目）。

**错误**：

| 状态码 | code | 场景 |
| --- | --- | --- |
| 400 | `INVALID_UID` | uid 非正整数 |
| 404 | `NOT_FOUND` | 用户不存在或已注销 |

---

## 4. 管理端接口

以下接口均要求 **ADMIN 角色**，全部写操作记录审计日志（后台「操作日志」可查）。通用错误：`401 UNAUTHORIZED`、`403 FORBIDDEN`、`400 VALIDATION_ERROR`。

### 4.1 勋章列表

```
GET /api/admin/badges
```

返回全部勋章（**含禁用**），按 `sortOrder`、`createdAt` 升序。

**响应 `200`**：`{ "items": AdminBadgeView[] }`

### 4.2 创建勋章

```
POST /api/admin/badges
```

**请求体**：

| 字段 | 必填 | 约束 |
| --- | --- | --- |
| `key` | 是 | `^[a-z0-9][a-z0-9_-]{1,49}$`，全局唯一 |
| `name` | 是 | 1-30 字符 |
| `description` | 否 | ≤200 字符，默认 `""` |
| `icon` | 否 | emoji 或 http(s) URL，≤500 字符，默认 `🏅` |
| `conditionType` | 是 | `REGISTER` / `EXTERNAL` |
| `enabled` | 否 | 默认 `true` |
| `sortOrder` | 否 | 整数 0-10000，默认 `0` |

**响应 `201`**：`{ "item": AdminBadgeView }`（`grantCount` 为 0）

**错误**：`400 BADGE_KEY_EXISTS`（key 已存在）

### 4.3 更新勋章

```
PATCH /api/admin/badges/:id
```

**请求体**：4.2 中除 `key` 外全部字段，均可选，只传需要修改的字段（`key` 创建后不可改）。

**响应 `200`**：`{ "item": AdminBadgeView }`

**错误**：`404 BADGE_NOT_FOUND`

> 禁用勋章（`enabled: false`）立即从所有勋章墙隐藏，且外部接口不可发放；已有获得记录保留，重新启用后恢复展示。

### 4.4 删除勋章

```
DELETE /api/admin/badges/:id
```

**响应 `204`**：无响应体。用户获得记录（UserBadge）与发放日志（BadgeGrantLog）**级联删除**，操作不可恢复。

**错误**：`404 BADGE_NOT_FOUND`

### 4.5 获得记录列表

```
GET /api/admin/badges/:id/grants?page=1&pageSize=20
```

| 查询参数 | 默认 | 上限 |
| --- | --- | --- |
| `page` | 1 | — |
| `pageSize` | 20 | 100 |

按获得时间倒序分页。

**响应 `200`**：

```json
{
  "items": [
    {
      "userId": "clx…",
      "uid": 100001,
      "nickname": "站长",
      "source": "ADMIN",
      "actorType": "ADMIN",
      "actorId": "clx…",
      "createdAt": "2026-11-28T08:00:00.000Z"
    }
  ],
  "total": 1,
  "page": 1,
  "pageSize": 20
}
```

`actorId` 含义随 `actorType`：`SYSTEM` 为 `system`、`OAUTH_APP` 为应用内部 ID、`ADMIN` 为操作管理员用户 ID。

**错误**：`404 BADGE_NOT_FOUND`

### 4.6 手动发放

```
POST /api/admin/badges/:id/grant
```

**请求体**：`{ "uid": 100001 }`（正整数）

**语义**：按 uid 给指定用户发放该勋章，来源记 `ADMIN`。**幂等**：用户已拥有时不报错，返回 `duplicate: true`。

**响应 `200`**：

```json
{ "granted": true, "duplicate": false, "grantedAt": "2026-11-28T08:00:00.000Z" }
```

| 字段 | 说明 |
| --- | --- |
| `granted` | 本次是否新发放 |
| `duplicate` | 是否重复（已拥有） |
| `grantedAt` | 首次获得时间（重复时为原时间） |

**错误**：`404 USER_NOT_FOUND`、`404 BADGE_NOT_FOUND`、`400 BADGE_DISABLED`（勋章已禁用）

### 4.7 撤销勋章

```
DELETE /api/admin/badges/:id/grants/:userId
```

- **路径参数**：`userId` 为内部用户 ID（从 4.5 获得记录中取）
- **语义**：删除该用户的这枚勋章；历史发放日志（BadgeGrantLog）**保留**用于审计

**响应 `204`**：无响应体。

**错误**：`404 NOT_FOUND`（该用户未获得此勋章）

---

## 5. 外部发放接口（接入应用）

### 5.1 发放勋章

```
POST /api/open/badges/grant
```

供接入「空间站通行证」的外部网站服务端调用，为指定用户发放勋章。

**前置条件**：

1. 应用已在后台「接入应用」创建，状态 `ACTIVE`
2. 应用已勾选**勋章发放权限**（`badgeGrantEnabled`），否则 `403 BADGE_GRANT_FORBIDDEN`
3. 目标勋章存在、启用中且 `conditionType = EXTERNAL`（注册类勋章只能由系统自动发放）

#### 鉴权通道

**通道 A — 应用凭证**（服务端对服务端，可给任意用户发放）：

```
X-Client-Id: <clientId>
X-Client-Secret: <clientSecret>
```

body 中 `uid` **必填**，指定目标用户；接口自行校验目标用户存在且未封禁。

**通道 B — 用户令牌**（只能给令牌本人发放）：

```
Authorization: Bearer <access_token>
```

body 中 `uid` 可省略；若携带则必须与令牌用户 uid 一致，否则 `403 UID_MISMATCH`。

两组凭证同时携带时优先走通道 A。

#### 请求体

| 字段 | 必填 | 约束 |
| --- | --- | --- |
| `badgeKey` | 是 | 目标勋章 key，`^[a-z0-9][a-z0-9_-]{1,49}$` |
| `requestId` | 是 | 调用方生成的请求唯一标识，`^[A-Za-z0-9_-]{8,64}$`，**按应用维度唯一** |
| `uid` | 通道 A 必填 | 正整数 |

#### 幂等与防重

- 同一应用同一 `requestId` 重放：返回首次发放结果，`duplicate: true`，`grantedAt` 为首次获得时间
- 换新 `requestId` 给已拥有该勋章的用户发放：同样返回 `duplicate: true` 的 **200 成功语义**，不产生重复数据
- 数据库层以 `UserBadge(badgeId, userId)` 与 `BadgeGrantLog(actorId, requestId)` 双唯一索引兜底并发

#### 限流

按**应用维度** 60 次 / 60 秒。超限返回 `429 GRANT_RATE_LIMIT`，附 `retryAfterSeconds`。

#### 响应 `200`

```json
{
  "granted": true,
  "duplicate": false,
  "badgeKey": "event-2026",
  "grantedAt": "2026-11-28T08:00:00.000Z"
}
```

#### 错误一览

| 状态码 | code | 场景 |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | body 字段缺失 / 格式非法 |
| 400 | `UID_REQUIRED` | 通道 A 未携带 uid |
| 400 | `BADGE_NOT_GRANTABLE` | 勋章已禁用或非 EXTERNAL 类 |
| 401 | `UNAUTHORIZED` | 未携带任何凭证 |
| 401 | `INVALID_CLIENT` | clientId / clientSecret 错误或应用已禁用 |
| 401 | `INVALID_TOKEN` | Bearer 令牌无效 / 过期 / 已撤销 |
| 403 | `BADGE_GRANT_FORBIDDEN` | 应用未开通勋章发放权限 |
| 403 | `UID_MISMATCH` | 通道 B 携带的 uid 与令牌用户不一致 |
| 403 | `USER_BANNED` | 通道 A 目标用户已封禁（通道 B 由令牌校验拦截） |
| 404 | `USER_NOT_FOUND` | 通道 A 目标 uid 不存在 |
| 404 | `BADGE_NOT_FOUND` | badgeKey 不存在 |
| 429 | `GRANT_RATE_LIMIT` | 超出应用维度限流 |

#### 调用示例

通道 A（curl）：

```bash
curl -X POST https://<api-host>/api/open/badges/grant \
  -H "Content-Type: application/json" \
  -H "X-Client-Id: spc_xxxxxxxx" \
  -H "X-Client-Secret: sps_xxxxxxxx" \
  -d '{"badgeKey":"event-2026","requestId":"evt-20261128-0001","uid":100001}'
```

通道 B（curl）：

```bash
curl -X POST https://<api-host>/api/open/badges/grant \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer spa_xxxxxxxx" \
  -d '{"badgeKey":"event-2026","requestId":"evt-20261128-0002"}'
```

**接入建议**：`requestId` 使用业务事件 ID（如 `活动ID-用户ID` 或订单号），天然防重；收到 `duplicate: true` 应视为成功；429 按 `retryAfterSeconds` 退避重试。

---

## 6. 自动发放说明（非接口）

- 用户**注册成功**后，系统自动发放全部启用中的 `REGISTER` 类勋章（内置「欢迎加入」`key=welcome`），来源 `AUTO_REGISTER`、主体 `SYSTEM`
- 自动发放失败只记服务端日志，**不阻断注册流程**
- 自动发放同样幂等：同一用户不会重复获得同一勋章
- **存量用户补发**：部署后在 `apps/api` 下运行 `npm run badges:backfill`，一次性给全部已注册用户补发所有启用中的注册类勋章；脚本幂等，可安全重复执行

---

## 7. 接口速查表

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/me/badges` | 登录态 | 我的勋章墙（含未获得） |
| GET | `/api/users/uid/:uid/badges` | 公开 | 用户公开勋章墙（仅已获得） |
| GET | `/api/admin/badges` | ADMIN | 勋章列表（含禁用） |
| POST | `/api/admin/badges` | ADMIN | 创建勋章 |
| PATCH | `/api/admin/badges/:id` | ADMIN | 更新勋章 |
| DELETE | `/api/admin/badges/:id` | ADMIN | 删除勋章（级联） |
| GET | `/api/admin/badges/:id/grants` | ADMIN | 获得记录（分页） |
| POST | `/api/admin/badges/:id/grant` | ADMIN | 按 uid 手动发放（幂等） |
| DELETE | `/api/admin/badges/:id/grants/:userId` | ADMIN | 撤销用户勋章 |
| POST | `/api/open/badges/grant` | 应用凭证 / Bearer | 外部发放（幂等 + 限流） |