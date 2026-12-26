# 员工接龙（小程序内固定格式接龙）使用与配置说明

「员工接龙」是小程序内部的员工专用功能：不依赖微信聊天工具或第三方接龙，全部数据存在本项目自己的 SQLite 数据库里；转发时由本项目后端把当前接龙文字 POST 到可选的、稍后在服务端配置的外部目标（未配置时安全留白）。只有已登录并通过员工口令验证的员工才能查看、创建、参与任何接龙数据；非员工在服务端会被直接拒绝（401/403），并看不到任何接龙内容。

## 1. 功能概览

- **员工身份准入**：微信登录后输入员工口令，验证通过后登记到 `staff_members` 表（按 `user_id` 唯一，记录姓名、手机号、入职日期、是否启用、创建/更新时间）。同一微信用户再次进入自动识别为员工，无需重复输入口令。
- **创建接龙**：员工可创建接龙活动，填写标题（如「今日员工餐」）、截止时间、套餐选项（从真实菜单在售套餐读取，多选勾选 chips，至少选 1 项、最多 10 项，默认全部选中；默认推荐「58元·如一科会餐（时令款）」，没有该套餐时推荐第一个，也可手动切换推荐项；不再允许自由输入套餐名称）、补充说明（选填）。固定格式说明固定为「姓名 + 套餐 + 份数 + 备注（备注选填）」。创建者可关闭/结束接龙。
- **真实套餐来源与过滤**：创建页通过员工专用接口 `GET /api/staff/jielong/packages` 读取当前菜单（`services.listProducts()` 在售商品 + 分类），自动排除不可售/下架商品（`available=0`）、例汤类目/商品（`soup` 分类或名称含「例汤」）、定制餐示例（名称/分类含「定制餐」「定制」「示例」）等非套餐项，只保留名称形如「…套餐」或「38元·…」的真实在售套餐（如 `38元·A招牌套餐`、`38元·B时令套餐`、`58元·如一科会餐（时令款）`、`98元·如一科会餐（轻奢款）`，均 ≤20 字）；不硬编码演示套餐数据，管理员在后台菜单上架/下架会实时反映到接龙选项。
- **录入客户订单（接龙）**：接龙用于统计客户订单，不是员工一人一条。员工可多次新增客户订单：填写客户姓名、选择套餐（默认选中推荐选项）、份数（正整数，默认 1，不设 1–99 上限，120、1000 等均允许）、备注（选填，≤60 字）。同一员工在同一活动里可以录入多条客户订单；每次新增生成独立记录（`entryId`），截止前可编辑/取消自己的记录，不能编辑/取消别人的记录。
- **重复校验**：同一活动内，相同客户姓名（trim、忽略大小写/多余空格）+ 相同套餐（`optionIndex`）视为重复；`POST /entries` 新增时返回 `409 DUPLICATE_ENTRY`，提示「该客户已选择该套餐，请勿重复提交；如需修改请编辑原记录」。编辑已有记录时排除自身；不同姓名同套餐、同姓名不同套餐均允许。前端表单会展示该错误提示并保留当前输入。
- **接龙名单与汇总**：按微信群接龙样式展示全部客户订单，如 `1. 张三 58元·如一科会餐（时令款） 1份（备注）`；同时汇总「共 X 人 · 共 Y 份」以及每个选项各多少份。所有已验证员工可查看完整名单；详情页「我的录入」列出当前员工自己的记录，可逐条修改/取消。
- **转发接龙（走后端转发）**：详情页接龙名单卡片主按钮「转发接龙」请求本项目后端 `POST /api/staff/jielong/activities/:id/forward`，由后端读取当前完整接龙文字并 POST JSON 到服务端配置的外部目标（`JIELONG_FORWARD_URL` 暂时留白，可之后在服务端填写，无需改小程序）。目标未配置时接口返回 `configured:false`，页面在卡片内中性提示「转发目标尚未配置，待服务端配置后可用」，不报成红色失败也不影响页面其他内容；配置后外部返回 2xx 提示「接龙已转发」；外部失败提示后端返回的错误信息。按钮带 `loading` 状态并防重复点击，无记录时禁用。详见第 3 节。
- **复制接龙文字转发微信（手动兜底）**：详情页保留次要按钮「复制接龙文字（转发微信）」，通过 `wx.setClipboardData` 复制整场接龙的纯文字列表（服务端同时返回 `shareText`）。文本每一行严格以 `1. `、`2. `（数字 + 英文句点 + 空格）开头且序号从 1 递增，不混入标题/汇总等非序号行；复制成功提示「已复制，可直接粘贴到微信发送」；没有记录时按钮禁用，点击/处理会提示「暂无接龙记录」。详情页已注册 `privacy-popup` 组件并承接 `handlePrivacyRequest` / `onPrivacyAgree` / `onPrivacyDisagree`：微信把 `wx.setClipboardData` 视为隐私接口，首次未同意《用户隐私保护指引》时会先弹隐私授权弹窗，同意后自动继续复制并成功；用户拒绝隐私授权时提示「需先同意隐私保护指引才能复制」。复制失败按原因区分展示：`errno 112` 或错误信息含 `api scope is not declared / not declared in the privacy agreement` 时，提示「当前《用户隐私保护指引》尚未声明剪切板用途，审核通过后即可一键复制；也可先长按下方接龙文字手动复制」（系统能力/后台声明问题，不误报为用户拒绝授权）；其它失败提示「复制失败，可长按下方文字手动复制」。失败时只在接龙名单卡片内展示「手动复制」兜底区（错误原因 + 可长按全选的 `shareText` + 后端隐私指引配置提示 + 关闭按钮），不再叠加 toast / `showModal` 弹窗。转发接口不是隐私接口，详情页没有新增隐私能力。
- **截止/关闭锁定**：截止时间已过或活动已关闭后，服务端拒绝新增、修改、取消，返回 `409`；前端同时禁用表单并提示。
- **入口位置**：「我的」页 →「员工接龙」（只对已登录用户展示）。非员工点击后先进入员工口令验证页，验证成功后进入接龙列表；员工再次进入直接进入列表。

