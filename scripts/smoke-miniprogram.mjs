// Runs the native mini-program page logic against a live API by stubbing the
// `wx` / `App` / `Page` / `getApp` runtime in Node. It cannot check WXML
// rendering, but it exercises every page's JS and the full customer flow.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.mjs';
import { createApp } from '../server/app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'miniprogram');
// The repo is "type": "module", so load the mini-program's CommonJS files
// with a tiny module loader instead of Node's resolver.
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
const modals = [];
let loginCode = 'harness-code';
let tapIndex = 0;
globalThis.wx = {
  getStorageSync: (k) => storage[k] ?? '',
  setStorageSync: (k, v) => { storage[k] = JSON.parse(JSON.stringify(v)); },
  login: ({ success }) => success({ code: loginCode }),
  request: ({ url, method, data, header, success, fail }) => {
    fetch(url, { method, headers: header, body: method && method !== 'GET' && data ? JSON.stringify(data) : undefined })
      .then(async (r) => success({ statusCode: r.status, data: await r.json() }))
      .catch((e) => fail({ errMsg: e.message }));
  },
  navigateTo: ({ url }) => log.push(['navigateTo', url]),
  redirectTo: ({ url }) => log.push(['redirectTo', url]),
  switchTab: ({ url }) => log.push(['switchTab', url]),
  navigateBack: () => log.push(['navigateBack']),
  showToast: ({ title }) => log.push(['toast', title]),
  showModal: ({ title, content, success }) => {
    modals.push({ title, content });
    if (typeof success === 'function') success({ confirm: true });
  },
  showActionSheet: ({ success }) => success({ tapIndex }),
  setClipboardData: ({ data }) => log.push(['clipboard', data]),
  setNavigationBarTitle: () => {},
  stopPullDownRefresh: () => {},
  makePhoneCall: ({ phoneNumber }) => log.push(['call', phoneNumber]),
  requestPayment: () => { throw new Error('mock mode must not call wx.requestPayment'); },
  showShareMenu: () => {},
  previewImage: ({ urls }) => log.push(['preview', urls && urls[0]]),
  chooseAddress: ({ success }) => success({
    userName: '张三',
    telNumber: '13900000000',
    provinceName: '山东省',
    cityName: '青岛市',
    countyName: '市南区',
    detailInfo: '测试路1号',
  }),
  chooseLocation: ({ success }) => success({ name: '如一门店旁', address: '青岛市市南区测试路 1 号', latitude: 36.06, longitude: 120.38 }),
  // 模拟「周边地点」接口未开通：调用方应自动退回地图选点。
  choosePoi: ({ fail }) => fail({ errMsg: 'choosePoi:fail no permission' }),
  getFuzzyLocation: ({ success }) => success({ latitude: 36.06, longitude: 120.38 }),
  onNeedPrivacyAuthorization: () => {},
  getPrivacySetting: ({ success }) => success({ needAuthorization: false, privacyContractName: '《用户隐私保护指引》' }),
  openPrivacyContract: () => {},
  removeStorageSync: (k) => { delete storage[k]; },
  reLaunch: ({ url }) => log.push(['reLaunch', url]),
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
    for (const [k, v] of Object.entries(patch)) {
      const parts = k.split('.');
      let o = this.data;
      while (parts.length > 1) o = o[parts.shift()];
      o[parts[0]] = v;
    }
  };
  return inst;
}

loadCjs(path.join(root, 'app.js'));
app.onLaunch({ query: {} });
app.globalData.apiBase = apiBase;
for (const p of ['home', 'menu', 'checkout', 'orders', 'mall', 'order-detail', 'order-history', 'me', 'coupons', 'addresses', 'info', 'auth', 'member', 'invite', 'points', 'bookings']) {
  current = p;
  loadCjs(path.join(root, 'pages', p, `${p}.js`));
}
const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const ev = (dataset = {}, value) => ({ currentTarget: { dataset }, detail: { value } });

