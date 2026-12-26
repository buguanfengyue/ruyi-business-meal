// Rider workbench + location polling smoke test.
// Runs the mini-program page logic against a live in-memory API with a stubbed
// wx.getLocation, covering polling, overlap skipping, manual refresh, failure
// tolerance, privacy popup, accept/pickup/deliver and timer cleanup.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.mjs';
import { createApp } from '../server/app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mpRoot = path.join(root, 'miniprogram');
const cache = new Map();
function loadCjs(file) {
  const full = file.endsWith('.js') ? file : `${file}.js`;
  if (cache.has(full)) return cache.get(full).exports;
  const module = { exports: {} };
  cache.set(full, module);
  const fn = vm.runInThisContext(`(function (require, module, exports) {\n${fs.readFileSync(full, 'utf8')}\n})`, { filename: full });
  fn((rel) => loadCjs(path.resolve(path.dirname(full), rel)), module, module.exports);
  return module.exports;
}

process.env.STORE_HOURS = '00:00-24:00';
const server = createApp({ config: loadConfig({ DATABASE_PATH: ':memory:', WECHAT_AUTH_MODE: 'mock' }), logger: { log() {}, warn() {}, error: console.error } });
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const apiBase = `http://127.0.0.1:${server.address().port}`;

/* ---------- wx runtime stub ---------- */
const storage = {};
const log = [];
let loginCode = 'rider-smoke-code';
let locationMode = 'ok';
let currentLocation = {
  latitude: 36.067,
  longitude: 120.383,
  speed: 1.2,
  accuracy: 12,
  altitude: 10,
  verticalAccuracy: 0,
  horizontalAccuracy: 8,
};
const getLocationCalls = [];
const openLocationCalls = [];
let openLocationMode = 'ok';
let locationPending = false;
let pendingLocation = null;

function failLocation() {
  if (locationMode === 'denied') return { errMsg: 'getLocation:fail auth deny', errno: 112 };
  if (locationMode === 'cancel') return { errMsg: 'getLocation:fail cancel' };
  if (locationMode === 'unsupported') return { errMsg: 'getLocation:fail the api need to be declared in the requiredPrivateInfos field in app.json' };
  return { errMsg: 'getLocation:fail system error' };
}

globalThis.wx = {
  getStorageSync: (k) => storage[k] ?? '',
  setStorageSync: (k, v) => { storage[k] = JSON.parse(JSON.stringify(v)); },
  removeStorageSync: (k) => { delete storage[k]; },
  login: ({ success }) => success({ code: loginCode }),
  request: ({ url, method, data, header, success, fail }) => {
    fetch(url, {
      method,
      headers: header,
      body: method && method !== 'GET' && data ? JSON.stringify(data) : undefined,
    })
      .then(async (r) => success({ statusCode: r.status, data: await r.json() }))
      .catch((e) => fail({ errMsg: e.message }));
  },
  navigateTo: ({ url }) => { log.push(['navigateTo', url]); },
  redirectTo: ({ url }) => { log.push(['redirectTo', url]); },
  switchTab: ({ url }) => { log.push(['switchTab', url]); },
  navigateBack: () => log.push(['navigateBack']),
  showToast: ({ title }) => log.push(['toast', title]),
  showModal: ({ success }) => success && success({ confirm: true }),
  makePhoneCall: ({ phoneNumber }) => log.push(['call', phoneNumber]),
  setNavigationBarTitle: () => {},
  stopPullDownRefresh: () => {},
  showShareMenu: () => {},
  onNeedPrivacyAuthorization: () => {},
  getPrivacySetting: ({ success }) => success({ needAuthorization: false, privacyContractName: '《用户隐私保护指引》' }),
  openPrivacyContract: () => {},
  getLocation: (options) => {
    getLocationCalls.push({ type: options.type, isHighAccuracy: options.isHighAccuracy, highAccuracyExpireTime: options.highAccuracyExpireTime });
    if (locationPending) {
      pendingLocation = options;
      return;
    }
    if (locationMode === 'ok') {
      options.success(Object.assign({}, currentLocation));
      return;
    }
    options.fail(failLocation());
  },
  openLocation: (options) => {
    openLocationCalls.push({
      latitude: options.latitude,
      longitude: options.longitude,
      scale: options.scale,
      name: options.name,
      address: options.address,
    });
    if (openLocationMode === 'fail') {
      if (options.fail) options.fail({ errMsg: 'openLocation:fail system error' });
      return;
    }
    if (options.success) options.success({});
  },
};

globalThis.getCurrentPages = () => [];
let app;
const pages = {};
let current;
globalThis.App = (def) => { app = def; };
globalThis.getApp = () => app;
globalThis.Page = (def) => { pages[current] = def; };
function page(name) {
  const inst = Object.create(pages[name]);
  inst.data = JSON.parse(JSON.stringify(pages[name].data));
  inst.setData = function setData(patch) {
    for (const [key, value] of Object.entries(patch)) {
      const parts = key.split('.');
      let target = this.data;
      while (parts.length > 1) target = target[parts.shift()];
      target[parts[0]] = value;
    }
  };
  return inst;
}

loadCjs(path.join(mpRoot, 'app.js'));
app.onLaunch({ query: {} });
app.globalData.apiBase = apiBase;
for (const name of ['rider', 'me', 'order-detail']) {
  current = name;
  loadCjs(path.join(mpRoot, 'pages', name, `${name}.js`));
}
const privateApi = loadCjs(path.join(mpRoot, 'utils/private-api.js'));

const wait = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));
const ev = (dataset = {}) => ({ currentTarget: { dataset }, detail: { value: dataset.value } });
async function api(pathname, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${apiBase}${pathname}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json() };
}

