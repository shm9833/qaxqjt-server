# qaxqjt 后端接口文档（v1）

> 适用版本：后端 `V2026.8.3`（`GET /v1/healthz` 可查）  
> 维护日期：2026-11-19  
> 代码基准：`server/src/routes/v1/index.js`、`server/src/routes/v1/ticket.js`  
> 本文档覆盖全部 307 条路由；请求/响应示例以关键流程为主，字段全集以 Prisma schema 与控制器为准。

---

## 1. 环境与地址

| 环境 | Base URL | 说明 |
| --- | --- | --- |
| 生产 | `https://api.qaxqjt.cn/v1` | nginx 反代到本机 `127.0.0.1:3001` |
| 本地 | `http://127.0.0.1:3001/v1` | `cd server && npm run dev` |

健康检查（**不使用**统一响应包裹）：

```http
GET /v1/healthz
```

```json
{ "ok": true, "service": "qaxqjt-api", "version": "V2026.8.3", "env": "production", "ts": 1763510000000 }
```

本地启动与自检：

```bash
cd server
npm run dev          # nodemon 热重载
npm run smoke        # 只读冒烟（8 项，FAIL 退出码 1）
```

---

## 2. 统一响应格式

所有 `/v1/**` 接口（`/healthz` 除外）统一返回：

**成功**

```json
{
  "ok": true,
  "data": {},
  "meta": { "page": 1, "pageSize": 20, "total": 135, "pageCount": 7, "skip": 0, "take": 20 },
  "_ts": 1763510000000,
  "_trace": "b3f1c2d4e5a6",
  "_ver": "V2026.8.3"
}
```

- `data`：业务数据，列表接口为数组。
- `meta`：仅分页接口返回；非分页接口为 `undefined`（JSON 中省略）。
- `_trace`：请求链路 ID，排障时提供给后端。
- 创建成功统一返回 **HTTP 201**，无内容返回 **204**。

**失败**

```json
{
  "ok": false,
  "error": { "code": "VALIDATION_ERROR", "message": "参数校验失败", "detail": [{ "field": "phone", "message": "手机号格式不正确" }] },
  "_ts": 1763510000000,
  "_trace": "b3f1c2d4e5a6",
  "_ver": "V2026.8.3"
}
```

- `error.detail` 仅在非生产环境返回。
- 前端请按 `error.code` 分支，不要依赖 message 文案。

---

## 3. 认证与权限

### 3.1 后台账号（管理员 / 运营 / 财务 / 演员）

```http
Authorization: Bearer <accessToken>
```

兼容两种兜底：查询串 `?access_token=<token>`、Cookie `x_a_t`。

| 项 | 值 |
| --- | --- |
| accessToken 有效期 | 30 分钟 |
| refreshToken 有效期 | 7 天（落库 `admin_session`） |
| 登录失败限制 | 同 IP 5 分钟 10 次失败即 429；同账号连续 5 次密码错误锁定 30 分钟 |
| 验证码 | 受系统设置开关控制；开启时登录必须带 `captchaId + captcha` |

**图形验证码**

```http
GET /v1/auth/captcha
```

```json
{ "ok": true, "data": { "id": "cap_xxx", "imageType": "svg+xml", "imageData": "<svg .../>" } }
```

**登录**

```http
POST /v1/auth/login
Content-Type: application/json

{ "username": "admin", "password": "******", "captchaId": "cap_xxx", "captcha": "A1B2" }
```

```json
{
  "ok": true,
  "data": {
    "accessToken": "eyJ...",
    "refreshToken": "eyJ...",
    "tokenType": "Bearer",
    "expiresInMin": 30,
    "user": { "id": "acc_xxx", "username": "admin", "realName": "系统管理员", "role": "super_admin", "roles": ["super_admin"], "forcePwdChange": false }
  }
}
```

- `user.forcePwdChange=true` 时必须先调 `PATCH /v1/accounts/me/password`。
- 刷新：`POST /v1/auth/refresh { "refreshToken": "..." }`。
- 当前用户：`GET /v1/auth/me`。

### 3.2 员工自助门户

```http
POST /v1/self-service/login
{ "idCardNo": "6205**************", "phoneSuffix": "123456" }
```

返回 `accessToken`（`role=performer`，有效期 30 天），仅能访问 `/v1/self-service/**`、`/v1/travel-expenses/mine`、`/v1/employee-loans/mine` 等本人数据接口。

### 3.3 小程序 / 公众号客户态

```http
POST /v1/ticket/public/wx-login
{ "code": "<wx.login 返回的 code>", "nickname": "微信用户", "avatarUrl": "https://...", "platform": "weapp" }
```

返回 `{ token, expiresIn, user }`，`role=customer`，有效期 7 天。之后请求带 `Authorization: Bearer <token>`，仅能访问 `requireCustomer` 保护的接口（如 `GET /v1/ticket/public/wx-me`）。

- 绑定手机号：`POST /v1/ticket/public/wx-bind-phone`（`code` / `encryptedData+iv` / 手动手机号三种方式）。
- 免登录接口：`/v1/ticket/public/**` 中除 `wx-me` 外均可匿名访问。

### 3.4 角色清单

| 角色 | 典型权限 |
| --- | --- |
| `super_admin` | 全部 |
| `ops` | 运营：预约、订单、档期、演员、考勤、工资 |
| `director` | 导演/团长：演员表、档期、编排、只读财务；审批中心**仅操作类**（待办/同意/驳回/转交/撤回），不可改审批配置 |
| `finance_maker` / `finance_checker` / `finance_admin` / `finance_cashier` / `finance_view` | 财务制单 / 复核 / 管理 / 出纳 / 只读（严格 maker-checker 分离） |
| `staff` | 后台只读基础数据 |
| `performer` | 员工自助（本人数据） |
| `customer` | 小程序客户（票务） |

鉴权为**角色名精确匹配**，不做等级继承；具体每个接口允许的角色见第 11 节「权限/备注」列。

---

## 4. 分页与查询约定

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `page` | number | 1 | 页码，从 1 开始 |
| `pageSize` | number | 20 | 每页条数，上限 500 |

各列表接口在分页之外通常支持：`keyword`（模糊搜索）、`status`、`startDate` / `endDate`、模块专有筛选（如 `playId`、`month`、`rankGrade`）。字段名以对应控制器为准。