## 2. 员工口令配置（主人必读）

员工口令只在服务端读取，绝不通过 `VITE_*` 或未授权接口暴露给前端。

- **环境变量**：`STAFF_ACCESS_CODE`
- **默认口令（未配置时回退）**：`ruyi-staff-2026`
- **配置位置**：
  - 本地开发：项目根目录 `.env`（可参考 `.env.example` 中的 `STAFF_ACCESS_CODE=` 说明；`.env` 已被 `.gitignore` 忽略，不要提交真实口令）。
  - 服务器部署：`/etc/ruyi/ruyi.env`（或实际部署使用的环境变量文件）。
- **修改方式**：把 `STAFF_ACCESS_CODE=` 改为自定义口令（建议 8 位以上、仅员工知晓），保存后**重启 API 服务**（如 `npm run api` 或对应的 systemd 服务）即可生效；已通过验证的员工记录不受影响，新员工需要用新口令验证。
- 生产环境（`NODE_ENV=production`）若未配置 `STAFF_ACCESS_CODE`，启动日志会打印警告；**上线前请务必改成自定义口令**。
- 如需停用某位员工：在数据库中将该员工的 `staff_members.enabled` 置为 `0`。停用后 `GET /api/staff/me` 返回 `isStaff:false`，所有 `/api/staff/jielong/*` 接口返回 `403 STAFF_DISABLED`。
- 校验口令使用服务端常量时间比较（哈希后 `timingSafeEqual`），并按用户限流（`RATE_LIMIT_PER_MINUTE`，默认每分钟 30 次）。

## 3. 转发接龙（后端转发，目标地址可留白）

「转发接龙」走本项目后端中转：小程序只调用我们自己的接口，后端再以 HTTP POST 把接龙内容发到外部目标。外部转发目标**暂时留白**，以后在服务端配置即可生效，无需重新发布小程序。

### 环境变量（只在服务端读取）

