# 骑手端实时定位接口申请与配置说明

本文档对应小程序「骑手端」页面与 `wx.getLocation` / 持续实时定位能力，供主人在微信公众平台（小程序后台）和微信开发者工具完成权限申请、隐私指引补填与真机验证。所有接口参数与后台路径均按微信官方文档核对：

- [wx.getLocation](https://developers.weixin.qq.com/miniprogram/dev/api/location/wx.getLocation.html)
- [wx.startLocationUpdate](https://developers.weixin.qq.com/miniprogram/dev/api/location/wx.startLocationUpdate.html)
- [wx.onLocationChange](https://developers.weixin.qq.com/miniprogram/dev/api/location/wx.onLocationChange.html)
- [wx.stopLocationUpdate](https://developers.weixin.qq.com/miniprogram/dev/api/location/wx.stopLocationUpdate.html)
- [wx.offLocationChange](https://developers.weixin.qq.com/miniprogram/dev/api/location/wx.offLocationChange.html)
- [app.json 全局配置（requiredPrivateInfos / permission）](https://developers.weixin.qq.com/miniprogram/dev/reference/configuration/app.html)
- [小程序地理位置接口申请与使用指引](https://developers.weixin.qq.com/doc/oplatform/Third-party_Platforms/2.0/product/apply_privacy_api.html)
- [小程序隐私协议开发指南](https://developers.weixin.qq.com/miniprogram/dev/framework/user-privacy/PrivacyAuthorize.html)
- [用户隐私保护指引内容介绍（隐私接口与信息项对应关系）](https://developers.weixin.qq.com/miniprogram/dev/framework/user-privacy/miniprogram-intro.html)

## 1. 代码里的真实调用链

实时定位不是装饰性代码，而是骑手配送流程的必需前置条件：

1. **进入骑手端**：`miniprogram/pages/me/me.js` 的「我的」列表新增「骑手端」入口（`/pages/rider/rider`）。
2. **获取并展示当前定位**：骑手进入页面后，`pages/rider/rider.js` 调用 `utils/private-api.js` 的 `getCurrentLocation()`，内部执行 `wx.getLocation({ type: 'gcj02', isHighAccuracy: true, highAccuracyExpireTime: 5000 })`；成功后展示坐标/精度/时间，并 `POST /api/rider/location` 上报。
3. **接单 / 取餐 / 送达**：每次操作前重新调用 `wx.getLocation` 获取当前位置并随请求上报；服务端 `server/rider.mjs` 要求请求携带定位或骑手最近 10 分钟内有上报定位，否则返回 `409 LOCATION_REQUIRED`，不允许推进订单状态。取餐、送达时的定位会写入订单 `orders.rider_lat / rider_lng / rider_accuracy / rider_location_at`，并追加到 `rider_locations` 轨迹表。
4. **配送中持续定位**：骑手有进行中订单（待取餐或配送中）时，页面自动调用 `startLocationTracking()`（`wx.startLocationUpdate({ type: 'gcj02' })` + `wx.onLocationChange`）；位置变化节流（8 秒）上报 `POST /api/rider/location`，服务端同步更新 `riders` 最新位置和所有进行中配送订单的位置，并写入 `rider_locations`。
5. **停止监听**：全部订单送达/取消后自动调用 `wx.offLocationChange` + `wx.stopLocationUpdate`；页面 `onHide` / `onUnload` 以及手动「停止实时定位」也会停止监听并移除回调。
6. **地址页统一使用 getLocation**：`pages/addresses/addresses.js` 原来调用 `wx.getFuzzyLocation`，由于 `getFuzzyLocation` 与 `getLocation` 在 `requiredPrivateInfos` 中互斥（历史提交 `5f24ece` 已记录该编译限制），现统一改为 `getCurrentLocation()`（`wx.getLocation`）作为地图选点中心，失败则回退默认中心。
7. **隐私授权流程**：`app.js` 的 `wx.onNeedPrivacyAuthorization` 转交给页面；骑手页保留 `privacy-popup` 组件与 `handlePrivacyRequest` / `onPrivacyAgree` / `onPrivacyDisagree`，拒绝隐私授权时 `getLocation` 以 errno 112 失败并归为 `denied`，页面展示未授权提示且无法接单/取餐/送达。

## 2. 微信后台开通接口权限

后台入口：**小程序管理后台 →「开发」-「开发管理」-「接口设置」**，逐个自助开通以下接口（未开通会在代码提审/真机调用时被拦截或失败）：

- `getLocation`（获取当前精确地理位置）
- `startLocationUpdate`（开启前台持续定位）
- `onLocationChange`（监听实时位置变化）

地址与隐私相关接口如尚未开通，也一并核对：`chooseAddress`、`chooseLocation`、`choosePoi`。

### 类目要求

按官方 `wx.getLocation` / `wx.startLocationUpdate` / `wx.onLocationChange` 文档，接口仅向特定类目开放，本项目对应场景为「线下送餐服务」，常见可选类目包括：

- **餐饮服务**：点餐平台、外卖平台、餐饮服务场所 / 餐饮服务管理企业（应用场景：线下送餐服务）
- **商家自营**：线下发货、线下收货、送货服务
- **物流服务**（收件/派件等）、**生活服务**（上门服务作业等线下场景）

如当前小程序类目不在官方开放列表中，需先在「设置 → 基本设置 → 服务类目」补充/变更到符合线下送餐的类目，再申请接口权限。

### 申请场景说明（可直接复制到后台申请说明 / 提审说明）

> 本小程序为「如意商务餐」餐饮外卖点餐小程序，骑手端用于门店配送员处理配送订单。骑手进入「我的 → 骑手端」后，需要调用 `wx.getLocation`（gcj02）获取骑手当前位置并展示，同时上报服务端用于订单配送调度；骑手接单、取餐、送达每个环节都需要获取并上报最新位置，服务端校验定位后才能推进订单状态并记录送达定位。骑手存在进行中配送订单时，使用 `wx.startLocationUpdate` 与 `wx.onLocationChange` 持续获取骑手位置并节流上报，用于门店和顾客掌握配送进度；订单全部送达或取消、骑手离开页面时立即调用 `wx.offLocationChange` 与 `wx.stopLocationUpdate` 停止监听。位置信息仅用于骑手配送实时定位与配送轨迹记录，不用于与配送无关的用途。

## 3. app.json 配置核对

`miniprogram/app.json` 当前配置：

```json
"permission": {
  "scope.userLocation": {
    "desc": "用于骑手配送实时定位与当前位置展示"
  }
},
"requiredPrivateInfos": [
  "chooseAddress",
  "chooseLocation",
  "choosePoi",
  "getLocation",
  "startLocationUpdate",
  "onLocationChange"
]
```

核对结论：

- 官方 `requiredPrivateInfos` 支持 8 项：`getFuzzyLocation`、`getLocation`、`onLocationChange`、`startLocationUpdate`、`startLocationUpdateBackground`、`chooseLocation`、`choosePoi`、`chooseAddress`。
- 本项目实际调用了 `chooseAddress`、`chooseLocation`、`choosePoi`、`getLocation`、`startLocationUpdate`、`onLocationChange`，全部写入。
- **`getFuzzyLocation` 不写入**：它与 `getLocation` 互斥，同时声明会导致开发者工具编译/提审校验失败；骑手端必须使用精确 `getLocation`，因此地址页也改用 `getLocation`，不再调用 `getFuzzyLocation`。
- `scope.userLocation.desc` 按官方要求最长 30 个字符，当前为 17 个字符，明确说明骑手配送实时定位用途。
- 未使用后台持续定位 `startLocationUpdateBackground`（官方需要额外后台定位能力与审核），本项目选择前台 `startLocationUpdate + onLocationChange`，页面离开时停止监听。
- 未使用 `scope.userFuzzyLocation`，已从 `app.json` 移除，避免与 `scope.userLocation` 混淆。
- `__usePrivacyCheck__` 保持 `true`，配合 `app.js` 的 `onNeedPrivacyAuthorization` 与页面 `privacy-popup`。

## 4. 补填《用户隐私保护指引》

后台入口：**小程序管理后台 →「账号设置」-「服务内容声明」-「用户隐私保护指引」-「去完善」**。

必须补充/核对的信息项（按官方《用户隐私保护指引内容介绍》对应关系）：

| 处理的信息 | 对应代码接口 | 填写说明建议 |
| --- | --- | --- |
| **收集你的位置信息** | `wx.getLocation`、`wx.startLocationUpdate`、`wx.onLocationChange`（以及 `wx.authorize({ scope: 'scope.userLocation' })`） | 用于骑手端配送过程中的实时定位、骑手当前位置展示、接单/取餐/送达位置校验与配送轨迹上报；离开页面或配送结束后停止收集。 |
| **收集你选择的位置信息** | `wx.choosePoi`、`wx.chooseLocation` | 用于收货地址管理中的地图选点/周边地点选择。 |
| **收集你的地址** | `wx.chooseAddress` | 用于导入微信收货地址，方便填写配送地址。 |
| 收集你的手机号 / 昵称头像（如已有） | `getPhoneNumber`、`chooseAvatar`、`<input type="nickname">` | 保持现有指引内容即可；骑手端新增的位置信息项必须补上，否则 `wx.getLocation` 会被隐私校验拦截。 |

同时确认隐私指引的「开发者联系方式 / 存储期限 / 第三方共享」等必填项已填写并提交审核通过；若用户此前已同意过旧版隐私指引，新增「收集你的位置信息」后，首次调用定位接口会再次弹出隐私授权弹窗。

## 5. 开发者工具与真机验证步骤

1. **本地测试**：在项目根目录执行：

   ```bash
   npm run test:rider
   npm run test:mp
   npm run test:auth
   ```

   其中 `scripts/smoke-rider.mjs` 会 mock `wx.getLocation`（成功/拒绝/取消/不支持）、`wx.startLocationUpdate` / `wx.onLocationChange` / `wx.offLocationChange` / `wx.stopLocationUpdate`，覆盖下单→接单→取餐→持续定位上报→送达→停止监听、拒绝授权拦截接单、隐私弹窗同意/拒绝、骑手入口、`app.json` 配置等。

2. **导入开发者工具**：导入 `miniprogram` 目录，AppID 使用 `project.config.json` 中的 `wxf532879207c37127`；基础库保持 `3.5.5`（`wx.getLocation` 高精度参数需基础库 ≥ 2.9.0，`onLocationChange` 需 ≥ 2.8.1）。本地模拟器默认请求 `http://127.0.0.1:8787`，需先 `npm run api` 且关闭合法域名校验。
3. **模拟器自测**：
   - 在「我的」页点击「骑手端」进入骑手工作台，确认默认选中带「推荐」标识的「待取」筛选。
   - 首次进入会触发 `onNeedPrivacyAuthorization` 隐私弹窗；同意后获取当前位置并看到坐标、精度、更新时间，服务端 `data/ruyi.db` 的 `riders` 表有最新坐标。
   - 先用顾客账号下一笔配送订单并支付，骑手端出现待接单订单；依次点击接单、取餐、送达，观察 `orders.rider_id / rider_accepted_at / picked_up_at / delivered_at` 与 `rider_locations` 轨迹记录。
   - 配送中确认顶部状态为「实时定位中」；离开页面或送达后监听停止（`wx.offLocationChange` / `wx.stopLocationUpdate`）。
4. **真机 / 体验版**：必须使用已备案 HTTPS 域名并在后台配置 request 合法域名；在手机系统设置中允许微信使用定位。若提示接口未开通，检查第 2 节三个接口是否全部开通、第 3 节 `requiredPrivateInfos` 是否与代码调用一致、第 4 节隐私指引「收集你的位置信息」是否审核通过。
5. **提审**：确认后台已开通 `getLocation`、`startLocationUpdate`、`onLocationChange`，提审说明可复用第 2 节申请场景说明；审核人员点击接单/取餐/送达时需先同意定位权限，属于真实配送流程必需。