---

## 5. 公开接口（官网 / 免登录）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v1/healthz` | 健康检查 |
| GET | `/v1/stats/public` | 官网首页统计（剧目/演员/资讯/近期演出数） |
| GET | `/v1/plays/public` | 剧目列表（分页） |
| GET | `/v1/play-categories/public` | 剧目分类 |
| GET | `/v1/performers/public` | 演员列表（分页） |
| GET | `/v1/schedules/public` | 近期公开档期 |
| GET | `/v1/contents/public` | 资讯列表（`type=news/notice/gallery`） |
| GET | `/v1/cast-sheets/public`、`/v1/cast-sheets/public/:id` | 公开演员表 |
| GET | `/v1/site-assets/public` | 站点素材键值表 |
| POST | `/v1/appointments` | 公开预约提交（匿名） |
| GET | `/v1/appointments/public/mine?phone=` | 按手机号查本人预约 |
| POST | `/v1/appointments/public/:no/cancel` | 本人取消预约 |
| POST | `/v1/public/self-order` | 客户自助下单（软件授权） |
| GET | `/v1/public/self-order/:orderNo` | 自助订单查询 |
| POST | `/v1/public/self-order/:orderNo/claim` | 提交付款备注认领 |
| GET/POST | `/v1/ticket/public/**` | 小程序票务（见第 6 节） |

### 5.1 公开预约提交

```http
POST /v1/appointments
Content-Type: application/json

{
  "customerName": "王会长",
  "phone": "13900001001",
  "organization": "陇城镇庙会理事会",
  "preferredStartDate": "2026-12-01",
  "performanceCount": 2,
  "packageType": "temple_fair",
  "remark": "希望安排日场"
}
```

必填：`customerName`、`phone`、`preferredStartDate`、`performanceCount`。  
`packageType` 枚举：`temple_fair` / `cultural_tourism` / `campus_tour` / `custom`。  
防重规则：同手机号 + 同 `scheduleId` 已存在 `pending/confirmed` 预约时返回 `DUPLICATE_BOOKING`。

### 5.2 客户自助下单

```http
POST /v1/public/self-order
{ "machineCode": "XXXX-XXXX-XXXX", "contactEmail": "buyer@example.com", "contactName": "张三", "contactPhone": "13800000000", "edition": 2 }
```

- `edition`：1 基础版 / 2 专业版 / 3 旗舰版。
- 注册码明文**只通过邮件发送**，任何公开接口都不回传。
- 微信支付回调：`POST /v1/public/self-order/wxpay/notify`（原始报文验签，勿经网关改写 body）。

---

## 6. 小程序票务流程

```
活动列表 → 活动详情 → 场次详情 → 座位图 → 锁座 → 下单 → 支付 → 出票/核销
```

| 步骤 | 接口 | 关键参数 |
| --- | --- | --- |
| 活动列表 | `GET /v1/ticket/public/events?type=&keyword=` | `type`: `temple_fair` / `commercial` / `public_welfare` |
| 活动详情 | `GET /v1/ticket/public/events/:id` | — |
| 场次详情 | `GET /v1/ticket/public/sessions/:id` | — |
| 座位图 | `GET /v1/ticket/public/sessions/:id/seats?version=` | `version` 用于布局版本号校验 |
| 锁座 | `POST /v1/ticket/public/sessions/:id/hold` | `{ "seatIds": ["..."] }` → 返回 `holdToken` + 过期时间 |
| 下单 | `POST /v1/ticket/public/orders` | `{ sessionId, holdToken, seatIds, customerName, phone, idCard?, remark? }` |
| 支付 | `POST /v1/ticket/public/orders/:orderNo/pay` | 返回微信支付参数（`timeStamp/nonceStr/package/signType/paySign`） |
| 模拟支付 | `POST /v1/ticket/public/orders/:orderNo/mock-pay` | **仅非生产**或 `TICKET_PAY_MOCK=1` |
| 我的订单 | `GET /v1/ticket/public/orders/mine?phone=` | **需客户态 token**；按 openid 归属返回，`phone` 仅可选筛选 |
| 订单详情 | `GET /v1/ticket/public/orders/:orderNo?phone=` | 含电子票 `qrPayload`；需客户态 token 或下单 `phone` 校验归属 |
| 取消订单 | `POST /v1/ticket/public/orders/:orderNo/cancel` | `{ "phone": "..." }`；需客户态 token 或下单 `phone` 校验归属 |
| 场馆详情 | `GET /v1/ticket/public/venues/:id` | 交通/设施/到场指引 |

**下单请求示例**

```json
{
  "sessionId": "ts_demo_01",
  "holdToken": "hold_xxx",
  "seatIds": ["ts_demo_01_seat_A01", "ts_demo_01_seat_A02"],
  "customerName": "李建民",
  "phone": "13900001004",
  "idCard": "6205**************",
  "remark": "现场取票"
}
```

**下单成功（HTTP 201）**

```json
{
  "ok": true,
  "data": {
    "orderNo": "T202611190001",
    "status": "pending_pay",
    "totalAmount": 160,
    "expireAt": "2026-11-19T10:30:00.000Z",
    "session": { "id": "ts_demo_01", "startAt": "2026-11-25T06:00:00.000Z" }
  }
}
```

票务错误码见第 8 节 `TICKET_*`，例如 `TICKET_SEAT_TAKEN`、`TICKET_HOLD_EXPIRED`、`TICKET_STOCK_NOT_ENOUGH`、`TICKET_ORDER_PAID`。

---

## 7. 后台核心模块

### 7.1 预约（`/v1/appointments`）