try {
  const home = page('home');
  await home.load();
  assert.equal(home.data.error, '', home.data.error);
  assert.ok(app.globalData.token.startsWith('ruyi_'));

  const menu = page('menu');
  await menu.onLoad();
  assert.equal(menu.data.list.length, 5);
  menu.pickCat(ev({ id: 'set98' })); assert.equal(menu.data.list.length, 1);
  menu.onSearch(ev({}, '58元')); await wait(200); assert.equal(menu.data.list.length, 1);
  menu.onSearch(ev({}, '')); await wait(200);
  menu.pickCat(ev({ id: 'recommend' }));
  menu.add(ev({ id: 'a' })); menu.add(ev({ id: 'a' })); menu.add(ev({ id: 'b' }));
  assert.equal(menu.data.count, 3);
  assert.equal(menu.data.qtyMap.a, 2);
  assert.ok(typeof menu.onShareAppMessage().path === 'string');
  menu.goCheckout();
  assert.deepEqual(log.at(-1), ['navigateTo', '/pages/checkout/checkout']);
  menu.callStore(); assert.deepEqual(log.at(-1), ['call', '15805320100']);

  const addresses = page('addresses');
  await addresses.load();
  addresses.startAdd();
  await addresses.useCurrentLocation();
  assert.match(addresses.data.form.detail, /青岛市市南区测试路/);
  // 周边地点接口无权限时应自动回退到地图选点，而不是整个操作失败。
  await addresses.choosePlace();
  assert.match(addresses.data.form.detail, /如一门店旁/);
  addresses.importWechat();
  await wait();
  assert.equal(addresses.data.form.phone, '13900000000');
  assert.match(addresses.data.form.detail, /山东省青岛市市南区测试路1号/);
  await addresses.handlePrivacyRequest(() => {});
  assert.equal(addresses.data.privacyShow, true);
  addresses.onPrivacyDisagree();
  assert.equal(addresses.data.privacyShow, false);
  addresses.onInput(ev({ field: 'name' }, '李四'));
  addresses.onInput(ev({ field: 'phone' }, '13900000000'));
  await addresses.save(); await wait();
  assert.equal(addresses.data.addresses.length, 1);

  const checkout = page('checkout');
  checkout.onLoad(); checkout.onShow(); await wait(300);
  assert.equal(checkout.data.quote.totalText, '131.32');
  assert.ok(checkout.data.addressId, '自动选中地址');
  assert.equal(checkout.data.couponText, '2张可用');
  checkout.chooseCoupon();
  assert.equal(checkout.data.showCoupons, true);
  checkout.pickCoupon(ev({ id: checkout.data.coupons[0].id }));
  await wait(200);
  assert.equal(checkout.data.quote.totalText, '121.32');
  checkout.onSchedule({ detail: { value: '2' } });
  await checkout.submit();
  const redirect = log.at(-1);
  assert.equal(redirect[0], 'redirectTo');
  assert.deepEqual(app.globalData.cart, {});
  const orderId = redirect[1].split('id=')[1];

  const detail = page('order-detail');
  detail.onLoad({ id: orderId }); await wait();
  assert.equal(detail.data.order.canPay, true);
  assert.ok(detail.data.order.payLabel.includes('去支付') || detail.data.order.payLabel === '提交订单');
  await detail.pay();
  assert.equal(detail.data.order.status, 'paid');
  tapIndex = 0;
  detail.contactMerchant(); assert.deepEqual(log.at(-1), ['call', '15805320100']);
  tapIndex = 1;
  detail.contactMerchant(); assert.deepEqual(log.at(-1), ['navigateTo', '/pages/info/info?kind=wechat']);

  const info = page('info');
  info.onLoad({ kind: 'wechat' });
  info.previewQr();
  assert.deepEqual(log.at(-1), ['preview', '/images/ui/boss-wechat-qr.jpg']);

  const me = page('me');
  await me.load();
  assert.match(me.data.user.nickname, /^Guest[0-9A-F]{4}$/);
  assert.equal(me.data.memberName, '白银会员');

  // Guest / logged-out state (logout UI removed from 我的): clear session locally.
  getApp().clearSession();
  getApp().clearCart();
  storage.ruyiLoggedOut = 1;
  assert.equal(storage.ruyiLoggedOut, 1);
  assert.deepEqual(app.globalData.cart, {});
  assert.equal(app.globalData.token, '');
  await me.load();
  assert.equal(me.data.loggedOut, true);
  // Guest home must populate bootstrapCache so the next login can prove invalidation.
  const guestHome = page('home');
  await guestHome.load();
  assert.ok(app.globalData.bootstrapCache);
  assert.equal(guestHome.data.user, null);
  // Explicit login from auth page clears the flag and guest cache.
  const auth = page('auth');
  await auth.login();
  assert.equal(storage.ruyiLoggedOut, undefined);
  assert.ok(app.globalData.token);
  assert.equal(app.globalData.bootstrapCache, null);
  const homeAfterLogin = page('home');
  await homeAfterLogin.load();
  assert.ok(homeAfterLogin.data.user && homeAfterLogin.data.user.id);

  const ordersLoggedOut = page('orders');
  storage.ruyiLoggedOut = 1;
  app.globalData.token = '';
  app.globalData.user = null;
  await ordersLoggedOut.load();
  assert.equal(ordersLoggedOut.data.needLogin, true);
  storage.ruyiLoggedOut = undefined;
  await auth.login();

  const member = page('member');
  await member.load();
  assert.equal(member.data.view.name, '白银会员');
  member.onSwipe({ detail: { current: 1 } });
  assert.equal(member.data.view.discountText, '9.5折');

  const points = page('points');
  await points.onShow();
  assert.equal(points.data.data.points, 121);

  const coupons = page('coupons');
  coupons.onLoad({}); await coupons.onShow();
  assert.equal(coupons.data.list.length, 1);
  coupons.gift();
  assert.equal(coupons.data.showGiftPick, true);
  assert.ok(coupons.data.giftOptions.length);
  await coupons.pickGift(ev({ id: coupons.data.giftOptions[0].id }));
  await wait(200);
  const giftCode = coupons.data.giftCode;
  assert.ok(giftCode);
  assert.equal(coupons.onShareAppMessage({}).path, `/pages/coupons/coupons?claim=${giftCode}`);

  const invite = page('invite');
  await invite.onShow();
  assert.equal(invite.onShareAppMessage().path, '/pages/home/home?inviter=demo-user');
  const homeShare = page('home');
  assert.equal(homeShare.onShareAppMessage({ from: 'button', target: { dataset: { share: 'invite' } } }).path, '/pages/home/home?inviter=demo-user');

  // A friend opens the share card (hot start with ?inviter) and claims the gift.
  app.globalData.token = '';
  app.onShow({ query: { inviter: 'demo-user' } });
  loginCode = 'mock:buddy';
  const friendHome = page('home');
  await friendHome.load();
  assert.equal(friendHome.data.user.availableCoupons, 1, '新用户获得邀新券');
  const claim = page('coupons');
  claim.onLoad({ claim: giftCode }); await claim.onShow(); await wait(200);
  assert.equal(claim.data.all.filter((c) => c.status === 'available').length, 2, '通过分享链接领取转赠券');

  // Back to the first user; an expired token re-logins transparently.
  loginCode = 'harness-code';
  app.globalData.token = 'ruyi_expired';
  const inviteAgain = page('invite');
  await inviteAgain.onShow();
  assert.equal(inviteAgain.data.data.invited.length, 1);
  assert.ok(inviteAgain.onShareAppMessage().path.includes('inviter='));
  const ordersPage = page('orders');
  await ordersPage.load();
  assert.deepEqual(ordersPage.data.modules.map((m) => m.label), ['我的订单', '商城', '优惠券']);
  assert.equal(ordersPage.data.scopes[0].label, '今日订单');
  assert.equal(ordersPage.data.scopes[1].label, '预订单');
  ordersPage.pickScope(ev({ index: 0 }));
  assert.ok(ordersPage.data.filtered.every((o) => o.isToday));
  ordersPage.pickScope(ev({ index: 1 }));
  assert.ok(ordersPage.data.filtered.every((o) => !o.isToday && !o.closed));
  const history = page('order-history');
  await history.onShow();
  assert.ok(Array.isArray(history.data.orders));
  const mall = page('mall');
  await mall.onShow();
  assert.equal(mall.data.moduleActive, 'mall');

  // 手机号授权：新用户不带手机号 → 页面回调 → /api/auth/phone 写入；
  // 授权被拒时必须把微信原始 errMsg 展示出来，而不是静默失败。
  loginCode = 'mock:phoneuser';
  getApp().clearSession();
  const phoneAuth = page('auth');
  await phoneAuth.login();
  assert.equal(phoneAuth.data.user.phone, '', '新用户初始不应带手机号');
  await phoneAuth.onGetPhoneNumber({ detail: { code: 'page-phone-code' } });
  assert.equal(phoneAuth.data.user.phone, '15805320100');
  assert.equal(getApp().globalData.user.phone, '15805320100');
  await phoneAuth.onGetPhoneNumber({ detail: { errMsg: 'getPhoneNumber:fail no permission' } });
  assert.match(phoneAuth.data.message, /no permission/);

  // 「我的」页独立绑定手机号入口：不依赖同步微信资料弹窗。
  loginCode = 'mock:mephone';
  getApp().clearSession();
  const mePhone = page('me');
  await mePhone.load();
  assert.equal(mePhone.data.loggedOut, false);
  assert.equal(mePhone.data.user.phone, '', '新用户初始不应带手机号');
  assert.equal(mePhone.data.phoneBound, false, '未绑定手机号时显示绑定引导');
  assert.equal(mePhone.data.phoneText, '未绑定');
  const meWxml = fs.readFileSync(path.join(root, 'pages/me/me.wxml'), 'utf8');
  assert.match(meWxml, /绑定手机号/);
  assert.match(meWxml, /class="row bind-phone-btn"[\s\S]*?open-type="getPhoneNumber"[\s\S]*?bindgetphonenumber="onGetPhoneNumber"/, '入口使用原生手机号授权按钮');

  // 沿用隐私弹窗流程：onNeedPrivacyAuthorization 转交到页面后可同意或拒绝。
  let privacyAction = null;
  mePhone.handlePrivacyRequest((action) => { privacyAction = action; });
  assert.equal(mePhone.data.privacyShow, true);
  mePhone.onPrivacyDisagree();
  assert.equal(mePhone.data.privacyShow, false);
  assert.equal(privacyAction.event, 'disagree');
  mePhone.handlePrivacyRequest((action) => { privacyAction = action; });
  mePhone.onPrivacyAgree();
  assert.equal(mePhone.data.privacyShow, false);
  assert.equal(privacyAction.event, 'agree');

  // 微信授权被拒（无 code）：展示失败原因，不改变绑定状态。
  await mePhone.onGetPhoneNumber({ detail: { errMsg: 'getPhoneNumber:fail user deny' } });
  assert.match(modals.at(-1).content, /getPhoneNumber:fail user deny/);
  assert.equal(mePhone.data.user.phone, '');
  assert.equal(mePhone.data.phoneBound, false);

  // 服务端绑定失败：提示错误信息，不写入手机号。
  const realRequest = wx.request;
  wx.request = (opts) => {
    if (opts.url.endsWith('/api/auth/phone')) {
      opts.success({ statusCode: 502, data: { error: { code: 'WECHAT_API_ERROR', message: '微信接口调用失败（40029）' } } });
      return;
    }
    return realRequest(opts);
  };
  await mePhone.onGetPhoneNumber({ detail: { code: 'me-phone-error' } });
  wx.request = realRequest;
  assert.equal(mePhone.data.user.phone, '');
  assert.equal(mePhone.data.phoneBound, false);
  assert.deepEqual(log.at(-1), ['toast', '微信接口调用失败（40029）']);

  // 绑定成功：服务端 /api/auth/phone 写入，页面显示脱敏号码并持久化到 session/storage。
  await mePhone.onGetPhoneNumber({ detail: { code: 'me-phone-code' } });
  assert.equal(mePhone.data.user.phone, '15805320100');
  assert.equal(mePhone.data.phoneBound, true, '绑定成功后显示已绑定状态');
  assert.equal(mePhone.data.phoneText, '158****0100');
  assert.equal(getApp().globalData.user.phone, '15805320100');
  assert.equal(storage.ruyiUser.phone, '15805320100');
  const meServer = await fetch(`${apiBase}/api/me`, { headers: { authorization: `Bearer ${app.globalData.token}` } });
  assert.equal((await meServer.json()).user.phone, '15805320100');
  const mePhoneReload = page('me');
  await mePhoneReload.load();
  assert.equal(mePhoneReload.data.phoneBound, true);
  assert.equal(mePhoneReload.data.phoneText, '158****0100');

  // 白屏修复回归：/api/me 首次返回 user:null 时强制重新登录再取，不抛错。
  loginCode = 'mock:nullme';
  getApp().clearSession();
  const realMeRequest = wx.request;
  let nullMeOnce = true;
  wx.request = (opts) => {
    if (opts.url.endsWith('/api/me') && nullMeOnce) {
      nullMeOnce = false;
      opts.success({ statusCode: 200, data: { user: null, authenticated: false } });
      return;
    }
    return realMeRequest(opts);
  };
  const meAfterNull = page('me');
  await meAfterNull.load();
  wx.request = realMeRequest;
  assert.equal(meAfterNull.data.error, '');
  assert.equal(meAfterNull.data.loggedOut, false);
  assert.ok(meAfterNull.data.user && meAfterNull.data.user.id === 'mock_nullme');

  console.log('Mini-program page logic smoke test passed');
} finally {
  await server.shutdown();
}