- **`JIELONG_FORWARD_URL`**：外部转发目标 URL，默认空字符串。为空视为「尚未配置」：接口正常返回 HTTP 200 `{ forwarded: false, configured: false, message: '转发目标尚未配置，待服务端配置 JIELONG_FORWARD_URL 后可用' }`，不抛异常、不发起任何外部请求，并记录审计日志。
- **`JIELONG_FORWARD_TOKEN`**：可选，默认空。填写后后端请求外部目标时带请求头 `Authorization: Bearer <token>`；留空则不带该头。token 只在服务端使用，不会出现在接口响应、错误信息或审计日志中。
- **`JIELONG_FORWARD_TIMEOUT_MS`**：可选，外部请求超时毫秒数，默认 `5000`。

**以后如何填目标地址**：在本地 `.env` 或服务器 `/etc/ruyi/ruyi.env`（参考 `.env.example` 中的占位说明）中填写：

```
JIELONG_FORWARD_URL=https://example.com/api/jielong/forward
JIELONG_FORWARD_TOKEN=可选的外部接口 token
```

保存后重启 API 服务，再次点击「转发接龙」即会后端外发；不需要重新编译/发布小程序。`.env` 和真实的 URL/token 不要提交到仓库。

### 转发流程与 payload

- 接口：`POST /api/staff/jielong/activities/:id/forward`，员工权限（已登录 + 员工校验）：未登录 `401 AUTH_REQUIRED`，非员工 `403 STAFF_ONLY`，停用员工 `403 STAFF_DISABLED`；活动不存在 `404 JIELONG_NOT_FOUND`。
- 已关闭/已截止的活动**也可以转发**：转发只读取当前完整名单文字，不修改任何记录（仍保留关闭/截止后的新增/修改/取消限制）。
- 服务端读取活动详情与当前全部条目，复用 `shareText` 生成纯文字（每行严格以 `1. `、`2. ` 序号开头、序号递增，不含标题/汇总行），组装如下 JSON payload 并以 `POST`、`Content-Type: application/json` 发送到 `JIELONG_FORWARD_URL`：

```json
{
  "event": "staff_jielong_forward",
  "activityId": "jl...",
  "title": "今日员工餐",
  "text": "1. 张三 58元·如一科会餐（时令款） 1份\n2. 李四 38元·A招牌套餐 2份（加急）",
  "entries": [
    { "seq": 1, "name": "张三", "optionLabel": "58元·如一科会餐（时令款）", "quantity": 1, "note": "", "text": "1. 张三 58元·如一科会餐（时令款） 1份" }
  ],
  "summary": { "totalPeople": 2, "totalQuantity": 3, "optionCounts": [] },
  "forwardedBy": { "id": "sm...", "name": "员工姓名" },
  "forwardedAt": "2026-01-01T00:00:00.000Z"
}
```

- 响应：
  - 未配置 `JIELONG_FORWARD_URL`：HTTP 200 `{ forwarded: false, configured: false, message: '转发目标尚未配置，待服务端配置 JIELONG_FORWARD_URL 后可用' }`。
  - 配置后外部返回 2xx：HTTP 200 `{ forwarded: true, configured: true, status: <外部 HTTP 状态码> }`。
  - 外部非 2xx / 网络错误 / 超时：HTTP 502 `{ ok: false, error: { code: 'FORWARD_FAILED', message: '...' } }`，message 可读且不泄露 token（例如「转发失败：转发目标返回 HTTP 500」「转发超时，请稍后重试」）。
- 每次转发（含未配置）都会记录审计日志 `audit_log.action = 'jielong.forward'`，`detail_json` 含 `configured`、`forwarded`，成功时含外部 `status`，失败时含 `reason`（`http_error` / `timeout` / `network`）。

## 4. 接口列表

所有接口均需携带小程序登录会话 `Authorization: Bearer <token>`（未登录返回 `401 AUTH_REQUIRED`）。