状态机：`pending → confirmed → converted`，可分支 `rejected`、`cancelled`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/appointments` | 列表（keyword/status/日期筛选） |
| GET | `/appointments/:id` | 详情 |
| GET | `/appointments/:id/plays` | 预约剧目明细 |
| GET | `/appointments/:id/audit-logs` | 审计轨迹 |
| POST | `/appointments` | 后台代录 |
| PATCH | `/appointments/:id` | 编辑 |
| PUT | `/appointments/:id/plays` | 覆盖剧目明细 |
| POST | `/appointments/:id/transition` | `{ "to": "confirmed", "reason": "" }` |
| GET | `/appointments/stats` | 统计 |

### 7.2 订单与收款（`/v1/orders`、`/v1/fin/*`）

订单状态：`draft → confirmed → partial_paid → paid → performance → completed`，可 `cancelled`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/orders`、`/orders/:id`、`/orders/stats` | 列表 / 详情 / 统计 |
| POST | `/orders` | 新建订单 |
| PATCH | `/orders/:id` | 编辑 |
| POST | `/orders/:id/transition` | 状态流转 |
| POST | `/orders/:id/payments` | 登记收款（写 `fin_payment`） |
| DELETE | `/orders/:id` | 删除（`super_admin`） |
| GET | `/fin/ledger`、`/fin/ledger/:id` | 财务流水 |
| POST/PATCH | `/fin/ledger`、`/fin/ledger/:id`、`/fin/ledger/:id/void` | 制单 / 修改 / 作废（maker-checker） |
| GET | `/fin/summary`、`/fin/receivables` | 收支汇总 / 应收 |

### 7.3 档期与演员表（`/v1/schedules`、`/v1/cast-sheets`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/schedules`、`/schedules/:id`、`/schedules/calendar`、`/schedules/conflicts`、`/schedules/stats` | 列表 / 详情 / 日历 / 冲突检测 / 统计 |
| POST/PATCH/DELETE | `/schedules`、`/schedules/:id` | 增改删 |
| GET | `/cast-sheets`、`/cast-sheets/:id` | 演员表列表 / 详情 |
| POST/PATCH/DELETE | `/cast-sheets`、`/cast-sheets/:id` | 增改删（`CAST_SHEET_ROLES`） |
| POST | `/cast-sheets/:id/visibility` | 公开/隐藏 |
| GET | `/cast-sheets/:id/versions`、`/cast-sheets/:id/versions/:vid` | 版本列表 / 版本详情 |
| POST | `/cast-sheets/:id/versions/:vid/rollback` | 回滚版本 |
| GET | `/cast-sheets/historical-roster` | 历史阵容 |

### 7.4 演员与工资（`/v1/performers`、`/v1/wages`、`/v1/wage-batches`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET/POST/PATCH/DELETE | `/performers`、`/performers/:id` | 演员档案 |
| PATCH | `/performers/:id/review` | 审核（通过/驳回） |
| POST | `/performers/:id/enable`、`/performers/:id/disable` | 启停用 |
| GET | `/performers/:id/salary-preview` | 工资试算 |
| POST | `/wages/generate` | 按批次生成工资 |
| GET/POST/PATCH/DELETE | `/wages`、`/wages/:id` | 工资明细 |
| POST | `/wages/:id/review` | 复核 |
| GET/POST | `/wage-batches`、`/wage-batches/:id/confirm`、`/post`、`/unpost` | 批次确认 / 过账 / 反过账 |
| GET | `/wage-rules`、`/wage-rules/:rankGrade` | 职级工资规则 |
| GET | `/reports/wage-monthly`、`/reports/wage-bank-transfer`、`/reports/daily-wage` | 工资报表（支持 xlsx） |

### 7.5 考勤（`/v1/attendance`、`/v1/self-service/*`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET/POST/PATCH/DELETE | `/attendance`、`/attendance/:id` | 考勤记录 |
| POST | `/attendance/batch-entry`、`/attendance/batch-punch`、`/attendance/import` | 批量录入 / 批量打卡 / 导入 |
| GET/POST | `/attendance/leaves`、`/attendance/leaves/:id` | 请假 |
| PATCH | `/attendance/leaves/:id/approve` | 审批 |
| GET/POST | `/attendance/punch-review`、`/attendance/punch-review/:id` | 补卡审核 |
| GET/PUT | `/attendance/punch-params` | 打卡参数 |
| GET/POST | `/attendance/punch-control/start`、`/stop` | 打卡窗口控制 |
| GET | `/self-service/punch/today`、`/punch/list`、`/attendance/list`、`/wage/list`、`/wage-agreement`、`/profile`、`/leaves` | 员工自助 |
| POST | `/self-service/punch`、`/self-service/leaves`、`/self-service/leaves/:id/cancel` | 打卡 / 请假 / 撤销 |
| POST | `/self-service/wage/confirm` | 工资确认 |

### 7.6 内容、剧目、客户、系统

| 模块 | 路径前缀 | 说明 |
| --- | --- | --- |
| 剧目 | `/plays`、`/play-categories` | 剧目/分类 CRUD，`/plays/public` 公开 |
| 内容 | `/contents` | 资讯/公告/图集，`publishStatus=published` 才公开 |
| 客户 | `/customers` | 客户档案、标签、联系人 |
| 站点素材 | `/site-assets`、`/site-assets/:key` | 首页/关于我们等可配置文案与图片 |
| 系统设置 | `/system/settings`、`/system/settings/key/:key`、`/system/settings/batch` | 参数配置 |
| 系统初始化 | `/system/init/status`、`/system/init/run`、`/system/init/log` | 初始化向导 |
| 账号与角色 | `/accounts`、`/roles`、`/permissions` | 账号、角色、权限树 |
| 审计 | `/audit-logs` | 全局审计 |
| 软件客户 | `/software-customers`、`/license-codes`、`/self-orders` | 授权/授权码/自助下单管理 |

### 7.7 库存、装卸、借款、差旅

| 模块 | 路径 | 说明 |
| --- | --- | --- |
| 库存 | `/inventory/items`、`/inventory/records` | 物资档案 / 出入库流水 |
| 装卸 | `/load-unload-records` | 装卸记录 |
| 员工借款 | `/employee-loans`、`/:id/approve`、`/reject`、`/repay` | 借款申请与还款 |
| 差旅报销 | `/travel-expenses`、`/travel-expenses/mine`、`/:id` | 报销单 |

### 7.8 审批中心（`/v1/approval/*`）

审批相关接口分为**配置类**与**操作类**两组，角色边界为精确名单匹配（不做等级继承）：

| 分组 | 允许角色 | 接口 |
| --- | --- | --- |
| 配置类 `approvalAdmin` | `super_admin` / `admin` / `ops` | 流程定义、发布/版本、启停、校验、模板、导入导出、影子统计、投递记录 |
| 操作类 `approvalOperator` | `super_admin` / `admin` / `ops` / `director` | 待办列表、同意/驳回/转交、实例列表/详情、撤回 |

> 团长（`director`）只能处理审批，不能修改流程配置；其余角色访问操作类接口一律返回 `403 FORBIDDEN`。

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/approval/tasks` | approvalOperator | 待办列表。`assignee=me`（默认，按当前账号）`all` 或指定账号；`status=pending/done`；支持 `instanceId` |
| POST | `/approval/tasks/:id/approve` | approvalOperator | 同意。body：`{ comment? }`；重复调用返回既有结果（幂等） |
| POST | `/approval/tasks/:id/reject` | approvalOperator | 驳回。body：`{ comment? / reason? }` |
| POST | `/approval/tasks/:id/transfer` | approvalOperator | 转交。body：`{ toUserId, comment? }`；仅节点 `transfer.enabled=true` 且操作者在 `transfer.roles` 内可用 |
| GET | `/approval/instances` | approvalOperator | 审批进度列表。筛选：`status`、`bizType`、`bizId`、`flowCode` |
| GET | `/approval/instances/:id` | approvalOperator | 实例详情，含节点任务、条件日志、facts 快照 |
| POST | `/approval/instances/:id/withdraw` | approvalOperator | 发起人撤回。需节点 `withdraw.enabled=true` 且未出现「已通过」节点 |
| GET | `/approval/flows` | approvalAdmin | 流程定义列表 |
| GET | `/approval/flows/:flowCode` | approvalAdmin | 流程定义详情 |
| PUT | `/approval/flows/:flowCode` | approvalAdmin | 保存流程定义（body 必须含 `definition` 对象） |
| POST | `/approval/flows/:flowCode/publish` | approvalAdmin | 发布新版本 |
| POST | `/approval/flows/:flowCode/status` | approvalAdmin | 启停：`{ status: "active" \| "disabled" }` |
| POST | `/approval/flows/:flowCode/validate` | approvalAdmin | 保存前预检，返回可定位的节点/字段错误 |
| GET | `/approval/flows/:flowCode/versions` | approvalAdmin | 版本历史 |
| GET | `/approval/flows/:flowCode/versions/:version` | approvalAdmin | 指定版本详情 |
| POST | `/approval/flows/:flowCode/versions/:version/activate` | approvalAdmin | 启用指定历史版本 |
| GET | `/approval/config/export` | approvalAdmin | 导出流程 + 模板配置（含 `schemaVersion` / `exportedAt` / `checksum`） |
| POST | `/approval/config/import` | approvalAdmin | 导入，支持 `dryRun` 与 `skip/overwrite/rename` 冲突策略 |
| GET | `/approval/shadow-stats` | approvalAdmin | 影子判定统计 |
| GET | `/message-templates` | approvalAdmin | 消息模板列表 |
| GET | `/message-deliveries` | approvalAdmin | 消息投递记录，支持 `status/channel/from/to` |
| POST | `/message-deliveries/:id/retry` | approvalAdmin | 重试失败投递 |

前端入口：`admin/approval.html`（默认落地「审批中心」页签；团长模式自动隐藏配置页签）。转交按钮仅在当前节点开启转交且角色命中时显示。

---

## 8. 错误码

### 8.1 通用

| code | HTTP | 含义 |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | 参数校验失败（`detail` 含字段列表） |
| `UNAUTHORIZED` | 401 | 未登录 / token 过期 |
| `FORBIDDEN` | 403 | 角色不足 |
| `NOT_FOUND` | 404 | 资源或路由不存在 |
| `CONFLICT` | 409 | 唯一约束冲突（Prisma `P2002`） |
| `UNPROCESSABLE` | 422 | 外键关联不存在（`P2003`） |
| `RATE_LIMITED` | 429 | 触发限流 |
| `CAPTCHA_INVALID` | 400 | 验证码错误/过期 |
| `DUPLICATE_BOOKING` | 400 | 同手机号重复预约同场次 |
| `INTERNAL_ERROR` | 500 | 未捕获异常（生产不返回堆栈） |

### 8.2 票务与微信

| 分组 | 常用 code |
| --- | --- |
| 票务资源 | `TICKET_EVENT_NOT_FOUND`、`TICKET_SESSION_NOT_FOUND`、`TICKET_VENUE_NOT_FOUND`、`TICKET_ORDER_NOT_FOUND` |
| 座位/库存 | `TICKET_SEAT_TAKEN`、`TICKET_HOLD_EXPIRED`、`TICKET_STOCK_NOT_ENOUGH`、`TICKET_SEAT_LIMIT`、`TICKET_TYPE_STOPPED` |
| 订单状态 | `TICKET_ORDER_PAID`、`TICKET_ORDER_STATUS`、`TICKET_SESSION_CLOSED`、`TICKET_SALES_ENDED`、`TICKET_SESSION_ENDED` |
| 核销 | `TICKET_QR_INVALID`、`TICKET_QR_EXPIRED`、`TICKET_ALREADY_USED`、`TICKET_ID_DUPLICATED` |
| 微信 | `WX_LOGIN_FAILED`、`WX_OAUTH_FAILED`、`WX_TOKEN_FAILED`、`WX_PHONE_FAILED`、`WXPAY_NOT_CONFIGURED`、`WX_MP_NOT_CONFIGURED` |

完整映射见 `server/src/middleware/error-handler.js` 的 `ERROR_MAP`。

---

## 9. 上传与静态资源

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/v1/upload` | 单文件，multipart 字段名 `file` |
| POST | `/v1/upload/multi` | 多文件，字段名 `file` 或 `files`（可重复） |
| DELETE | `/v1/upload` | 删除文件，`{ "url": "/uploads/xxx.jpg" }`，仅允许本系统前缀 |

返回：

```json
{ "ok": true, "data": { "url": "/uploads/2026/11/xxx.jpg", "filename": "xxx.jpg", "size": 102400, "mimeType": "image/jpeg", "originalName": "海报.jpg", "driver": "local", "key": "2026/11/xxx.jpg" } }
```

静态访问：`https://api.qaxqjt.cn/uploads/...`（生产由 nginx 直接托管）。上传接口仅 `super_admin / ops / director` 可用。

---

## 10. 本地联调与 Mock 数据

```bash
cd server
npm run db:seed:demo        # 写入演示数据（剧目/演员/订单/档期/票务等）
npm run db:seed:demo:clean  # 清理演示数据（仅 demo_ 前缀）
npm run smoke               # 只读冒烟：healthz/auth/captcha/public 列表等 8 项
```

- 演示数据脚本对 `NODE_ENV=production` 或 `DATABASE_URL` 指向 `prod.db` 时**拒绝执行**，需显式 `SEED_DEMO_FORCE=1`。
- 只读冒烟参数：`--base`、`--user`、`--pass`、`--staff-user`、`--staff-pass`、`--timeout`。

---

## 11. 完整路由索引

> 共 307 条。公开＝无需登录；登录＝需后台账号（括号内为控制器方法，内部可能再做细粒度校验）；角色＝路由层 requireRole 精确匹配；客户 token＝小程序客户态。

### 11.1 认证（8）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/auth/captcha` | 登录（authCtrl.issueCaptcha） |
| POST | `/v1/auth/login` | 公开 |
| POST | `/v1/auth/logout` | 登录 |
| GET | `/v1/auth/me` | 登录（authCtrl.me） |
| POST | `/v1/auth/qrcode/confirm` | 登录 |
| POST | `/v1/auth/qrcode/create` | 登录（authCtrl.qrcodeCreate） |
| GET | `/v1/auth/qrcode/status/:token` | 登录（authCtrl.qrcodeStatus） |
| POST | `/v1/auth/refresh` | 公开 |

### 11.2 账号与角色（13）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/accounts` | 登录 |
| POST | `/v1/accounts` | 登录 |
| DELETE | `/v1/accounts/:id` | 角色：'super_admin' |
| GET | `/v1/accounts/:id` | 角色：['super_admin', 'ops', 'director'] |
| PATCH | `/v1/accounts/:id` | 登录 |
| POST | `/v1/accounts/:id/reset-password` | 登录 |
| PATCH | `/v1/accounts/me/password` | 登录 |
| GET | `/v1/permissions` | 登录 |
| GET | `/v1/roles` | 角色：['super_admin', 'director'] |
| POST | `/v1/roles` | 登录 |
| DELETE | `/v1/roles/:id` | 角色：'super_admin' |
| PATCH | `/v1/roles/:id` | 登录 |
| PUT | `/v1/roles/:id/permissions` | 登录 |

### 11.3 预约（12）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/appointments` | 登录 |
| POST | `/v1/appointments` | 公开 |
| DELETE | `/v1/appointments/:id` | 登录 |
| GET | `/v1/appointments/:id` | 登录 |
| PATCH | `/v1/appointments/:id` | 登录 |
| GET | `/v1/appointments/:id/audit-logs` | 登录 |
| GET | `/v1/appointments/:id/plays` | 登录 |
| PUT | `/v1/appointments/:id/plays` | 登录 |
| POST | `/v1/appointments/:id/transition` | 登录 |
| POST | `/v1/appointments/public/:no/cancel` | 公开 |
| GET | `/v1/appointments/public/mine` | 公开 |
| GET | `/v1/appointments/stats` | 登录 |

### 11.4 订单（8）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/orders` | 登录 |
| POST | `/v1/orders` | 登录 |
| DELETE | `/v1/orders/:id` | 角色：'super_admin' |
| GET | `/v1/orders/:id` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| PATCH | `/v1/orders/:id` | 登录 |
| POST | `/v1/orders/:id/payments` | 登录 |
| POST | `/v1/orders/:id/transition` | 登录 |
| GET | `/v1/orders/stats` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |

### 11.5 档期（9）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/schedules` | 登录 |
| POST | `/v1/schedules` | 登录 |
| DELETE | `/v1/schedules/:id` | 角色：'super_admin' |
| GET | `/v1/schedules/:id` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| PATCH | `/v1/schedules/:id` | 登录 |
| GET | `/v1/schedules/calendar` | 登录 |
| GET | `/v1/schedules/conflicts` | 登录 |
| GET | `/v1/schedules/public` | 公开 |
| GET | `/v1/schedules/stats` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |

### 11.6 演员表（12）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/cast-sheets` | 登录 |
| POST | `/v1/cast-sheets` | 角色：CAST_SHEET_ROLES |
| DELETE | `/v1/cast-sheets/:id` | 角色：CAST_SHEET_ROLES |
| GET | `/v1/cast-sheets/:id` | 角色：CAST_SHEET_ROLES |
| PATCH | `/v1/cast-sheets/:id` | 角色：CAST_SHEET_ROLES |
| GET | `/v1/cast-sheets/:id/versions` | 角色：CAST_SHEET_ROLES |
| GET | `/v1/cast-sheets/:id/versions/:vid` | 角色：CAST_SHEET_ROLES |
| POST | `/v1/cast-sheets/:id/versions/:vid/rollback` | 角色：CAST_SHEET_ROLES |
| POST | `/v1/cast-sheets/:id/visibility` | 角色：CAST_SHEET_ROLES |
| GET | `/v1/cast-sheets/historical-roster` | 角色：CAST_SHEET_ROLES |
| GET | `/v1/cast-sheets/public` | 公开 |
| GET | `/v1/cast-sheets/public/:id` | 公开 |

### 11.7 演员（16）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/performers` | 登录 |
| POST | `/v1/performers` | 登录 |
| DELETE | `/v1/performers/:id` | 角色：'super_admin' |
| GET | `/v1/performers/:id` | 角色：['super_admin', 'ops', 'director'] |
| PATCH | `/v1/performers/:id` | 登录 |
| POST | `/v1/performers/:id/disable` | 角色：['super_admin', 'ops'] |
| POST | `/v1/performers/:id/enable` | 角色：['super_admin', 'ops'] |
| PATCH | `/v1/performers/:id/review` | 登录 |
| GET | `/v1/performers/:id/salary-preview` | 登录 |
| POST | `/v1/performers/cleanup-disabled` | 登录 |
| GET | `/v1/performers/public` | 公开 |
| POST | `/v1/performers/self-register` | 登录 |
| GET | `/v1/performers/self-register/qr/:token` | 登录（performersCtrl.selfRegisterQrInfo） |
| GET | `/v1/performers/self-register/status` | 登录 |
| GET | `/v1/performers/self-register/window` | 登录（perfWindowCtrl.publicWindow） |
| GET | `/v1/performers/stats` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |

### 11.8 工资（14）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/wage-batches` | 登录 |
| POST | `/v1/wage-batches` | 角色：['super_admin', 'ops', 'director'] |
| POST | `/v1/wage-batches/:id/confirm` | 角色：['super_admin', 'ops', 'director'] |
| POST | `/v1/wage-batches/:id/post` | 角色：['super_admin', 'ops', 'director'] |
| POST | `/v1/wage-batches/:id/unpost` | 角色：['super_admin', 'ops', 'director'] |
| GET | `/v1/wage-rules` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| GET | `/v1/wage-rules/:rankGrade` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| GET | `/v1/wages` | 登录 |
| POST | `/v1/wages` | 角色：['super_admin', 'ops', 'director'] |
| DELETE | `/v1/wages/:id` | 角色：'super_admin' |
| GET | `/v1/wages/:id` | 登录 |
| PATCH | `/v1/wages/:id` | 角色：['super_admin', 'ops', 'director'] |
| POST | `/v1/wages/:id/review` | 角色：['super_admin', 'ops', 'director'] |
| POST | `/v1/wages/generate` | 角色：['super_admin', 'ops', 'director'] |

### 11.9 考勤（23）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/attendance` | 登录 |
| POST | `/v1/attendance` | 登录 |
| DELETE | `/v1/attendance/:id` | 角色：['super_admin'] |
| GET | `/v1/attendance/:id` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| PATCH | `/v1/attendance/:id` | 登录 |
| POST | `/v1/attendance/batch-entry` | 角色：['super_admin', 'ops', 'director'] |
| POST | `/v1/attendance/batch-punch` | 角色：['super_admin', 'ops', 'director'] |
| POST | `/v1/attendance/import` | 角色：['super_admin', 'ops', 'director'] |
| GET | `/v1/attendance/leaves` | 登录 |
| POST | `/v1/attendance/leaves` | 登录 |
| DELETE | `/v1/attendance/leaves/:id` | 登录 |
| PUT | `/v1/attendance/leaves/:id` | 登录 |
| PATCH | `/v1/attendance/leaves/:id/approve` | 登录 |
| DELETE | `/v1/attendance/leaves/:id/makeup` | 登录 |
| POST | `/v1/attendance/leaves/:id/makeup` | 登录 |
| GET | `/v1/attendance/punch-control` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| POST | `/v1/attendance/punch-control/start` | 登录 |
| POST | `/v1/attendance/punch-control/stop` | 角色：['super_admin', 'ops'] |
| GET | `/v1/attendance/punch-params` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| PUT | `/v1/attendance/punch-params` | 登录 |
| GET | `/v1/attendance/punch-review` | 登录 |
| POST | `/v1/attendance/punch-review/:id` | 登录 |
| GET | `/v1/attendance/stats` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |

### 11.10 员工自助（14）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/self-service/attendance/list` | 登录 |
| GET | `/v1/self-service/leaves` | 登录 |
| POST | `/v1/self-service/leaves` | 登录 |
| PATCH | `/v1/self-service/leaves/:id` | 登录 |
| POST | `/v1/self-service/leaves/:id/cancel` | 登录（selfServiceCtrl.leaveCancelSelf） |
| POST | `/v1/self-service/login` | 登录 |
| GET | `/v1/self-service/ops-window` | 登录（perfWindowCtrl.opsWindow） |
| GET | `/v1/self-service/profile` | 登录（selfServiceCtrl.profile） |
| POST | `/v1/self-service/punch` | 登录 |
| GET | `/v1/self-service/punch/list` | 登录 |
| GET | `/v1/self-service/punch/today` | 登录（selfServiceCtrl.todayPunchStatus） |
| GET | `/v1/self-service/wage-agreement` | 登录（selfServiceCtrl.wageAgreement） |
| POST | `/v1/self-service/wage/confirm` | 登录 |
| GET | `/v1/self-service/wage/list` | 登录 |

### 11.11 财务（8）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/fin/ledger` | 登录 |
| POST | `/v1/fin/ledger` | 登录 |
| DELETE | `/v1/fin/ledger/:id` | 角色：['super_admin', 'finance_admin'] |
| GET | `/v1/fin/ledger/:id` | 角色：FIN_READ_ROLES |
| PATCH | `/v1/fin/ledger/:id` | 登录 |
| PATCH | `/v1/fin/ledger/:id/void` | 登录 |
| GET | `/v1/fin/receivables` | 角色：FIN_READ_ROLES |
| GET | `/v1/fin/summary` | 角色：FIN_READ_ROLES |

### 11.12 库存（7）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/inventory/items` | 登录 |
| POST | `/v1/inventory/items` | 登录 |
| DELETE | `/v1/inventory/items/:id` | 角色：'super_admin' |
| GET | `/v1/inventory/items/:id` | 角色：['super_admin', 'ops', 'director'] |
| PATCH | `/v1/inventory/items/:id` | 登录 |
| GET | `/v1/inventory/records` | 登录 |
| POST | `/v1/inventory/records` | 登录 |

### 11.13 装卸（5）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/load-unload-records` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| POST | `/v1/load-unload-records` | 角色：['super_admin', 'ops', 'director'] |
| DELETE | `/v1/load-unload-records/:id` | 角色：['super_admin', 'ops', 'director'] |
| GET | `/v1/load-unload-records/:id` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| PATCH | `/v1/load-unload-records/:id` | 角色：['super_admin', 'ops', 'director'] |

### 11.14 演出阵容（10）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/order-roster` | 登录 |
| POST | `/v1/order-roster` | 登录 |
| DELETE | `/v1/order-roster/:id` | 角色：'super_admin' |
| GET | `/v1/order-roster/:id` | 角色：ROSTER_READ_ROLES |
| PATCH | `/v1/order-roster/:id` | 登录 |
| POST | `/v1/order-roster/batch-attendance` | 登录 |
| POST | `/v1/order-roster/import` | 登录 |
| GET | `/v1/order-roster/roles` | 角色：ROSTER_READ_ROLES |
| POST | `/v1/order-roster/roles` | 登录 |
| GET | `/v1/order-roster/stats` | 登录 |

### 11.15 员工借款（8）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/employee-loans` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| POST | `/v1/employee-loans` | 登录 |
| DELETE | `/v1/employee-loans/:id` | 角色：['super_admin'] |
| POST | `/v1/employee-loans/:id/approve` | 角色：['super_admin', 'ops', 'director'] |
| POST | `/v1/employee-loans/:id/reject` | 角色：['super_admin', 'ops', 'director'] |
| POST | `/v1/employee-loans/:id/repay` | 角色：['super_admin', 'ops', 'director', 'finance_admin'] |
| GET | `/v1/employee-loans/mine` | 登录（loanCtrl.myLoans） |
| GET | `/v1/employee-loans/summary/:performerId/:month` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |

### 11.16 差旅（8）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/travel-expenses` | 登录 |
| POST | `/v1/travel-expenses` | 登录 |
| DELETE | `/v1/travel-expenses/:id` | 角色：['super_admin'] |
| GET | `/v1/travel-expenses/:id` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| PATCH | `/v1/travel-expenses/:id` | 登录 |
| GET | `/v1/travel-expenses/mine` | 登录（travelExpCtrl.myList） |
| POST | `/v1/travel-expenses/mine` | 登录 |
| GET | `/v1/travel-expenses/summary/:performerId/:month` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |

### 11.17 剧目（11）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/play-categories` | 登录 |
| POST | `/v1/play-categories` | 登录 |
| DELETE | `/v1/play-categories/:id` | 角色：['super_admin'] |
| PATCH | `/v1/play-categories/:id` | 登录 |
| GET | `/v1/play-categories/public` | 公开 |
| GET | `/v1/plays` | 登录 |
| POST | `/v1/plays` | 登录 |
| DELETE | `/v1/plays/:id` | 角色：['super_admin'] |
| GET | `/v1/plays/:id` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| PATCH | `/v1/plays/:id` | 登录 |
| GET | `/v1/plays/public` | 公开 |

### 11.18 内容（6）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/contents` | 登录 |
| POST | `/v1/contents` | 登录 |
| DELETE | `/v1/contents/:id` | 角色：'super_admin' |
| GET | `/v1/contents/:id` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| PATCH | `/v1/contents/:id` | 登录 |
| GET | `/v1/contents/public` | 公开 |

### 11.19 客户（5）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/customers` | 登录 |
| POST | `/v1/customers` | 登录 |
| DELETE | `/v1/customers/:id` | 角色：'super_admin' |
| GET | `/v1/customers/:id` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |
| PATCH | `/v1/customers/:id` | 登录 |

### 11.20 站点素材（3）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/site-assets` | 角色：['super_admin', 'ops', 'director'] |
| PUT | `/v1/site-assets/:key` | 登录 |
| GET | `/v1/site-assets/public` | 公开 |

### 11.21 二维码邀请（6）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/qrcode-invites` | 登录 |
| POST | `/v1/qrcode-invites` | 登录 |
| DELETE | `/v1/qrcode-invites/:id` | 角色：['super_admin', 'ops', 'director'] |
| GET | `/v1/qrcode-invites/:id` | 角色：['super_admin', 'ops', 'director'] |
| POST | `/v1/qrcode-invites/:id/disable` | 角色：['super_admin', 'ops', 'director'] |
| POST | `/v1/qrcode-invites/cleanup-expired` | 角色：['super_admin'] |

### 11.22 报表（3）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/reports/daily-wage` | 登录 |
| GET | `/v1/reports/wage-bank-transfer` | 登录 |
| GET | `/v1/reports/wage-monthly` | 登录 |

### 11.23 剧团配置（3）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/troupe-config` | 登录 |
| PUT | `/v1/troupe-config/templates` | 登录 |
| PUT | `/v1/troupe-config/wage-grades` | 登录 |

### 11.24 系统（13）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/system/info` | 角色：['super_admin', 'ops'] |
| GET | `/v1/system/init/log` | 角色：'super_admin' |
| POST | `/v1/system/init/run` | 登录 |
| GET | `/v1/system/init/status` | 角色：'super_admin' |
| GET | `/v1/system/perf-ops-window` | 角色：['super_admin', 'ops', 'director'] |
| PUT | `/v1/system/perf-ops-window` | 角色：['super_admin', 'ops'] |
| GET | `/v1/system/settings` | 登录 |
| POST | `/v1/system/settings` | 登录 |
| DELETE | `/v1/system/settings/:id` | 角色：'super_admin' |
| GET | `/v1/system/settings/:id` | 角色：['super_admin', 'ops'] |
| PATCH | `/v1/system/settings/:id` | 登录 |
| POST | `/v1/system/settings/batch` | 登录 |
| GET | `/v1/system/settings/key/:key` | 角色：['super_admin', 'ops', 'director', 'finance_view'] |

### 11.25 管理配置（4）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/admin/config` | 角色：'super_admin' |
| PUT | `/v1/admin/config` | 角色：'super_admin' |
| GET | `/v1/admin/config/logs` | 角色：'super_admin' |
| GET | `/v1/admin/search` | 登录 |

### 11.26 审计（1）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/audit-logs` | 登录 |

### 11.27 软件授权（30）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/license-codes` | 登录 |
| POST | `/v1/license-codes` | 登录 |
| GET | `/v1/license-codes/:id` | 登录 |
| POST | `/v1/license-codes/:id/mark-activated` | 登录 |
| POST | `/v1/license-codes/:id/send` | 登录 |
| POST | `/v1/license-codes/:id/void` | 登录 |
| GET | `/v1/license-codes/config` | 登录 |
| GET | `/v1/self-orders` | 登录 |
| GET | `/v1/self-orders/:id` | 登录 |
| POST | `/v1/self-orders/:id/ack-alert` | 登录 |
| POST | `/v1/self-orders/:id/close` | 登录 |
| POST | `/v1/self-orders/:id/confirm-paid` | 登录 |
| GET | `/v1/self-orders/:id/logs` | 登录 |
| POST | `/v1/self-orders/:id/retry` | 登录 |
| GET | `/v1/software-customers` | 登录 |
| POST | `/v1/software-customers` | 登录 |
| DELETE | `/v1/software-customers/:id` | 角色：'super_admin' |
| GET | `/v1/software-customers/:id` | 登录 |
| PATCH | `/v1/software-customers/:id` | 登录 |
| POST | `/v1/software-customers/:id/deliver` | 登录 |
| POST | `/v1/software-customers/:id/machine-code` | 登录 |
| POST | `/v1/software-customers/:id/payment` | 登录 |
| GET | `/v1/software-customers/export` | 登录 |
| GET | `/v1/software-customers/flow-nodes` | 登录 |
| POST | `/v1/software-customers/machine-code/inbound` | 登录 |
| GET | `/v1/software-customers/machine-code/inbox` | 登录 |
| GET | `/v1/software-customers/machine-code/mailboxes` | 登录 |
| POST | `/v1/software-customers/machine-code/poll` | 登录 |
| GET | `/v1/software-customers/reminders` | 登录 |
| GET | `/v1/software-customers/stats` | 登录 |

### 11.28 自助下单（公开）（5）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| POST | `/v1/public/self-order` | 公开 |
| GET | `/v1/public/self-order/:orderNo` | 公开 |
| POST | `/v1/public/self-order/:orderNo/claim` | 公开 |
| GET | `/v1/public/self-order/config` | 公开 |
| POST | `/v1/public/self-order/wxpay/notify` | 公开 |

### 11.29 公开统计（1）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/stats/public` | 公开 |

### 11.30 小程序票务（公开）（19）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| GET | `/v1/ticket/public/events` | 公开 |
| GET | `/v1/ticket/public/events/:id` | 公开 |
| POST | `/v1/ticket/public/orders` | 公开 |
| GET | `/v1/ticket/public/orders/:orderNo` | 公开（客户态 token 或 `phone` 校验归属） |
| POST | `/v1/ticket/public/orders/:orderNo/cancel` | 公开（客户态 token 或 `phone` 校验归属） |
| POST | `/v1/ticket/public/orders/:orderNo/mock-pay` | 公开 |
| POST | `/v1/ticket/public/orders/:orderNo/pay` | 公开 |
| GET | `/v1/ticket/public/orders/mine` | 客户态（需 token，按 openid） |
| GET | `/v1/ticket/public/sessions/:id` | 公开 |
| POST | `/v1/ticket/public/sessions/:id/hold` | 公开 |
| GET | `/v1/ticket/public/sessions/:id/seats` | 公开 |
| GET | `/v1/ticket/public/venues/:id` | 公开 |
| POST | `/v1/ticket/public/wx-bind-phone` | 公开 |
| POST | `/v1/ticket/public/wx-login` | 公开 |
| GET | `/v1/ticket/public/wx-me` | 客户 token |
| GET | `/v1/ticket/public/wx-oauth/callback` | 公开 |
| GET | `/v1/ticket/public/wx-oauth/url` | 公开 |
| POST | `/v1/ticket/public/wx-session` | 公开 |
| POST | `/v1/ticket/public/wxpay/notify` | 公开 |

### 11.31 后台票务（17）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| POST | `/v1/ticket/check-in` | 登录 |
| GET | `/v1/ticket/check-in/logs` | 登录 |
| GET | `/v1/ticket/events` | 登录 |
| POST | `/v1/ticket/events` | 登录 |
| POST | `/v1/ticket/events/:id` | 登录 |
| POST | `/v1/ticket/events/:id/status` | 登录 |
| POST | `/v1/ticket/finance/reconcile` | 登录 |
| GET | `/v1/ticket/finance/status` | 角色：READ_ROLES |
| GET | `/v1/ticket/finance/summary` | 登录 |
| GET | `/v1/ticket/orders` | 登录 |
| GET | `/v1/ticket/sessions` | 登录 |
| POST | `/v1/ticket/sessions` | 登录 |
| POST | `/v1/ticket/sessions/:id` | 登录 |
| POST | `/v1/ticket/sessions/:id/pricing` | 登录 |
| POST | `/v1/ticket/sessions/:id/status` | 登录 |
| GET | `/v1/ticket/venues` | 角色：READ_ROLES |
| POST | `/v1/ticket/venues` | 登录 |

### 11.32 审批与消息（角色矩阵）

| 方法 | 路径 | 权限 |
| --- | --- | --- |
| GET | `/v1/approval/tasks` | approvalOperator |
| POST | `/v1/approval/tasks/:id/approve` | approvalOperator |
| POST | `/v1/approval/tasks/:id/reject` | approvalOperator |
| POST | `/v1/approval/tasks/:id/transfer` | approvalOperator |
| POST | `/v1/approval/instances/:id/withdraw` | approvalOperator |
| GET | `/v1/approval/instances` | approvalOperator |
| GET | `/v1/approval/instances/:id` | approvalOperator |
| GET | `/v1/approval/flows`、`/flows/:flowCode` | approvalAdmin |
| PUT | `/v1/approval/flows/:flowCode` | approvalAdmin |
| POST | `/v1/approval/flows/:flowCode/publish`、`/status`、`/validate` | approvalAdmin |
| GET/POST | `/v1/approval/flows/:flowCode/versions*` | approvalAdmin |
| GET/POST | `/v1/approval/config/export`、`/config/import` | approvalAdmin |
| GET | `/v1/approval/shadow-stats` | approvalAdmin |
| GET | `/v1/message-templates` | approvalAdmin |
| GET | `/v1/message-deliveries` | approvalAdmin |
| POST | `/v1/message-deliveries/:id/retry` | approvalAdmin |

> `approvalAdmin = super_admin / admin / ops`；`approvalOperator = super_admin / admin / ops / director`。

### 11.33 其他（5）

| 方法 | 路径 | 权限/备注 |
| --- | --- | --- |
| POST | `/v1/analytics/events` | 登录 |
| GET | `/v1/healthz` | 公开 |
| DELETE | `/v1/upload` | 角色：['super_admin', 'ops'] |
| POST | `/v1/upload` | 角色：['super_admin', 'ops', 'director'] |
| POST | `/v1/upload/multi` | 角色：['super_admin', 'ops', 'director'] |


