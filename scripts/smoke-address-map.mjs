// Address coordinates + customer order-detail map smoke test.
// Covers mini-program address page coordinate capture (chooseLocation / choosePoi),
// WeChat import (no coordinates), order snapshot/API visibility, and the two-marker
// map (flat teardrop pins + midpoint/scale/legend) plus legacy order compatibility.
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
const openLocationCalls = [];
let loginCode = 'address-map-customer';
const placeByMap = { name: '如一门店旁', address: '青岛市市南区测试路1号', latitude: 36.061, longitude: 120.381 };
const placeByPoi = { name: '沿海路9号', address: '青岛市市南区沿海路', latitude: 36.062, longitude: 120.382 };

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
  navigateTo: ({ url }) => log.push(['navigateTo', url]),
  redirectTo: ({ url }) => log.push(['redirectTo', url]),
  switchTab: ({ url }) => log.push(['switchTab', url]),
  navigateBack: () => log.push(['navigateBack']),
  showToast: ({ title }) => log.push(['toast', title]),
  showModal: ({ success }) => success && success({ confirm: true }),
  setNavigationBarTitle: () => {},
  stopPullDownRefresh: () => {},
  showShareMenu: () => {},
  onNeedPrivacyAuthorization: () => {},
  getPrivacySetting: ({ success }) => success({ needAuthorization: false, privacyContractName: '《用户隐私保护指引》' }),
  openPrivacyContract: () => {},
  getLocation: ({ success }) => success({ latitude: 36.06, longitude: 120.38 }),
  chooseLocation: ({ success }) => success(Object.assign({}, placeByMap)),
  choosePoi: ({ success }) => success(Object.assign({}, placeByPoi)),
  chooseAddress: ({ success }) => success({
    userName: '微信导入',
    telNumber: '13900000000',
    provinceName: '山东省',
    cityName: '青岛市',
    countyName: '市南区',
    detailInfo: '测试路1号',
  }),
  openLocation: (options) => {
    openLocationCalls.push({ latitude: options.latitude, longitude: options.longitude, name: options.name, address: options.address });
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
for (const name of ['addresses', 'order-detail']) {
  current = name;
  loadCjs(path.join(mpRoot, 'pages', name, `${name}.js`));
}

const wait = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));
const ev = (dataset = {}, value) => ({ currentTarget: { dataset }, detail: { value } });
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
  /* ---------- 1. address page: map selection saves coordinates ---------- */
  const addresses = page('addresses');
  await addresses.load();
  assert.equal(addresses.data.error, undefined);
  assert.equal(addresses.data.addresses.length, 0);
  addresses.startAdd();
  assert.equal(addresses.data.form.latitude, null);
  assert.equal(addresses.data.form.longitude, null);

  await addresses.useCurrentLocation();
  assert.match(addresses.data.form.detail, /青岛市市南区测试路1号/);
  assert.equal(addresses.data.form.latitude, 36.061);
  assert.equal(addresses.data.form.longitude, 120.381);
  addresses.onInput(ev({ field: 'name' }, '赵六'));
  addresses.onInput(ev({ field: 'phone' }, '13900000000'));
  await addresses.save();
  await wait();
  assert.equal(addresses.data.addresses.length, 1);
  const mapped = addresses.data.addresses[0];
  assert.equal(mapped.name, '赵六');
  assert.equal(mapped.latitude, 36.061, '地图选点坐标随地址保存并读回');
  assert.equal(mapped.longitude, 120.381);

  // 周边地点 choosePoi coordinates are also captured.
  addresses.startAdd();
  await addresses.choosePlace();
  assert.match(addresses.data.form.detail, /沿海路9号/);
  assert.equal(addresses.data.form.latitude, 36.062);
  assert.equal(addresses.data.form.longitude, 120.382);

  // WeChat import has no coordinates: keep them empty instead of stale ones.
  await addresses.importWechat();
  await wait(10);
  assert.equal(addresses.data.form.latitude, null);
  assert.equal(addresses.data.form.longitude, null);
  assert.match(addresses.data.form.detail, /山东省青岛市市南区测试路1号/);
  addresses.onInput(ev({ field: 'name' }, '微信导入'));
  addresses.onInput(ev({ field: 'phone' }, '13900000000'));
  await addresses.save();
  await wait();
  assert.equal(addresses.data.addresses.length, 2);
  const imported = addresses.data.addresses.find((item) => item.name === '微信导入');
  assert.ok(imported);
  assert.equal(imported.latitude, null, '微信导入无坐标时为空');
  assert.equal(imported.longitude, null);
  // Legacy/empty address rows never break the save/read path.
  assert.equal(imported.detail, '山东省青岛市市南区测试路1号');

  // Invalid or missing coordinates from a place are ignored safely.
  addresses.startAdd();
  addresses.applyPlace({ name: '无坐标地点', address: '某路' });
  assert.equal(addresses.data.form.latitude, null);
  addresses.applyPlace({ name: '错误坐标', address: '某路', latitude: 120, longitude: 200 });
  assert.equal(addresses.data.form.latitude, null);
  assert.equal(addresses.data.form.longitude, null);

  /* ---------- 2. order snapshot + order detail visibility ---------- */
  const token = app.globalData.token;
  assert.ok(token && token.startsWith('ruyi_'));
  const orderResp = await api('/api/orders', {
    method: 'POST',
    token,
    body: {
      items: [{ productId: 'a', quantity: 1 }],
      fulfillment: 'delivery',
      schedule: '尽快送达',
      addressId: mapped.id,
      note: 'address-map',
    },
  });
  assert.equal(orderResp.status, 201, JSON.stringify(orderResp.data));
  const orderId = orderResp.data.order.id;
  assert.equal(orderResp.data.order.address.latitude, 36.061, '下单快照地址纬度');
  assert.equal(orderResp.data.order.address.longitude, 120.381);
  const paid = await api(`/api/orders/${orderId}/pay`, { method: 'POST', token });
  assert.equal(paid.status, 200, JSON.stringify(paid.data));
  const detailResp = await api(`/api/orders/${orderId}`, { token });
  assert.equal(detailResp.status, 200);
  assert.equal(detailResp.data.order.address.latitude, 36.061, '订单详情返回本人地址坐标');
  assert.equal(detailResp.data.order.address.longitude, 120.381);
  const otherLogin = await api('/api/auth/login', { method: 'POST', body: { code: 'mock:address-map-other' } });
  const otherDetail = await api(`/api/orders/${orderId}`, { token: otherLogin.data.session.token });
  assert.equal(otherDetail.status, 404, '他人不可见订单坐标');
  assert.ok(!JSON.stringify(otherDetail.data).includes('36.061'));

  /* ---------- 3. order-detail map: rider + address markers ---------- */
  const riderLogin = await api('/api/auth/login', { method: 'POST', body: { code: 'mock:address-map-rider' } });
  const riderToken = riderLogin.data.session.token;
  const accepted = await api(`/api/rider/orders/${orderId}/accept`, {
    method: 'POST',
    token: riderToken,
    body: { latitude: 36.063, longitude: 120.383, accuracy: 8 },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));

  const detail = page('order-detail');
  detail.onLoad({ id: orderId });
  await wait(250);
  assert.equal(detail.data.error, '');
  assert.equal(detail.data.riderMarkers.length, 2, '有骑手位置与地址坐标时显示两个 marker');
  const riderMarker = detail.data.riderMarkers.find((marker) => marker.id === 1);
  const addressMarker = detail.data.riderMarkers.find((marker) => marker.id === 2);
  assert.ok(riderMarker && addressMarker);
  assert.ok(Math.abs(riderMarker.latitude - 36.063) < 1e-9);
  assert.equal(riderMarker.iconPath, '/images/ui/location-rider.png');
  assert.equal(riderMarker.width, 28);
  assert.equal(riderMarker.height, 35);
  assert.deepEqual(riderMarker.anchor, { x: 0.5, y: 1 }, '底部尖端对准坐标');
  assert.equal(riderMarker.callout.bgColor, '#d91e26');
  assert.match(riderMarker.callout.content, /^骑手( \S+)?$/);
  assert.ok(Math.abs(addressMarker.latitude - 36.061) < 1e-9);
  assert.ok(Math.abs(addressMarker.longitude - 120.381) < 1e-9);
  assert.equal(addressMarker.iconPath, '/images/ui/location-address.png');
  assert.equal(addressMarker.width, 28);
  assert.equal(addressMarker.height, 35);
  assert.deepEqual(addressMarker.anchor, { x: 0.5, y: 1 }, '底部尖端对准坐标');
  assert.equal(addressMarker.callout.bgColor, '#1f6feb');
  assert.equal(addressMarker.callout.content, '收货地址 赵六', '地址气泡只保留「收货地址 + 收货人」');
  assert.ok(!addressMarker.callout.content.includes('青岛市市南区测试路1号'), '详细地址不进气泡');
  assert.ok(Math.abs(detail.data.riderMapCenter.latitude - 36.062) < 1e-9, '地图中心取两点中点');
  assert.ok(Math.abs(detail.data.riderMapCenter.longitude - 120.382) < 1e-9);
  assert.equal(detail.data.riderMapScale, 15, '按两点距离计算缩放');
  assert.equal(detail.data.mapLegendText, '红点：骑手 · 蓝点：收货地址');
  assert.equal(detail.data.riderDistanceText, '距收货地址约 286 米');
  // Reported ~400m scenario: midpoint center + scale keeps both markers inside padded viewport.
  const reportedRider = { latitude: 30.6581, longitude: 104.0669 };
  const reportedAddress = { latitude: 30.656, longitude: 104.0705 };
  const reportedView = detail.computeMapView(reportedRider, reportedAddress);
  assert.ok(Math.abs(reportedView.center.latitude - 30.65705) < 1e-9);
  assert.ok(Math.abs(reportedView.center.longitude - 104.0687) < 1e-9);
  assert.equal(reportedView.scale, 15);
  assert.equal(detail.formatDistance(detail.distanceMeters(reportedRider, reportedAddress)), '距收货地址约 416 米');
  assert.match(detail.data.riderUpdatedText, /\d{2}-\d{2} \d{2}:\d{2}/);
  assert.match(detail.data.riderAccuracyText, /8 米/);
  const callsBefore = openLocationCalls.length;
  await detail.openRiderLocation();
  assert.equal(openLocationCalls.length, callsBefore + 1);
  assert.ok(Math.abs(openLocationCalls.at(-1).latitude - 36.063) < 1e-9, '导航仍指向骑手位置');
  // Invalid coordinates are ignored; string coordinates normalize safely.
  assert.equal(detail.normalizeAddressLocation({ latitude: 'bad', longitude: 120 }), null);
  assert.equal(detail.normalizeAddressLocation({ latitude: 91, longitude: 120 }), null);
  assert.equal(detail.normalizeAddressLocation({ latitude: '36.05', longitude: '120.37' }).latitude, 36.05);
  detail.onUnload();

  /* ---------- 4. legacy order snapshot without coordinates ---------- */
  const legacyResp = await api('/api/orders', {
    method: 'POST',
    token,
    body: {
      items: [{ productId: 'a', quantity: 1 }],
      fulfillment: 'delivery',
      schedule: '尽快送达',
      addressId: imported.id,
      note: 'legacy-address',
    },
  });
  assert.equal(legacyResp.status, 201, JSON.stringify(legacyResp.data));
  const legacyId = legacyResp.data.order.id;
  assert.equal(legacyResp.data.order.address.latitude, null);
  await api(`/api/orders/${legacyId}/pay`, { method: 'POST', token });
  // Simulate a historical order row stored before latitude/longitude existed.
  server.db.run('UPDATE orders SET address_json = :json WHERE id = :id', {
    id: legacyId,
    json: JSON.stringify({ id: imported.id, name: '微信导入', phone: '13900000000', detail: '山东省青岛市市南区测试路1号' }),
  });
  const acceptedLegacy = await api(`/api/rider/orders/${legacyId}/accept`, {
    method: 'POST',
    token: riderToken,
    body: { latitude: 36.064, longitude: 120.384, accuracy: 9 },
  });
  assert.equal(acceptedLegacy.status, 200, JSON.stringify(acceptedLegacy.data));
  const legacyDetail = page('order-detail');
  legacyDetail.onLoad({ id: legacyId });
  await wait(250);
  assert.equal(legacyDetail.data.error, '', '历史订单缺坐标不报错');
  assert.equal(legacyDetail.data.addressLocation, null);
  assert.equal(legacyDetail.data.riderMarkers.length, 1, '历史订单仅显示骑手 marker');
  assert.equal(legacyDetail.data.riderMarkers[0].id, 1);
  assert.equal(legacyDetail.data.riderMarkers[0].title, '骑手');
  assert.equal(legacyDetail.data.riderMarkers[0].iconPath, '/images/ui/location-rider.png');
  assert.equal(legacyDetail.data.riderMarkers[0].width, 28);
  assert.equal(legacyDetail.data.riderMarkers[0].height, 35);
  assert.deepEqual(legacyDetail.data.riderMarkers[0].anchor, { x: 0.5, y: 1 });
  assert.ok(legacyDetail.data.riderMapCenter);
  assert.equal(legacyDetail.data.riderMapScale, 16);
  assert.equal(legacyDetail.data.mapLegendText, '红点：骑手');
  assert.equal(legacyDetail.data.riderDistanceText, '');
  legacyDetail.onUnload();

  const wxml = fs.readFileSync(path.join(mpRoot, 'pages/order-detail/order-detail.wxml'), 'utf8');
  assert.match(wxml, /scale="\{\{riderMapScale\}\}"/);
  assert.ok(!wxml.includes('include-points'));
  assert.match(wxml, /markers="\{\{riderMarkers\}\}"/);
  assert.match(wxml, /\{\{mapLegendText\}\}/);
  assert.match(wxml, /\{\{riderDistanceText\}\}/);
  assert.match(wxml, /\{\{order\.address\.name\}\} \{\{order\.address\.detail\}\}/, '详细地址仍保留在页面文字');
  assert.ok(wxml.includes('骑手位置暂未上报'));

  console.log('Address coordinates & order-detail map smoke test passed');
} finally {
  await server.shutdown();
}