| 方法 | 路径 | 说明 | 权限 |
| --- | --- | --- | --- |
| GET | `/api/staff/me` | 返回 `{ isStaff, staff }`；已是员工返回员工信息 `{ id, name, phone, joinedAt, enabled, createdAt, updatedAt }` | 已登录 |
| POST | `/api/staff/verify` | 校验 `code`（员工口令）并登记/更新员工资料；可带 `name`、`phone`、`joinedAt`（`YYYY-MM-DD`）；口令为空 `400 CODE_REQUIRED`，口令错误 `403 INVALID_STAFF_CODE`，账号停用 `403 STAFF_DISABLED` | 已登录 |
| GET | `/api/staff/jielong/packages` | 返回当前在售真实套餐 `{ packages: [{ id, name, categoryId, categoryLabel, price, listPrice, recommended }], recommendedIndex, recommendedId, total }`；已过滤例汤/定制餐示例/下架不可售商品 | 员工 |
| GET | `/api/staff/jielong/activities?status=active\|ended\|all` | 活动列表（进行中/已结束/全部），含每项统计、我的记录与 `counts` | 员工 |
| POST | `/api/staff/jielong/activities` | 创建活动：`{ title, deadline, options, recommendedIndex?, notice? }`，成功返回 `201`（接口保持兼容；`options` 由前端从真实套餐接口结果中勾选后提交） | 员工 |
| GET | `/api/staff/jielong/activities/:id` | 活动详情 + 完整名单 `entries`（含 `id`、`mine`、`seq`、`text` 等）+ `myEntries` + `shareText` + 汇总 + 权限标记（`canJoin`、`canClose`、`isCreator`）；返回 `staffName` | 员工 |
| POST | `/api/staff/jielong/activities/:id/entries` | 新增客户订单（只新增，不按用户 upsert；同一员工可多次新增）：`{ name, optionIndex?, quantity?, note? }`；成功 `201`；同活动重复客户姓名+套餐返回 `409 DUPLICATE_ENTRY` | 员工 |
| PUT / PATCH | `/api/staff/jielong/activities/:id/entries/:entryId` | 修改自己的某条记录（按 `entryId` 精确操作，排除自身查重）：`{ name, optionIndex?, quantity?, note? }`；成功 `200`；非本人 `403 ENTRY_FORBIDDEN` | 员工 + 记录归属本人 |
| DELETE | `/api/staff/jielong/activities/:id/entries/:entryId` | 取消自己的某条记录（按 `entryId` 精确操作）；成功 `200 { removed: true, entryId }`；非本人 `403 ENTRY_FORBIDDEN` | 员工 + 记录归属本人 |
| POST | `/api/staff/jielong/activities/:id/close` | 关闭接龙（仅创建者；重复关闭幂等；非创建者 `403 NOT_CREATOR`） | 员工 + 创建者 |
| POST | `/api/staff/jielong/activities/:id/forward` | 后端转发当前完整接龙文字到 `JIELONG_FORWARD_URL`：未配置返回 `200 { forwarded:false, configured:false, message }`；成功返回 `200 { forwarded:true, configured:true, status }`；外部失败 `502 FORWARD_FAILED`；已关闭/已截止也可转发；活动不存在 `404 JIELONG_NOT_FOUND` | 员工 |

未通过员工验证访问任何 `/api/staff/jielong/*` 返回 `403 STAFF_ONLY`（消息「仅员工可使用」），且响应不包含任何接龙标题/名单/统计；未登录返回 `401`。

### 输入校验与错误码

