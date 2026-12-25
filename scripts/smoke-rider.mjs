// Rider workbench + realtime location smoke test.
// Runs the mini-program page logic against a live in-memory API with stubbed
// wx.getLocation / startLocationUpdate / onLocationChange, covering success,
// denial, cancel, unsupported, privacy popup, accept/pickup/deliver and stop.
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
const startLocationCalls = [];
const stopLocationCalls = [];
let locationListeners = [];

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
    if (locationMode === 'ok') {
      options.success(Object.assign({}, currentLocation));
      return;
    }
    options.fail(failLocation());
  },
  startLocationUpdate: (options) => {
    startLocationCalls.push({ type: options.type });
    if (locationMode === 'ok') {
      if (options.success) options.success({});
      return;
    }
    options.fail(failLocation());
  },
  onLocationChange: (listener) => { locationListeners.push(listener); },
  offLocationChange: (listener) => { locationListeners = locationListeners.filter((item) => item !== listener); },
  stopLocationUpdate: (options) => {
    stopLocationCalls.push(Date.now());
    if (options && options.success) options.success({});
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
for (const name of ['rider', 'me']) {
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
  for (const name of ['chooseAddress', 'chooseLocation', 'choosePoi', 'getLocation', 'startLocationUpdate', 'onLocationChange']) {
    assert.ok(appJson.requiredPrivateInfos.includes(name), `requiredPrivateInfos 应包含 ${name}`);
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
  assert.match(riderJsSource, /startLocationTracking/);
  assert.ok(!fs.readFileSync(path.join(mpRoot, 'utils/private-api.js'), 'utf8').includes('wx.getFuzzyLocation'));

  /* ---------- 2. private-api wrappers: getLocation / tracking ---------- */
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
  const changes = [];
  const handle = await privateApi.startLocationTracking((res) => changes.push(res), { type: 'gcj02' });
  assert.equal(startLocationCalls.at(-1).type, 'gcj02');
  assert.equal(locationListeners.length, 1);
  for (const listener of [...locationListeners]) {
    listener({ latitude: 36.071, longitude: 120.391, speed: 2, accuracy: 10, horizontalAccuracy: 6 });
  }
  assert.equal(changes.length, 1);
  assert.equal(changes[0].latitude, 36.071);
  const stopsBefore = stopLocationCalls.length;
  handle.stop();
  handle.stop();
  assert.equal(locationListeners.length, 0, 'stop 应移除 onLocationChange 监听');
  assert.equal(stopLocationCalls.length, stopsBefore + 1, 'stop 应调用 wx.stopLocationUpdate 且幂等');
  locationMode = 'denied';
  await assert.rejects(privateApi.startLocationTracking(() => {}, { type: 'gcj02' }), (err) => err.code === 'denied');
  assert.equal(locationListeners.length, 0, '持续定位被拒后不应残留监听');
  locationMode = 'ok';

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
  const startCallsBeforePage = startLocationCalls.length;
  await rider.onShow();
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
  assert.equal(rider.data.tracking, false, '无进行中订单时不开持续定位');
  assert.equal(startLocationCalls.length, startCallsBeforePage);
  assert.equal(rider.data.locationStatus, 'idle');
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

  await rider.accept(ev({ id: orderA }));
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
  assert.equal(rider.data.tracking, true, '接单后自动开启持续定位');
  assert.equal(rider.data.locationStatus, 'tracking');
  assert.equal(startLocationCalls.at(-1).type, 'gcj02');
  assert.equal(locationListeners.length, 1);

  /* ---------- 7. onLocationChange updates display + reports server (throttled) ---------- */
  currentLocation = { latitude: 36.068, longitude: 120.384, speed: 3, accuracy: 9, altitude: 10, verticalAccuracy: 0, horizontalAccuracy: 6 };
  for (const listener of [...locationListeners]) listener(Object.assign({}, currentLocation));
  await wait(250);
  assert.equal(rider.data.location.latitude, 36.068);
  const movedRow = server.db.one('SELECT rider_lat, rider_lng FROM orders WHERE id = :id', { id: orderA });
  assert.ok(Math.abs(movedRow.rider_lat - 36.068) < 1e-6, '实时定位上报更新订单位置');
  const eventsAfterMove = server.db.one('SELECT COUNT(*) AS n FROM rider_locations WHERE order_id = :id', { id: orderA }).n;
  for (const listener of [...locationListeners]) listener(Object.assign({}, currentLocation, { latitude: 36.0685 }));
  await wait(120);
  assert.equal(server.db.one('SELECT COUNT(*) AS n FROM rider_locations WHERE order_id = :id', { id: orderA }).n, eventsAfterMove, '8 秒内节流上报');

  /* ---------- 8. pickup -> delivering ---------- */
  await rider.pickup(ev({ id: orderA }));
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

  /* ---------- 9. deliver -> completed + stop tracking ---------- */
  currentLocation = { latitude: 36.07, longitude: 120.386, speed: 0, accuracy: 8, altitude: 10, verticalAccuracy: 0, horizontalAccuracy: 5 };
  const stopsBeforeDeliver = stopLocationCalls.length;
  await rider.deliver(ev({ id: orderA }));
  const deliveredRow = server.db.one('SELECT status, delivered_at, completed_at, rider_lat FROM orders WHERE id = :id', { id: orderA });
  assert.equal(deliveredRow.status, 'completed');
  assert.ok(deliveredRow.delivered_at && deliveredRow.completed_at);
  assert.ok(Math.abs(deliveredRow.rider_lat - 36.07) < 1e-6, '送达时上报送达定位');
  assert.equal(rider.data.tracking, false, '全部送达后停止实时定位');
  assert.equal(locationListeners.length, 0);
  assert.ok(stopLocationCalls.length > stopsBeforeDeliver);
  assert.equal(rider.data.hasActiveOrder, false);
  const completedIndex = rider.data.scopes.findIndex((scope) => scope.id === 'completed');
  rider.pickScope(ev({ index: completedIndex }));
  assert.equal(rider.data.filtered.length, 1);
  assert.equal(rider.data.filtered[0].id, orderA);
  assert.equal(rider.data.filtered[0].riderStatus, 'completed');
  assert.equal(rider.data.scopes.find((scope) => scope.id === 'completed').count, 1);

  /* ---------- 10. onHide / onUnload stop ongoing tracking; onShow restarts ---------- */
  await rider.accept(ev({ id: orderB }));
  assert.equal(rider.data.tracking, true, '再次接单重新开启实时定位');
  const stopsBeforeHide = stopLocationCalls.length;
  rider.onHide();
  assert.equal(rider.data.tracking, false);
  assert.equal(locationListeners.length, 0, '离开页面停止监听');
  assert.ok(stopLocationCalls.length > stopsBeforeHide);
  await rider.onShow();
  assert.equal(rider.data.tracking, true, '回到页面后恢复持续定位');
  assert.equal(locationListeners.length, 1);
  rider.onUnload();
  assert.equal(rider.data.tracking, false);
  assert.equal(locationListeners.length, 0, '页面销毁停止监听');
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

  console.log('Rider workbench & realtime location smoke test passed');
} finally {
  await server.shutdown();
}