try {
  /* ---------- 1. app.json / privacy config checks ---------- */
  const appJson = JSON.parse(fs.readFileSync(path.join(mpRoot, 'app.json'), 'utf8'));
  assert.ok(appJson.pages.includes('pages/rider/rider'), 'app.json 注册骑手端页面');
  assert.equal(appJson.__usePrivacyCheck__, true, '保留隐私检查开关');
  for (const name of ['chooseAddress', 'chooseLocation', 'choosePoi', 'getLocation']) {
    assert.ok(appJson.requiredPrivateInfos.includes(name), `requiredPrivateInfos 应包含 ${name}`);
  }
  for (const name of ['startLocationUpdate', 'onLocationChange', 'startLocationUpdateBackground']) {
    assert.ok(!appJson.requiredPrivateInfos.includes(name), `requiredPrivateInfos 不应包含未申请下来的 ${name}`);
  }
  assert.ok(!appJson.requiredPrivateInfos.includes('getFuzzyLocation'), 'getLocation 与 getFuzzyLocation 互斥，不能同时声明');
  const locationDesc = appJson.permission && appJson.permission['scope.userLocation'] && appJson.permission['scope.userLocation'].desc;
  assert.ok(locationDesc && locationDesc.length <= 30, 'scope.userLocation.desc 必填且不超过 30 字符');
  assert.match(locationDesc, /骑手/);
  assert.ok(!(appJson.permission && appJson.permission['scope.userFuzzyLocation']), '不再声明已移除的 scope.userFuzzyLocation');
  const riderJson = JSON.parse(fs.readFileSync(path.join(mpRoot, 'pages/rider/rider.json'), 'utf8'));
  assert.equal(riderJson.usingComponents['privacy-popup'], '/components/privacy-popup/privacy-popup');
  const riderWxml = fs.readFileSync(path.join(mpRoot, 'pages/rider/rider.wxml'), 'utf8');
  const riderWxss = fs.readFileSync(path.join(mpRoot, 'pages/rider/rider.wxss'), 'utf8');
  const riderJsSource = fs.readFileSync(path.join(mpRoot, 'pages/rider/rider.js'), 'utf8');
  assert.match(riderWxml, /privacy-popup/);
  assert.match(riderWxml, /推荐/);
  assert.ok(riderWxml.includes('wx:for="{{scopes}}"'));
  assert.ok(riderWxss.length > 0);
  assert.match(riderJsSource, /handlePrivacyRequest/);
  assert.match(riderJsSource, /setInterval/);
  assert.match(riderJsSource, /clearInterval/);
  const riderPollMatch = riderJsSource.match(/const POLL_INTERVAL_MS = (\d+);/);
  assert.ok(riderPollMatch && Number(riderPollMatch[1]) >= 8000 && Number(riderPollMatch[1]) <= 10000, '骑手端轮询间隔应在 8-10 秒');
  assert.match(riderJsSource, /开通 getLocation 位置接口/);
  const privateApiSource = fs.readFileSync(path.join(mpRoot, 'utils/private-api.js'), 'utf8');
  assert.ok(!privateApiSource.includes('wx.getFuzzyLocation'));
  // 上传的小程序代码（js/wxml/json/wxss）中彻底移除持续定位接口及封装。
  const forbiddenStrings = ['startLocationUpdate', 'onLocationChange', 'stopLocationUpdate', 'offLocationChange', 'startLocationTracking'];
  function walk(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(js|json|wxml|wxss)$/.test(entry.name)) out.push(full);
    }
    return out;
  }
  const mpCodeFiles = walk(mpRoot);
  assert.ok(mpCodeFiles.some((file) => file.endsWith(path.join('pages', 'rider', 'rider.js'))));
  for (const file of mpCodeFiles) {
    const source = fs.readFileSync(file, 'utf8');
    for (const term of forbiddenStrings) {
      assert.ok(!source.includes(term), `${path.relative(mpRoot, file)} 不应包含 ${term}`);
    }
  }

  /* ---------- 2. private-api wrappers: getLocation only ---------- */
  locationMode = 'ok';
  const one = await privateApi.getCurrentLocation();
  assert.equal(one.latitude, 36.067);
  assert.equal(one.longitude, 120.383);
  assert.equal(getLocationCalls.at(-1).type, 'gcj02', 'getLocation 必须使用 gcj02');
  assert.equal(getLocationCalls.at(-1).isHighAccuracy, true);
  assert.ok(getLocationCalls.at(-1).highAccuracyExpireTime >= 3000);

  locationMode = 'cancel';
  assert.equal(await privateApi.getCurrentLocation(), null, '用户取消返回 null');
  locationMode = 'denied';
  await assert.rejects(privateApi.getCurrentLocation(), (err) => err.code === 'denied' && /位置/.test(err.message));
  locationMode = 'unsupported';
  await assert.rejects(privateApi.getCurrentLocation(), (err) => err.code === 'unsupported');
  const savedGetLocation = wx.getLocation;
  delete wx.getLocation;
  await assert.rejects(privateApi.getCurrentLocation(), (err) => err.code === 'unsupported');
  wx.getLocation = savedGetLocation;

  locationMode = 'ok';
  assert.equal(privateApi.startLocationTracking, undefined, 'private-api 不再导出持续定位封装');
  assert.deepEqual(
    Object.keys(privateApi).sort(),
    ['chooseLocation', 'choosePoi', 'chooseWechatAddress', 'getCurrentLocation', 'placeToDetail'],
  );

  /* ---------- 3. seed customer orders (2 delivery paid + 1 pickup paid) ---------- */
  const customerLogin = await api('/api/auth/login', { method: 'POST', body: { code: 'mock:rider-smoke-customer' } });
  assert.equal(customerLogin.status, 200);
  const customerToken = customerLogin.data.session.token;
  const address = await api('/api/addresses', {
    method: 'POST',
    token: customerToken,
    body: { name: '张三', phone: '13900000000', detail: '青岛市市南区测试路1号' },
  });
  assert.equal(address.status, 201);
  async function createPaidOrder(body) {
    const order = await api('/api/orders', { method: 'POST', token: customerToken, body });
    assert.equal(order.status, 201, JSON.stringify(order.data));
    const paid = await api(`/api/orders/${order.data.order.id}/pay`, { method: 'POST', token: customerToken });
    assert.equal(paid.status, 200, JSON.stringify(paid.data));
    assert.equal(paid.data.order.status, 'paid');
    return order.data.order.id;
  }
  const deliveryBody = {
    items: [{ productId: 'a', quantity: 1 }],
    fulfillment: 'delivery',
    schedule: '尽快送达',
    addressId: address.data.address.id,
    note: '放前台',
  };
  const orderA = await createPaidOrder(deliveryBody);
  const orderB = await createPaidOrder(Object.assign({}, deliveryBody, { note: '请打电话' }));
  const pickupOrder = await createPaidOrder({
    items: [{ productId: 'a', quantity: 1 }],
    fulfillment: 'pickup',
    schedule: '尽快送达',
    customer: { nickname: '自取客', phone: '13900000001' },
  });

  /* ---------- 4. rider page: default scope + current location + entry ---------- */
  loginCode = 'mock:rider-smoke-rider';
  const rider = page('rider');
  rider.onLoad({});
  const getCallsBeforePage = getLocationCalls.length;
  await rider.onShow();
  assert.ok(getLocationCalls.length > getCallsBeforePage, '进入骑手端调用 wx.getLocation');
  assert.equal(rider.data.loading, false, rider.data.error);
  assert.equal(rider.data.error, '');
  assert.equal(rider.data.needLogin, false);
  assert.equal(rider.data.activeScope, 'pending');
  assert.equal(rider.data.scopeActive, 0, '默认选中筛选');
  assert.equal(rider.data.scopes[0].id, 'pending');
  assert.equal(rider.data.scopes[0].recommended, true, '默认筛选标出「推荐」');
  assert.equal(rider.data.scopes.filter((scope) => scope.recommended).length, 1);
  assert.equal(rider.data.filtered.length, 2, '骑手端只看到配送单，不包含自取单');
  assert.ok(rider.data.orders.every((order) => order.id !== pickupOrder));
  assert.ok(rider.data.filtered.every((order) => order.riderStatus === 'available' && order.canAccept));
  assert.ok(rider.data.filtered.every((order) => order.customerName === '张三'));
  assert.ok(rider.data.filtered.every((order) => order.customerPhone === '13900000000'));
  assert.ok(rider.data.filtered.every((order) => order.addressDetail.includes('青岛市市南区测试路1号')));
  assert.ok(rider.data.filtered.every((order) => order.itemsText.includes('38元·A招牌套餐')));
  assert.ok(rider.data.filtered.every((order) => order.note === '放前台' || order.note === '请打电话'));
  assert.equal(getLocationCalls.at(-1).type, 'gcj02');
  assert.ok(rider.data.location, '展示当前定位');
  assert.equal(rider.data.location.latitude, 36.067);
  assert.match(rider.data.locationText, /36\.067000, 120\.383000/);
  assert.equal(rider.data.tracking, false, '无进行中订单时不启动轮询');
  assert.equal(rider._pollTimer, null, '无进行中订单时不创建定时器');
  assert.equal(rider.data.locationStatus, 'idle');
  assert.equal(rider.onLocationChange, undefined, '骑手页不再保留持续定位回调');
  const riderId = app.globalData.user.id;
  const riderRow = server.db.one('SELECT * FROM riders WHERE user_id = :id', { id: riderId });
  assert.ok(riderRow && Math.abs(riderRow.last_lat - 36.067) < 1e-6 && Math.abs(riderRow.last_lng - 120.383) < 1e-6, '初始定位已上报服务端');
  assert.ok(rider.data.lastReportedAt);

  rider.callCustomer(ev({ phone: '13900000000' }));
  assert.deepEqual(log.at(-1), ['call', '13900000000']);

  // 「我的」页提供骑手端入口
  const me = page('me');
  await me.load();
  assert.equal(me.data.loggedOut, false);
  assert.ok(me.data.rows.some((row) => row.title === '骑手端' && row.url === '/pages/rider/rider'), '我的页有骑手端入口');

  /* ---------- 5. privacy popup flow ---------- */
  let resolvePrivacy;
  const privacyDisagree = new Promise((resolve) => { resolvePrivacy = resolve; });
  await rider.handlePrivacyRequest(resolvePrivacy);
  assert.equal(rider.data.privacyShow, true);
  assert.equal(rider.data.privacyContractName, '《用户隐私保护指引》');
  rider.onPrivacyDisagree();
  assert.deepEqual(await privacyDisagree, { event: 'disagree' });
  assert.equal(rider.data.privacyShow, false);
  assert.ok(log.some((entry) => entry[0] === 'toast' && /隐私保护指引/.test(entry[1])));
  const privacyAgree = new Promise((resolve) => { resolvePrivacy = resolve; });
  await rider.handlePrivacyRequest(resolvePrivacy);
  assert.equal(rider.data.privacyShow, true);
  rider.onPrivacyAgree();
  assert.deepEqual(await privacyAgree, { buttonId: 'privacy-agree-btn', event: 'agree' });
  assert.equal(rider.data.privacyShow, false);

  /* ---------- 6. location denied blocks accept; success accept starts tracking ---------- */
  locationMode = 'denied';
  await rider.refreshLocation({ silent: false });
  assert.equal(rider.data.locationStatus, 'denied');
  assert.match(rider.data.locationHint, /位置信息/);
  await rider.accept(ev({ id: orderA }));
  assert.equal(server.db.one('SELECT rider_id FROM orders WHERE id = :id', { id: orderA }).rider_id, null, '拒绝定位时不能接单');
  locationMode = 'ok';

  const getCallsBeforeAccept = getLocationCalls.length;
  await rider.accept(ev({ id: orderA }));
  assert.ok(getLocationCalls.length > getCallsBeforeAccept, '接单前重新获取定位');
  const accepted = rider.data.orders.find((order) => order.id === orderA);
  assert.equal(accepted.riderStatus, 'assigned');
  assert.equal(accepted.canPickup, true);
  assert.equal(accepted.canDeliver, false);
  const acceptedRow = server.db.one('SELECT * FROM orders WHERE id = :id', { id: orderA });
  assert.equal(acceptedRow.rider_id, riderId);
  assert.ok(acceptedRow.rider_accepted_at);
  assert.ok(acceptedRow.rider_location_at);
  assert.ok(server.db.one('SELECT COUNT(*) AS n FROM rider_locations WHERE order_id = :id', { id: orderA }).n >= 1);
  assert.equal(rider.data.hasActiveOrder, true);
  assert.equal(rider.data.tracking, true, '接单后自动开启定时轮询');
  assert.equal(rider.data.locationStatus, 'tracking');
  assert.equal(rider.data.locationStatusText, '实时定位中');
  assert.ok(rider._pollTimer, '接单后创建轮询定时器');
  assert.equal(getLocationCalls.at(-1).type, 'gcj02');

  /* ---------- 7. polling updates display + reports server, skips overlaps, tolerates failures ---------- */
  currentLocation = { latitude: 36.068, longitude: 120.384, speed: 3, accuracy: 9, altitude: 10, verticalAccuracy: 0, horizontalAccuracy: 6 };
  const getCallsBeforePoll = getLocationCalls.length;
  const polled = await rider.pollLocation();
  assert.equal(getLocationCalls.length, getCallsBeforePoll + 1);
  assert.equal(getLocationCalls.at(-1).type, 'gcj02', '轮询使用 wx.getLocation(gcj02)');
  assert.equal(polled.latitude, 36.068);
  await wait(250);
  assert.equal(rider.data.location.latitude, 36.068);
  const movedRow = server.db.one('SELECT rider_lat, rider_lng FROM orders WHERE id = :id', { id: orderA });
  assert.ok(Math.abs(movedRow.rider_lat - 36.068) < 1e-6, '轮询定位上报更新订单位置');
  const eventsAfterMove = server.db.one('SELECT COUNT(*) AS n FROM rider_locations WHERE order_id = :id', { id: orderA }).n;

  // 上一次轮询未完成时再次触发应跳过，不能重叠调用 wx.getLocation 或重复上报。
  locationPending = true;
  const overlapCallsBefore = getLocationCalls.length;
  const pollA = rider.pollLocation();
  const pollB = rider.pollLocation();
  assert.equal(pollA, pollB, '轮询进行中再次触发复用同一 Promise');
  assert.equal(getLocationCalls.length, overlapCallsBefore + 1, '上一次未完成时跳过重叠调用');
  assert.ok(pendingLocation, 'getLocation 请求已挂起');
  const pendingOptions = pendingLocation;
  pendingLocation = null;
  locationPending = false;
  pendingOptions.success(Object.assign({}, currentLocation, { latitude: 36.0685 }));
  const overlapResults = await Promise.all([pollA, pollB]);
  assert.equal(overlapResults[0].latitude, 36.0685);
  assert.equal(overlapResults[1].latitude, 36.0685);
  assert.equal(rider.data.location.latitude, 36.0685);
  await wait(250);
  assert.equal(server.db.one('SELECT COUNT(*) AS n FROM rider_locations WHERE order_id = :id', { id: orderA }).n, eventsAfterMove + 1, '重叠轮询只上报一次');

  // 轮询失败时静默容错：不弹错、保留上次定位与定时器，页面仍可继续操作。
  locationMode = 'denied';
  const toastCountBeforePollFail = log.filter((entry) => entry[0] === 'toast').length;
  const failedPoll = await rider.pollLocation();
  assert.equal(failedPoll, null);
  assert.equal(log.filter((entry) => entry[0] === 'toast').length, toastCountBeforePollFail, '轮询失败不弹错误提示');
  assert.equal(rider.data.location.latitude, 36.0685, '轮询失败保留上次定位');
  assert.equal(rider.data.tracking, true);
  assert.ok(rider._pollTimer, '单次轮询失败不清除定时器');
  locationMode = 'ok';

  // 手动刷新定位走 wx.getLocation 并上报，保持实时定位状态。
  currentLocation = { latitude: 36.0688, longitude: 120.3848, speed: 2, accuracy: 8, altitude: 10, verticalAccuracy: 0, horizontalAccuracy: 5 };
  const getCallsBeforeManual = getLocationCalls.length;
  const manualLoc = await rider.refreshLocationTap();
  assert.equal(getLocationCalls.length, getCallsBeforeManual + 1);
  assert.equal(manualLoc.latitude, 36.0688);
  assert.equal(rider.data.location.latitude, 36.0688);
  assert.equal(rider.data.tracking, true);
  assert.equal(rider.data.locationStatus, 'tracking');
  await wait(200);
  assert.ok(Math.abs(server.db.one('SELECT rider_lat FROM orders WHERE id = :id', { id: orderA }).rider_lat - 36.0688) < 1e-6, '手动刷新定位已上报');

  /* ---------- 8. pickup -> delivering ---------- */
  locationMode = 'denied';
  const getCallsBeforeDeniedPickup = getLocationCalls.length;
  await rider.pickup(ev({ id: orderA }));
  assert.ok(getLocationCalls.length > getCallsBeforeDeniedPickup, '取餐前获取定位');
  assert.equal(server.db.one('SELECT picked_up_at FROM orders WHERE id = :id', { id: orderA }).picked_up_at, null, '拒绝定位时不能取餐');
  locationMode = 'ok';

  const getCallsBeforePickup = getLocationCalls.length;
  await rider.pickup(ev({ id: orderA }));
  assert.ok(getLocationCalls.length > getCallsBeforePickup, '取餐前重新获取定位');
  const picked = rider.data.orders.find((order) => order.id === orderA);
  assert.equal(picked.riderStatus, 'delivering');
  assert.equal(picked.canDeliver, true);
  assert.equal(picked.canPickup, false);
  const pickedRow = server.db.one('SELECT picked_up_at FROM orders WHERE id = :id', { id: orderA });
  assert.ok(pickedRow.picked_up_at);
  assert.equal(rider.data.tracking, true);
  rider.pickScope(ev({ index: 1 }));
  assert.equal(rider.data.activeScope, 'delivering');
  assert.equal(rider.data.filtered.length, 1);
  assert.equal(rider.data.filtered[0].id, orderA);

  /* ---------- 9. deliver -> completed + clear polling timer ---------- */
  currentLocation = { latitude: 36.07, longitude: 120.386, speed: 0, accuracy: 8, altitude: 10, verticalAccuracy: 0, horizontalAccuracy: 5 };
  locationMode = 'denied';
  const getCallsBeforeDeniedDeliver = getLocationCalls.length;
  await rider.deliver(ev({ id: orderA }));
  assert.ok(getLocationCalls.length > getCallsBeforeDeniedDeliver, '送达前获取定位');
  assert.notEqual(server.db.one('SELECT status FROM orders WHERE id = :id', { id: orderA }).status, 'completed', '拒绝定位时不能送达');
  assert.equal(rider.data.tracking, true, '送达前定位失败不误停轮询');
  locationMode = 'ok';

  const getCallsBeforeDeliver = getLocationCalls.length;
  await rider.deliver(ev({ id: orderA }));
  assert.ok(getLocationCalls.length > getCallsBeforeDeliver, '送达前重新获取定位');
  const deliveredRow = server.db.one('SELECT status, delivered_at, completed_at, rider_lat FROM orders WHERE id = :id', { id: orderA });
  assert.equal(deliveredRow.status, 'completed');
  assert.ok(deliveredRow.delivered_at && deliveredRow.completed_at);
  assert.ok(Math.abs(deliveredRow.rider_lat - 36.07) < 1e-6, '送达时上报送达定位');
  assert.equal(rider.data.tracking, false, '全部送达后停止轮询');
  assert.equal(rider._pollTimer, null, '全部送达后清除定时器');
  assert.equal(rider.data.hasActiveOrder, false);
  const completedIndex = rider.data.scopes.findIndex((scope) => scope.id === 'completed');
  rider.pickScope(ev({ index: completedIndex }));
  assert.equal(rider.data.filtered.length, 1);
  assert.equal(rider.data.filtered[0].id, orderA);
  assert.equal(rider.data.filtered[0].riderStatus, 'completed');
  assert.equal(rider.data.scopes.find((scope) => scope.id === 'completed').count, 1);

  /* ---------- 10. onHide / onUnload / manual stop clear timer; onShow and manual start restart ---------- */
  await rider.accept(ev({ id: orderB }));
  assert.equal(rider.data.tracking, true, '再次接单重新开启轮询');
  assert.ok(rider._pollTimer);
  rider.onHide();
  assert.equal(rider.data.tracking, false);
  assert.equal(rider._pollTimer, null, '离开页面清除定时器');
  const getCallsAfterHide = getLocationCalls.length;
  await wait(60);
  assert.equal(getLocationCalls.length, getCallsAfterHide, '离开页面后不再轮询定位');
  await rider.onShow();
  assert.equal(rider.data.tracking, true, '回到页面后恢复轮询');
  assert.ok(rider._pollTimer, '回到页面后重建定时器');
  rider.stopTrackingTap();
  assert.equal(rider.data.tracking, false, '手动停止轮询');
  assert.equal(rider._pollTimer, null, '手动停止清除定时器');
  assert.ok(log.some((entry) => entry[0] === 'toast' && /已停止实时定位/.test(entry[1])));
  await rider.startTrackingTap();
  assert.equal(rider.data.tracking, true, '手动开启轮询');
  assert.ok(rider._pollTimer, '手动开启创建定时器');
  rider.onUnload();
  assert.equal(rider.data.tracking, false);
  assert.equal(rider._pollTimer, null, '页面销毁清除定时器');
  const riderToken = app.globalData.token;
  assert.ok(riderToken && riderToken.startsWith('ruyi_'));

  /* ---------- 11. server-side authorization / conflict / location guards ---------- */
  const otherLogin = await api('/api/auth/login', { method: 'POST', body: { code: 'mock:rider-smoke-other' } });
  const otherToken = otherLogin.data.session.token;
  const taken = await api(`/api/rider/orders/${orderB}/accept`, { method: 'POST', token: otherToken, body: { latitude: 36.067, longitude: 120.383, accuracy: 10 } });
  assert.equal(taken.status, 409);
  assert.equal(taken.data.error.code, 'ORDER_TAKEN');
  const notAssigned = await api(`/api/rider/orders/${orderB}/pickup`, { method: 'POST', token: otherToken, body: { latitude: 36.067, longitude: 120.383 } });
  assert.equal(notAssigned.status, 409);
  assert.equal(notAssigned.data.error.code, 'ORDER_NOT_ASSIGNED');
  const wrongOrderLocation = await api('/api/rider/location', { method: 'POST', token: otherToken, body: { orderId: orderB, latitude: 36.067, longitude: 120.383 } });
  assert.equal(wrongOrderLocation.status, 409);
  assert.equal(wrongOrderLocation.data.error.code, 'ORDER_NOT_ASSIGNED');
  const unauth = await api('/api/rider/orders');
  assert.equal(unauth.status, 401);

  // Fresh rider with no reported location cannot accept without location.
  const orderC = await createPaidOrder(Object.assign({}, deliveryBody, { note: '定位校验' }));
  const freshLogin = await api('/api/auth/login', { method: 'POST', body: { code: 'mock:rider-smoke-fresh' } });
  const freshToken = freshLogin.data.session.token;
  const noLocation = await api(`/api/rider/orders/${orderC}/accept`, { method: 'POST', token: freshToken, body: {} });
  assert.equal(noLocation.status, 409);
  assert.equal(noLocation.data.error.code, 'LOCATION_REQUIRED');
  const badLocation = await api(`/api/rider/orders/${orderC}/accept`, { method: 'POST', token: freshToken, body: { latitude: 999, longitude: 120.383 } });
  assert.equal(badLocation.status, 400);
  assert.equal(badLocation.data.error.code, 'INVALID_LOCATION');
  const freshAccept = await api(`/api/rider/orders/${orderC}/accept`, { method: 'POST', token: freshToken, body: { latitude: 36.06, longitude: 120.38, accuracy: 10 } });
  assert.equal(freshAccept.status, 200);
  assert.equal(freshAccept.data.order.riderStatus, 'assigned');
  const cancelled = await api(`/api/orders/${orderC}/cancel`, { method: 'POST', token: customerToken });
  assert.equal(cancelled.status, 200);
  const pickupCancelled = await api(`/api/rider/orders/${orderC}/pickup`, { method: 'POST', token: freshToken, body: { latitude: 36.06, longitude: 120.38 } });
  assert.equal(pickupCancelled.status, 409);
  assert.equal(pickupCancelled.data.error.code, 'ORDER_CANCELLED');
  const freshOrders = await api('/api/rider/orders?scope=pending', { token: freshToken });
  assert.equal(freshOrders.status, 200);
  assert.equal(freshOrders.data.orders.length, 0, '已取消订单不进入待取列表');
  assert.equal(freshOrders.data.counts.cancelled, 1);
  const profile = await api('/api/rider/profile', { token: freshToken });
  assert.equal(profile.status, 200);
  assert.ok(profile.data.rider.id);
  assert.equal(profile.data.rider.location.latitude, 36.06);

  /* ---------- 12. customer order detail: rider location + map + polling ---------- */
  const orderDetailJs = fs.readFileSync(path.join(mpRoot, 'pages/order-detail/order-detail.js'), 'utf8');
  const orderDetailWxml = fs.readFileSync(path.join(mpRoot, 'pages/order-detail/order-detail.wxml'), 'utf8');
  const orderDetailWxss = fs.readFileSync(path.join(mpRoot, 'pages/order-detail/order-detail.wxss'), 'utf8');
  assert.match(orderDetailWxml, /order\.rider/);
  assert.match(orderDetailWxml, /在地图中打开\/导航/);
  assert.match(orderDetailWxml, /bindtap="openRiderLocation"/);
  assert.ok((orderDetailWxml.match(/<map\b/g) || []).length === 1, '骑手卡片内嵌单个原生 map 组件');
  assert.match(orderDetailWxml, /wx:if="\{\{riderLocation \|\| addressLocation\}\}" class="rider-map-wrap"/, '有骑手或收货地址坐标时渲染内嵌地图');
  assert.ok(!orderDetailWxml.includes('wx:if="{{riderMapCenter}}"'), '地图节点不随坐标轮询反复销毁重建');
  assert.match(orderDetailWxml, /<map[\s\S]*latitude="\{\{riderMapCenter\.latitude\}\}"[\s\S]*longitude="\{\{riderMapCenter\.longitude\}\}"/);
  assert.match(orderDetailWxml, /markers="\{\{riderMarkers\}\}"/);
  assert.match(orderDetailWxml, /scale="\{\{riderMapScale\}\}"/, '地图缩放随两点距离动态计算');
  assert.ok(!orderDetailWxml.includes('include-points'), '不再用无内边距的 include-points 覆盖视野');
  assert.match(orderDetailWxml, /class="rider-legend"/, '地图下方展示图例');
  assert.match(orderDetailWxml, /\{\{mapLegendText\}\}/);
  assert.match(orderDetailWxml, /\{\{riderDistanceText\}\}/);
  assert.ok(orderDetailWxml.includes('骑手位置暂未上报，页面会自动刷新'));
  assert.ok(orderDetailWxml.includes('最后更新：{{riderUpdatedText}}'));
  assert.ok(orderDetailWxml.includes('{{riderAccuracyText}}'));
  assert.ok(orderDetailWxss.includes('.rider-card'));
  assert.match(orderDetailWxss, /\.rider-map\s*\{[^}]*width:\s*100%;[^}]*height:\s*240px;/, 'map 组件高度提升到 240px 以容纳定位针');
  assert.match(orderDetailWxss, /\.rider-legend\s*\{/, '图例样式');
  const pngSize = (name) => {
    const buffer = fs.readFileSync(path.join(mpRoot, 'images/ui', name));
    assert.equal(buffer.readUInt32BE(0), 0x89504e47, `${name} PNG 文件头`);
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  };
  assert.deepEqual(pngSize('location-rider.png'), { width: 72, height: 90 }, '骑手定位针图标尺寸 72x90');
  assert.deepEqual(pngSize('location-address.png'), { width: 72, height: 90 }, '收货地址定位针图标尺寸 72x90');
  assert.match(orderDetailJs, /wx\.openLocation/);
  assert.match(orderDetailJs, /setInterval/);
  assert.match(orderDetailJs, /clearInterval/);
  const pollMatch = orderDetailJs.match(/const RIDER_POLL_MS = (\d+);/);
  assert.ok(pollMatch && Number(pollMatch[1]) >= 10000 && Number(pollMatch[1]) <= 15000, '配送中轮询间隔应在 10-15 秒');

  // Unaccepted / preparing-without-rider / completed / cancelled orders never expose a rider location.
  const unacceptedOrder = await createPaidOrder(Object.assign({}, deliveryBody, { note: '未接单' }));
  const unacceptedDetail = await api(`/api/orders/${unacceptedOrder}`, { token: customerToken });
  assert.equal(unacceptedDetail.status, 200);
  assert.equal(unacceptedDetail.data.order.rider, null);
  assert.equal(unacceptedDetail.data.order.riderLocation, null);
  server.db.run("UPDATE orders SET status = 'preparing' WHERE id = :id", { id: unacceptedOrder });
  const preparingNoRider = await api(`/api/orders/${unacceptedOrder}`, { token: customerToken });
  assert.equal(preparingNoRider.data.order.rider, null);
  assert.equal(preparingNoRider.data.order.riderLocation, null);
  server.db.run("UPDATE orders SET status = 'paid' WHERE id = :id", { id: unacceptedOrder });

  const completedDetail = await api(`/api/orders/${orderA}`, { token: customerToken });
  assert.equal(completedDetail.data.order.status, 'completed');
  assert.equal(completedDetail.data.order.rider, null);
  assert.equal(completedDetail.data.order.riderLocation, null);
  const cancelledDetail = await api(`/api/orders/${orderC}`, { token: customerToken });
  assert.equal(cancelledDetail.data.order.status, 'cancelled');
  assert.equal(cancelledDetail.data.order.rider, null);
  assert.equal(cancelledDetail.data.order.riderLocation, null);

  // Accepted rider: own detail returns rider name/status + location (no phone).
  const orderBRow = server.db.one('SELECT * FROM orders WHERE id = :id', { id: orderB });
  assert.equal(orderBRow.rider_id, riderId);
  const activeDetail = await api(`/api/orders/${orderB}`, { token: customerToken });
  assert.equal(activeDetail.status, 200);
  const activeOrder = activeDetail.data.order;
  assert.ok(activeOrder.rider, '骑手接单后订单详情返回骑手信息');
  assert.equal(activeOrder.rider.status, 'assigned');
  assert.equal(activeOrder.rider.name, orderBRow.rider_name);
  assert.equal(activeOrder.rider.phone, undefined, '不暴露骑手手机号');
  assert.ok(activeOrder.address && activeOrder.address.detail, '订单地址快照包含收货地址');
  assert.equal(activeOrder.address.latitude, null, '旧地址无经纬度时订单快照为空');
  assert.equal(activeOrder.address.longitude, null);
  assert.ok(activeOrder.riderLocation, '骑手接单后订单详情返回骑手位置');
  assert.ok(Math.abs(activeOrder.riderLocation.latitude - orderBRow.rider_lat) < 1e-9);
  assert.ok(Math.abs(activeOrder.riderLocation.longitude - orderBRow.rider_lng) < 1e-9);
  assert.equal(activeOrder.riderLocation.accuracy, orderBRow.rider_accuracy);
  assert.equal(activeOrder.riderLocation.updatedAt, orderBRow.rider_location_at);
  assert.ok(!Number.isNaN(Date.parse(activeOrder.riderLocation.updatedAt)));
  assert.equal(activeOrder.riderLocation.phone, undefined);

  // Other users cannot read this order or its rider location; own list stays lightweight.
  const otherDetail = await api(`/api/orders/${orderB}`, { token: otherToken });
  assert.equal(otherDetail.status, 404);
  assert.ok(!JSON.stringify(otherDetail.data).includes('riderLocation'));
  const otherList = await api('/api/orders', { token: otherToken });
  assert.equal(otherList.status, 200);
  assert.equal(otherList.data.orders.length, 0);
  const ownList = await api('/api/orders', { token: customerToken });
  assert.equal(ownList.status, 200);
  const listedB = ownList.data.orders.find((item) => item.id === orderB);
  assert.ok(listedB);
  assert.equal(listedB.riderLocation, undefined, '列表接口不返回骑手位置');
  assert.equal(listedB.rider, undefined);

  // Picked up -> delivering; location also present while status is preparing.
  const pickedB = await api(`/api/rider/orders/${orderB}/pickup`, {
    method: 'POST',
    token: riderToken,
    body: { latitude: 36.071, longitude: 120.389, accuracy: 7 },
  });
  assert.equal(pickedB.status, 200, JSON.stringify(pickedB.data));
  const deliveringDetail = await api(`/api/orders/${orderB}`, { token: customerToken });
  assert.equal(deliveringDetail.data.order.rider.status, 'delivering');
  assert.ok(Math.abs(deliveringDetail.data.order.riderLocation.latitude - 36.071) < 1e-9);
  server.db.run("UPDATE orders SET status = 'preparing' WHERE id = :id", { id: orderB });
  const preparingWithRider = await api(`/api/orders/${orderB}`, { token: customerToken });
  assert.equal(preparingWithRider.data.order.rider.status, 'delivering');
  assert.ok(preparingWithRider.data.order.riderLocation, '备餐中但骑手已接单时也返回骑手位置');
  server.db.run("UPDATE orders SET status = 'paid' WHERE id = :id", { id: orderB });

  const reported = await api('/api/rider/location', {
    method: 'POST',
    token: riderToken,
    body: { orderId: orderB, latitude: 36.075, longitude: 120.392, accuracy: 6 },
  });
  assert.equal(reported.status, 200);

  const riderUser = app.globalData.user;
  app.setSession(customerToken, customerLogin.data.user);
  let detail;
  let detail2;
  try {
    detail = page('order-detail');
    detail.onLoad({ id: orderB });
    await wait(250);
    assert.equal(detail.data.error, '', detail.data.error);
    assert.equal(detail.data.order.id, orderB);
    assert.equal(detail.data.order.rider.status, 'delivering');
    assert.ok(detail.data.riderLocation);
    assert.ok(Math.abs(detail.data.riderLocation.latitude - 36.075) < 1e-9);
    assert.ok(Math.abs(detail.data.riderLocation.longitude - 120.392) < 1e-9);
    assert.equal(detail.data.riderLocation.accuracy, 6);
    assert.ok(detail.data.riderMapCenter, '有骑手位置时生成内嵌地图中心');
    assert.ok(Math.abs(detail.data.riderMapCenter.latitude - 36.075) < 1e-9);
    assert.ok(Math.abs(detail.data.riderMapCenter.longitude - 120.392) < 1e-9);
    assert.ok(Array.isArray(detail.data.riderMarkers) && detail.data.riderMarkers.length === 1, '地图生成骑手 marker');
    const riderMarker = detail.data.riderMarkers[0];
    assert.equal(riderMarker.id, 1, '骑手 marker 使用稳定 id');
    assert.ok(Math.abs(riderMarker.latitude - 36.075) < 1e-9);
    assert.ok(Math.abs(riderMarker.longitude - 120.392) < 1e-9);
    assert.equal(riderMarker.iconPath, '/images/ui/location-rider.png');
    assert.equal(riderMarker.width, 28);
    assert.equal(riderMarker.height, 35);
    assert.deepEqual(riderMarker.anchor, { x: 0.5, y: 1 }, '底部尖端对准坐标');
    assert.match(riderMarker.callout.content, /^骑手/);
    assert.equal(riderMarker.callout.bgColor, '#d91e26', '骑手气泡与红点统一纯色');
    assert.equal(detail.data.riderMapScale, 16, '仅骑手位置时保持默认缩放');
    assert.equal(detail.data.mapLegendText, '红点：骑手');
    assert.equal(detail.data.riderDistanceText, '');
    assert.equal(riderMarker.callout.display, 'ALWAYS', '骑手气泡常显');
    assert.ok(riderMarker.callout.bgColor);
    assert.equal(detail.data.riderStatusText, '骑手配送中');
    assert.match(detail.data.riderUpdatedText, /\d{2}-\d{2} \d{2}:\d{2}/);
    assert.match(detail.data.riderAccuracyText, /6 米/);
    assert.equal(detail.data.riderPolling, true);
    assert.ok(detail._pollTimer, '配送中开启自动刷新定时器');
    assert.equal(detail.data.riderError, '');

    await detail.openRiderLocation();
    const opened = openLocationCalls.at(-1);
    assert.ok(opened, '点击查看骑手位置调用 wx.openLocation');
    assert.ok(Math.abs(opened.latitude - 36.075) < 1e-9);
    assert.ok(Math.abs(opened.longitude - 120.392) < 1e-9);
    assert.equal(opened.scale, 16);
    assert.match(opened.name, /的位置$/);
    assert.ok(opened.address.includes('骑手'));

    // Polling picks up the rider's newer reported position.
    const moved = await api('/api/rider/location', {
      method: 'POST',
      token: riderToken,
      body: { orderId: orderB, latitude: 36.079, longitude: 120.396, accuracy: 5 },
    });
    assert.equal(moved.status, 200);
    await detail.pollRiderLocation();
    assert.ok(Math.abs(detail.data.riderLocation.latitude - 36.079) < 1e-9);
    assert.ok(Math.abs(detail.data.riderLocation.longitude - 120.396) < 1e-9);
    assert.match(detail.data.riderAccuracyText, /5 米/);
    assert.ok(Math.abs(detail.data.riderMapCenter.latitude - 36.079) < 1e-9, '轮询更新地图中心');
    assert.ok(Math.abs(detail.data.riderMapCenter.longitude - 120.396) < 1e-9);
    assert.equal(detail.data.riderMarkers.length, 1);
    assert.equal(detail.data.riderMapScale, 16);
    assert.equal(detail.data.mapLegendText, '红点：骑手');
    assert.equal(detail.data.riderMarkers[0].id, 1, '轮询更新时 marker id 保持不变');
    assert.ok(Math.abs(detail.data.riderMarkers[0].latitude - 36.079) < 1e-9, '轮询更新骑手 marker 坐标');
    assert.ok(Math.abs(detail.data.riderMarkers[0].longitude - 120.396) < 1e-9);
    assert.match(detail.data.riderMarkers[0].callout.content, /骑手/);

    // The openLocation entry keeps working and uses the freshest rider position.
    const callsBeforeLatest = openLocationCalls.length;
    await detail.openRiderLocation();
    assert.equal(openLocationCalls.length, callsBeforeLatest + 1, '保留 openLocation 导航入口');
    assert.ok(Math.abs(openLocationCalls.at(-1).latitude - 36.079) < 1e-9);
    assert.ok(Math.abs(openLocationCalls.at(-1).longitude - 120.396) < 1e-9);

    // Poll failures keep the order detail intact and only flag the rider location.
    const savedId = detail.id;
    detail.id = 'RY_MISSING_ORDER';
    await detail.pollRiderLocation();
    assert.match(detail.data.riderError, /更新失败/);
    assert.equal(detail.data.error, '');
    assert.equal(detail.data.order.id, orderB);
    assert.ok(Math.abs(detail.data.riderLocation.latitude - 36.079) < 1e-9, '失败时保留上次位置');
    assert.ok(Math.abs(detail.data.riderMapCenter.latitude - 36.079) < 1e-9, '失败时保留地图中心');
    assert.ok(Math.abs(detail.data.riderMarkers[0].latitude - 36.079) < 1e-9, '失败时保留地图 marker');
    detail.id = savedId;
    await detail.pollRiderLocation();
    assert.equal(detail.data.riderError, '');
    assert.ok(Math.abs(detail.data.riderLocation.latitude - 36.079) < 1e-9);
    assert.ok(Math.abs(detail.data.riderMapCenter.latitude - 36.079) < 1e-9);

    // Map open failure shows a friendly toast without breaking the page.
    openLocationMode = 'fail';
    const callsBeforeFail = openLocationCalls.length;
    await detail.openRiderLocation();
    assert.equal(openLocationCalls.length, callsBeforeFail + 1);
    assert.ok(log.some((entry) => entry[0] === 'toast' && /地图打开失败/.test(entry[1])));
    assert.ok(detail.data.riderMapCenter, '地图打开失败不影响内嵌地图');
    openLocationMode = 'ok';

    // Hiding the page stops the timer; coming back restarts it.
    detail.onHide();
    assert.equal(detail._pollTimer, null);
    assert.equal(detail.data.riderPolling, false);
    detail.onShow();
    await wait(250);
    assert.ok(detail._pollTimer, '回到页面恢复轮询');
    assert.equal(detail.data.riderPolling, true);
    detail.onUnload();
    assert.equal(detail._pollTimer, null);
    assert.equal(detail.data.riderPolling, false);

    // Rider assigned but no coordinates reported: friendly empty state, no map call.
    const orderE = await createPaidOrder(Object.assign({}, deliveryBody, { note: '无定位' }));
    const acceptedE = await api(`/api/rider/orders/${orderE}/accept`, {
      method: 'POST',
      token: freshToken,
      body: { latitude: 36.06, longitude: 120.38, accuracy: 10 },
    });
    assert.equal(acceptedE.status, 200);
    server.db.run('UPDATE orders SET rider_lat = NULL, rider_lng = NULL, rider_accuracy = NULL, rider_location_at = NULL WHERE id = :id', { id: orderE });
    const noLocDetail = await api(`/api/orders/${orderE}`, { token: customerToken });
    assert.ok(noLocDetail.data.order.rider, '骑手已接单仍返回骑手信息');
    assert.equal(noLocDetail.data.order.riderLocation, null, '骑手位置缺失时返回 null');
    detail2 = page('order-detail');
    detail2.onLoad({ id: orderE });
    await wait(250);
    assert.equal(detail2.data.error, '');
    assert.ok(detail2.data.order.rider);
    assert.equal(detail2.data.riderLocation, null);
    assert.equal(detail2.data.riderMapCenter, null, '位置暂无时不生成地图中心');
    assert.deepEqual(detail2.data.riderMarkers, [], '位置暂无时不生成 marker（不显示空地图）');
    assert.equal(detail2.data.riderMapScale, 16);
    assert.equal(detail2.data.mapLegendText, '');
    assert.equal(detail2.data.riderDistanceText, '');
    assert.equal(detail2.data.riderStatusText, '骑手已接单');
    assert.equal(detail2.data.riderError, '');
    const callsBeforeNoLoc = openLocationCalls.length;
    await detail2.openRiderLocation();
    assert.equal(openLocationCalls.length, callsBeforeNoLoc, '位置暂无时不打开地图');
    assert.ok(log.some((entry) => entry[0] === 'toast' && /骑手位置暂未上报/.test(entry[1])));
    detail2.onUnload();

    // Delivered order: rider location disappears and no polling starts.
    const deliveredB = await api(`/api/rider/orders/${orderB}/deliver`, {
      method: 'POST',
      token: riderToken,
      body: { latitude: 36.08, longitude: 120.4, accuracy: 5 },
    });
    assert.equal(deliveredB.status, 200, JSON.stringify(deliveredB.data));
    const afterDeliver = await api(`/api/orders/${orderB}`, { token: customerToken });
    assert.equal(afterDeliver.data.order.status, 'completed');
    assert.equal(afterDeliver.data.order.rider, null);
    assert.equal(afterDeliver.data.order.riderLocation, null);
    detail2 = page('order-detail');
    detail2.onLoad({ id: orderB });
    await wait(250);
    assert.equal(detail2.data.order.status, 'completed');
    assert.equal(detail2.data.riderLocation, null);
    assert.equal(detail2.data.riderMapCenter, null);
    assert.equal(detail2.data.riderMapScale, 16);
    assert.equal(detail2.data.mapLegendText, '');
    assert.equal(detail2.data.riderDistanceText, '');
    assert.deepEqual(detail2.data.riderMarkers, []);
    assert.equal(detail2.data.riderStatusText, '');
    assert.equal(detail2.data.riderPolling, false);
    assert.equal(detail2._pollTimer, null, '送达后不启动轮询');
    detail2.onUnload();
  } finally {
    if (detail) detail.onUnload();
    if (detail2) detail2.onUnload();
    app.setSession(riderToken, riderUser);
  }

  /* ---------- 13. customer order detail: address marker + midpoint/scale/legend ---------- */
  const coordAddress = await api('/api/addresses', {
    method: 'POST',
    token: customerToken,
    body: {
      name: '王五',
      phone: '13900000002',
      detail: '青岛市市南区沿海路9号',
      latitude: 36.055,
      longitude: 120.375,
    },
  });
  assert.equal(coordAddress.status, 201, JSON.stringify(coordAddress.data));
  assert.equal(coordAddress.data.address.latitude, 36.055);
  assert.equal(coordAddress.data.address.longitude, 120.375);

  const orderF = await createPaidOrder(Object.assign({}, deliveryBody, {
    addressId: coordAddress.data.address.id,
    note: '双标记',
  }));
  const coordOrderDetail = await api(`/api/orders/${orderF}`, { token: customerToken });
  assert.equal(coordOrderDetail.status, 200);
  assert.equal(coordOrderDetail.data.order.address.latitude, 36.055, '下单时快照收货地址纬度');
  assert.equal(coordOrderDetail.data.order.address.longitude, 120.375, '下单时快照收货地址经度');
  const otherCoordDetail = await api(`/api/orders/${orderF}`, { token: otherToken });
  assert.equal(otherCoordDetail.status, 404, '他人不可见订单详情坐标');
  assert.ok(!JSON.stringify(otherCoordDetail.data).includes('36.055'));

  app.setSession(customerToken, customerLogin.data.user);
  let detail3;
  let detail4;
  try {
    // No rider yet: address marker still renders on its own.
    detail3 = page('order-detail');
    detail3.onLoad({ id: orderF });
    await wait(250);
    assert.equal(detail3.data.error, '');
    assert.equal(detail3.data.riderLocation, null);
    assert.ok(detail3.data.addressLocation, '解析订单地址坐标');
    assert.equal(detail3.data.addressLocation.latitude, 36.055);
    assert.equal(detail3.data.addressLocation.longitude, 120.375);
    assert.ok(detail3.data.riderMapCenter);
    assert.equal(detail3.data.riderMapCenter.latitude, 36.055, '只有地址坐标时地图中心取地址');
    assert.equal(detail3.data.riderMapCenter.longitude, 120.375);
    assert.equal(detail3.data.riderMapScale, 16);
    assert.equal(detail3.data.mapLegendText, '蓝点：收货地址');
    assert.equal(detail3.data.riderDistanceText, '');
    assert.equal(detail3.data.riderMarkers.length, 1, '只有地址坐标时仅显示地址 marker');
    const addressOnlyMarker = detail3.data.riderMarkers[0];
    assert.equal(addressOnlyMarker.id, 2, '地址 marker 使用独立稳定 id');
    assert.equal(addressOnlyMarker.title, '收货地址');
    assert.equal(addressOnlyMarker.iconPath, '/images/ui/location-address.png');
    assert.equal(addressOnlyMarker.width, 28);
    assert.equal(addressOnlyMarker.height, 35);
    assert.deepEqual(addressOnlyMarker.anchor, { x: 0.5, y: 1 }, '底部尖端对准坐标');
    assert.ok(Math.abs(addressOnlyMarker.latitude - 36.055) < 1e-9);
    assert.ok(Math.abs(addressOnlyMarker.longitude - 120.375) < 1e-9);
    assert.equal(addressOnlyMarker.callout.content, '收货地址 王五', '气泡只保留「收货地址 + 收货人」');
    assert.ok(!addressOnlyMarker.callout.content.includes('沿海路9号'), '详细地址不进气泡');
    assert.equal(addressOnlyMarker.callout.bgColor, '#1f6feb', '地址气泡与蓝点统一纯色');
    assert.equal(addressOnlyMarker.callout.display, 'ALWAYS');
    assert.equal(detail3.data.riderPolling, false);
    assert.equal(detail3._pollTimer, null);
    const callsBeforeNoRider = openLocationCalls.length;
    await detail3.openRiderLocation();
    assert.equal(openLocationCalls.length, callsBeforeNoRider, '无骑手位置时不打开地图');
    assert.ok(log.some((entry) => entry[0] === 'toast' && /骑手位置暂未上报/.test(entry[1])));
    detail3.onUnload();
    detail3 = null;

    // Rider accepts and reports a position: both markers, midpoint center, computed scale + legend.
    const acceptedF = await api(`/api/rider/orders/${orderF}/accept`, {
      method: 'POST',
      token: freshToken,
      body: { latitude: 36.06, longitude: 120.38, accuracy: 10 },
    });
    assert.equal(acceptedF.status, 200, JSON.stringify(acceptedF.data));
    detail4 = page('order-detail');
    detail4.onLoad({ id: orderF });
    await wait(250);
    assert.equal(detail4.data.error, '');
    assert.ok(detail4.data.riderLocation);
    assert.ok(detail4.data.addressLocation);
    assert.equal(detail4.data.riderMarkers.length, 2, '同时生成骑手与收货地址 marker');
    const riderMarkerF = detail4.data.riderMarkers.find((marker) => marker.id === 1);
    const addressMarkerF = detail4.data.riderMarkers.find((marker) => marker.id === 2);
    assert.ok(riderMarkerF && addressMarkerF);
    assert.ok(Math.abs(riderMarkerF.latitude - 36.06) < 1e-9);
    assert.ok(Math.abs(riderMarkerF.longitude - 120.38) < 1e-9);
    assert.equal(riderMarkerF.iconPath, '/images/ui/location-rider.png');
    assert.equal(riderMarkerF.width, 28);
    assert.equal(riderMarkerF.height, 35);
    assert.deepEqual(riderMarkerF.anchor, { x: 0.5, y: 1 }, '底部尖端对准坐标');
    assert.match(riderMarkerF.callout.content, /^骑手( \S+)?$/);
    assert.ok(Math.abs(addressMarkerF.latitude - 36.055) < 1e-9);
    assert.ok(Math.abs(addressMarkerF.longitude - 120.375) < 1e-9);
    assert.equal(addressMarkerF.iconPath, '/images/ui/location-address.png');
    assert.equal(addressMarkerF.width, 28);
    assert.equal(addressMarkerF.height, 35);
    assert.deepEqual(addressMarkerF.anchor, { x: 0.5, y: 1 }, '底部尖端对准坐标');
    assert.equal(addressMarkerF.callout.content, '收货地址 王五');
    assert.ok(!addressMarkerF.callout.content.includes('沿海路9号'));
    assert.ok(Math.abs(detail4.data.riderMapCenter.latitude - 36.0575) < 1e-9, '两点中点作为地图中心');
    assert.ok(Math.abs(detail4.data.riderMapCenter.longitude - 120.3775) < 1e-9);
    assert.equal(detail4.data.riderMapScale, 14, '按两点距离计算缩放并留出边距');
    assert.equal(detail4.data.mapLegendText, '红点：骑手 · 蓝点：收货地址');
    assert.equal(detail4.data.riderDistanceText, '距收货地址约 715 米');
    assert.match(detail4.data.riderUpdatedText, /\d{2}-\d{2} \d{2}:\d{2}/);
    assert.match(detail4.data.riderAccuracyText, /10 米/);
    assert.equal(detail4.data.riderPolling, true);

    // Polling moves the rider marker while the address marker stays visible.
    const movedF = await api('/api/rider/location', {
      method: 'POST',
      token: freshToken,
      body: { orderId: orderF, latitude: 36.065, longitude: 120.385, accuracy: 7 },
    });
    assert.equal(movedF.status, 200);
    await detail4.pollRiderLocation();
    assert.equal(detail4.data.riderMarkers.length, 2, '轮询后仍同时保留两个 marker');
    const movedRiderMarker = detail4.data.riderMarkers.find((marker) => marker.id === 1);
    const keptAddressMarker = detail4.data.riderMarkers.find((marker) => marker.id === 2);
    assert.ok(Math.abs(movedRiderMarker.latitude - 36.065) < 1e-9);
    assert.ok(Math.abs(movedRiderMarker.longitude - 120.385) < 1e-9);
    assert.ok(Math.abs(keptAddressMarker.latitude - 36.055) < 1e-9);
    assert.equal(keptAddressMarker.callout.content, '收货地址 王五');
    assert.ok(Math.abs(detail4.data.riderMapCenter.latitude - 36.06) < 1e-9, '轮询后中心随两点中点更新');
    assert.ok(Math.abs(detail4.data.riderMapCenter.longitude - 120.38) < 1e-9);
    assert.equal(detail4.data.riderMapScale, 13, '轮询后按新距离重算缩放');
    assert.equal(detail4.data.mapLegendText, '红点：骑手 · 蓝点：收货地址');
    assert.equal(detail4.data.riderDistanceText, '距收货地址约 1.4 公里');
    assert.match(detail4.data.riderAccuracyText, /7 米/);
    const callsBeforeNavF = openLocationCalls.length;
    await detail4.openRiderLocation();
    assert.equal(openLocationCalls.length, callsBeforeNavF + 1);
    assert.ok(Math.abs(openLocationCalls.at(-1).latitude - 36.065) < 1e-9, '导航仍指向骑手最新位置');
    assert.ok(Math.abs(openLocationCalls.at(-1).longitude - 120.385) < 1e-9);
  } finally {
    if (detail3) detail3.onUnload();
    if (detail4) detail4.onUnload();
    app.setSession(riderToken, riderUser);
  }

  /* ---------- 14. cancelling the last active order clears the polling timer ---------- */
  const orderH = await createPaidOrder(Object.assign({}, deliveryBody, { note: '取消停止轮询' }));
  const riderCancel = page('rider');
  riderCancel.onLoad({});
  await riderCancel.onShow();
  assert.equal(riderCancel._pollTimer, null);
  await riderCancel.accept(ev({ id: orderH }));
  assert.equal(riderCancel.data.hasActiveOrder, true);
  assert.equal(riderCancel.data.tracking, true);
  assert.ok(riderCancel._pollTimer);
  const cancelH = await api(`/api/orders/${orderH}/cancel`, { method: 'POST', token: customerToken });
  assert.equal(cancelH.status, 200);
  await riderCancel.load({ locate: false });
  assert.equal(riderCancel.data.hasActiveOrder, false);
  assert.equal(riderCancel.data.tracking, false, '全部订单取消后停止轮询');
  assert.equal(riderCancel._pollTimer, null, '全部订单取消后清除定时器');
  riderCancel.onUnload();

  console.log('Rider workbench & location polling smoke test passed');
} finally {
  await server.shutdown();
}