- 标题：必填，1–40 字，不能换行（`TITLE_REQUIRED` / `INVALID_TITLE`）
- 选项：1–10 个，每个 1–20 字，不能换行、不能重复（`INVALID_OPTIONS` / `DUPLICATE_OPTION`）；`recommendedIndex` 默认 `0`（`INVALID_RECOMMENDED`）。真实套餐名称均 ≤20 字；前端只提交 `GET /api/staff/jielong/packages` 返回的真实套餐名称，且至少选择 1 项，不满足时前端会拦截并提示「请至少选择 1 个套餐选项」
- 截止时间：`YYYY-MM-DD HH:mm` 或 ISO 时间，创建时必须晚于当前时间（`INVALID_DEADLINE` / `DEADLINE_PASSED`）；存储为 UTC ISO 字符串
- 补充说明：选填，≤100 字（`INVALID_NOTICE`）
- 客户姓名：必填，1–20 字，不能换行（`INVALID_NAME`）；查重时 trim、忽略大小写并合并多余空格
- 套餐：必须为活动选项下标之一，不传默认推荐选项（`INVALID_OPTION`）
- 份数：必须为正整数（`Number.isSafeInteger` 且 ≥1；不设 1–99 上限，1、120、1000 均可；0、负数、小数、非数字、超出安全整数范围返回 `400 INVALID_QUANTITY`），不传默认 1
- 备注：选填，≤60 字，不能换行（`INVALID_NOTE`）
- 重复录入：同一活动内规范化后的客户姓名相同且 `optionIndex` 相同 → `409 DUPLICATE_ENTRY`（新增提示「该客户已选择该套餐，请勿重复提交；如需修改请编辑原记录」；编辑时排除自身，提示「该客户已选择该套餐，请修改原记录或选择其他套餐」；不同姓名同套餐、同姓名不同套餐允许）
- 归属校验：修改/取消别人的记录 `403 ENTRY_FORBIDDEN`（消息「只能修改或取消自己的录入」）；记录不存在或已取消 `404 ENTRY_NOT_FOUND`
- 活动已关闭 `409 JIELONG_CLOSED`；截止时间已过 `409 JIELONG_ENDED`（关闭/截止后禁止新增、修改、取消）；活动不存在 `404 JIELONG_NOT_FOUND`

## 5. 数据结构（`server/db.mjs` 迁移）

- **`staff_members`**
  - `id`（主键，`sm...`）、`user_id`（唯一，外键 `users.id`，级联删除）、`name`、`phone`、`joined_at`（入职日期 `YYYY-MM-DD`）、`enabled`（1/0）、`created_at`、`updated_at`
- **`jielong_activities`**
  - `id`（主键，`jl...`）、`title`、`deadline`（ISO UTC）、`options_json`（JSON 字符串数组）、`recommended_index`（默认 0）、`notice`、`closed_at`（关闭时间，NULL 表示未关闭）、`created_by`（外键 `users.id`）、`created_by_name`（创建时员工姓名快照）、`created_at`、`updated_at`
  - 索引：`created_at`、`created_by`
- **`jielong_entries`**（迁移第 6 版重建表：移除 `UNIQUE (activity_id, user_id)` 与 `CHECK 1..99`，保留并迁移已有记录）
  - `id`（主键，`je...`，即接口中的 `entryId`）、`activity_id`（外键 `jielong_activities.id`，级联删除）、`user_id`（外键 `users.id`，级联删除，记录录入员工）、`name`（客户姓名）、`option_index`、`option_label`（选项快照）、`quantity`（`CHECK (quantity >= 1)`，正整数，无 99 上限）、`note`、`created_at`、`updated_at`
  - 约束：不再有 `(activity_id, user_id)` 唯一约束（同一员工可多条、同一客户姓名可搭配不同套餐）；索引 `(activity_id, created_at)` 与 `(activity_id, user_id)`
- 活动是否进行中由 `closed_at IS NULL && now < deadline` 实时计算，无需定时任务；名单顺序按提交时间/录入顺序排序，`seq` 为 1-based 序号，`text` 字段即固定格式 `1. 姓名 套餐 份数（备注）`；`shareText` 为所有 `text` 以换行连接，保证每一行都是「序号. 」开头。
- 返回给前端的条目包含 `id`、`seq`、`mine`、`text`，不包含 `user_id`、手机号等敏感字段；非员工完全无法访问任何接龙数据。

## 6. 前端页面（`miniprogram/pages/staff-jielong/*`）

已在 `miniprogram/app.json` 注册：

- `pages/staff-jielong/verify/verify`：员工口令验证。进入先查 `/api/staff/me`，已是员工直接跳转列表；否则展示口令输入（可填姓名/入职日期），错误展示「员工口令不正确」等明确提示。
- `pages/staff-jielong/list/list`：接龙列表（进行中/已结束），显示「共 X 人 · 共 Y 份」、各选项份数、我的录入条数与内容；可发起接龙、进入详情；非员工/停用/未登录均有明确提示与操作按钮，不白屏。
- `pages/staff-jielong/create/create`：发起接龙。进入时从 `GET /api/staff/jielong/packages` 读取真实在售套餐（加载中/无套餐/403 等均有明确提示与重试入口）；套餐选项为多选勾选 chips（默认全部选中，至少保留 1 项，最多 10 项），每项可点「设为推荐/推荐」，默认推荐 58元·如一科会餐（时令款），没有则推荐第一个；取消勾选推荐项时会自动改推荐第一个已选套餐；已移除自由输入套餐名称的输入框与逻辑，仅勾选真实套餐。另有标题、截止日期+时间、补充说明、固定格式说明。
- `pages/staff-jielong/detail/detail`：活动详情，布局顺序为：标题/固定格式/汇总卡片 → 「新增/修改客户订单」表单 → 「我的录入」列表 → 「接龙名单 + 转发接龙 / 复制接龙文字」卡片（位于最下方）。表单包含客户姓名（默认留空）、套餐（默认推荐项）、份数（正整数，默认 1，不限制 99）、备注（选填），提交新增走 `POST /entries`，重复录入等错误会在表单内展示；「我的录入」逐条「修改」（载入上方表单并自动滚动到 `#order-form`，保存走 `PUT /entries/:entryId`）或「取消」（`DELETE /entries/:entryId`），无记录时提示「暂无我的录入，请在上方新增客户订单」；名单区展示全部客户订单（带「我的」标记，`user-select` 可长按选择）。名单卡片操作区主按钮为「转发接龙」（`bindtap="forwardActivity"`，`loading="{{forwarding}}"` 防重复点击，无记录禁用）：成功后按后端返回展示提示，`configured:false` 时卡片内中性提示「转发目标尚未配置，待服务端配置后可用」（不报红失败），`forwarded:true` 提示「接龙已转发」，外部失败展示后端返回的错误信息且不影响表单/我的录入/名单等其他内容。次要按钮为「复制接龙文字（转发微信）」，无记录时禁用并提示「暂无接龙记录」；复制失败时在名单卡片内显示「手动复制」兜底区（错误原因 + `user-select` 可长按的 `shareText` + 「若长期失败，请在小程序后台《用户隐私保护指引》勾选『读取你的剪切板』并提交审核」提示 + 「关闭」按钮），不再用 `showModal` 叠加提示；截止/关闭后禁用新增/修改/取消并提示，转发与复制文字仍可用；创建者可关闭接龙。`detail.json` 已注册 `privacy-popup` 组件，`detail.wxml` 挂载 `<privacy-popup show="{{privacyShow}}" contractName="{{privacyContractName}}" bind:agree="onPrivacyAgree" bind:disagree="onPrivacyDisagree" />`。
- 「我的」页 `miniprogram/pages/me/me.js` 的 `present()` 中新增「员工接龙」行，仅在已登录时随 `rows` 展示。

## 7. 主人需要做的步骤

1. **部署后端**：把本次提交部署到 API 服务器（更新代码并重启 API 进程）。SQLite 迁移会在启动时自动执行（新增 `staff_members`、`jielong_activities`、`jielong_entries` 三张表；第 6 版迁移会重建 `jielong_entries` 以移除每人一条唯一约束和份数 1–99 限制，并保留已有记录），无需手工改表。
2. **配置员工口令**：在服务器环境变量文件（如 `/etc/ruyi/ruyi.env`）中设置
   ```
   STAFF_ACCESS_CODE=你的自定义员工口令
   ```
   未设置时默认口令为 `ruyi-staff-2026`（仅供首次体验，上线前请修改）。保存后重启 API 服务。
   - **外部转发目标（可稍后配置）**：该功能默认留白可用（`configured:false`）。以后需要真正外发时，在同一环境变量文件中追加 `JIELONG_FORWARD_URL=外部接收地址`（如需鉴权再加 `JIELONG_FORWARD_TOKEN=...`，可选超时 `JIELONG_FORWARD_TIMEOUT_MS=5000`），保存后重启 API 服务即可，无需重新发布小程序；不要提交真实配置。
3. **重新编译/上传小程序**：微信开发者工具打开 `miniprogram`，确认 `miniprogram/config/env.js` 中 `USE_LOCAL` 为 `false`（生产/体验版用 HTTPS 域名），编译后上传新版本并提交审核/发布。员工手机上更新到新版本后，在「我的」页即可看到「员工接龙」。
   - **一键复制剪切板配置**：若点击「复制接龙文字（转发微信）」提示「当前《用户隐私保护指引》尚未声明剪切板用途」，请到小程序管理后台「设置 → 服务内容声明 → 用户隐私保护指引」中勾选「读取你的剪切板」并提交审核/发布；审核通过生效后即可一键复制。未生效前可使用页面内「手动复制」兜底区长按全选复制。
4. **本地联调（可选）**：在开发者工具临时将 `miniprogram/config/env.js` 的 `USE_LOCAL` 改为 `true`，本地启动 `npm run api`（会读取 `.env` 中的 `STAFF_ACCESS_CODE`），在「我的 → 员工接龙」输入 `.env` 里配置的口令（或默认 `ruyi-staff-2026`）验证；联调结束务必把 `USE_LOCAL` 改回 `false`，不要提交 `env.js` 改动。
5. **停用员工（可选）**：在数据库执行 `UPDATE staff_members SET enabled = 0 WHERE user_id = '...'`（或用 SQLite 客户端修改），该员工之后所有接龙接口返回 403「员工账号已停用」。

## 8. 测试

- 新增 `scripts/smoke-staff-jielong.mjs`，并已加入 `package.json` 的 `test` 脚本与独立脚本 `npm run test:staff-jielong`。
- 覆盖：配置读取/默认口令回退、转发配置读取（`JIELONG_FORWARD_URL` / `JIELONG_FORWARD_TOKEN` 默认空与覆盖、默认超时 5000ms）、未登录 401、非员工 403 且不泄露数据、口令错误/正确、员工登记持久化与免重复口令、真实套餐接口（员工权限校验、过滤例汤/定制餐示例/下架旧套餐、默认推荐 58元时令款、缺失时回退第一个、无套餐空列表、名称 ≤20 字）、创建活动各项校验、发起页真实套餐加载/默认全选/推荐切换/至少一项校验、同一员工多条客户订单、份数 120/1000（不再限制 99）与非法/溢出份数校验、重复 409（trim/大小写/多余空格；不同姓名同套餐、同姓名不同套餐允许；编辑排除自身）、修改/取消按 entryId 精确操作、改删他人 403、shareText 与复制文字每行严格以「数字. 」开头且序号递增、无记录禁用/提示、隐私授权后复制成功（先弹 privacy-popup，同意后自动继续）、拒绝隐私授权提示「需先同意隐私保护指引才能复制」与兜底区、errno 112 /「api scope is not declared / not declared in the privacy agreement」提示「当前《用户隐私保护指引》尚未声明剪切板用途…」且不误报为用户拒绝、普通复制失败文案「复制失败，可长按下方文字手动复制」、兜底区展示/关闭且不重复叠加 toast/showModal、详情页卡片顺序（表单在我的录入之前、名单与复制按钮在最下方）、点修改滚动到表单、汇总统计、关闭（仅创建者）与截止后拒绝、停用员工拒绝，以及后端转发（本地 mock HTTP 服务：未配置 URL 返回 `configured:false` 且零外发请求、配置后收到正确 JSON payload 且 `text` 每行以序号开头并带 `Authorization: Bearer <token>`、外部 500/超时/网络错误返回 `502 FORWARD_FAILED` 且不泄露 token、非员工 401/403、活动不存在 404、已关闭/已截止仍可转发、`jielong.forward` 审计记录）和小程序验证/列表/创建/详情页面（新增/我的录入修改取消/复制/重复错误展示/详情页转发按钮 loading 防重复点击与未配置/成功/失败提示）关键逻辑。
