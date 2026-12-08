const env = require('./config/env');

App({
  globalData: {
    apiBase: env.apiBase,
    authMode: env.mode,
    token: '',
    user: null,
    // { [productId]: quantity }, shared by menu/checkout and persisted.
    cart: {},
    // Set when the app is opened from a friend's invite share.
    inviterId: '',
    storePhone: '15805320100',
    bootstrapCache: null,
  },

  onLaunch(options) {
    this.globalData.inviterId = (options && options.query && options.query.inviter) || '';
    this.globalData.token = wx.getStorageSync('ruyiToken') || '';
    this.globalData.user = wx.getStorageSync('ruyiUser') || null;
    this.globalData.cart = wx.getStorageSync('ruyiCart') || {};
    wx.showShareMenu({ withShareTicket: true, menus: ['shareAppMessage', 'shareTimeline'] });
    this.setupPrivacy();
  },

  /**
   * 微信要求：getPhoneNumber 等隐私接口必须先取得用户对《用户隐私保护指引》的同意。
   * 不注册这个回调时，接口会直接以 errno 112 失败，而且不会弹任何窗。
   * 这里把授权请求转给当前页面，由页面上的 privacy-popup 组件承接用户操作。
   */
  setupPrivacy() {
    if (typeof wx.onNeedPrivacyAuthorization !== 'function') return;
    wx.onNeedPrivacyAuthorization((resolve) => {
      const pages = getCurrentPages();
      const page = pages[pages.length - 1];
      if (page && typeof page.handlePrivacyRequest === 'function') {
        page.handlePrivacyRequest(resolve);
        return;
      }
      // 没有页面能承接时按拒绝处理，避免原生接口一直挂起。
      resolve({ event: 'disagree' });
      wx.showToast({ title: '请在授权页完成隐私授权', icon: 'none' });
    });
  },

  onShow(options) {
    // Hot start from a share card: remember the inviter for the next login.
    const inviter = options && options.query && options.query.inviter;
    if (inviter) this.globalData.inviterId = inviter;
  },

  setSession(token, user) {
    this.globalData.token = token || '';
    wx.setStorageSync('ruyiToken', this.globalData.token);
    if (user) this.setUser(user);
  },

  setUser(user) {
    const prev = this.globalData.user;
    const changed = !prev || !user
      || prev.id !== user.id
      || prev.phone !== user.phone
      || prev.registered !== user.registered
      || (prev.member && prev.member.level) !== (user.member && user.member.level);
    this.globalData.user = user;
    wx.setStorageSync('ruyiUser', user);
    // Drop guest/stale bootstrap so home/menu see the new identity immediately.
    if (changed) this.globalData.bootstrapCache = null;
  },

  clearSession() {
    this.globalData.token = '';
    this.globalData.user = null;
    this.globalData.bootstrapCache = null;
    wx.removeStorageSync('ruyiToken');
    wx.removeStorageSync('ruyiUser');
  },

  updateCart(productId, delta) {
    const cart = Object.assign({}, this.globalData.cart);
    const next = Math.min(99, Math.max(0, (cart[productId] || 0) + delta));
    if (next) cart[productId] = next;
    else delete cart[productId];
    this.globalData.cart = cart;
    wx.setStorageSync('ruyiCart', cart);
    return cart;
  },

  /** 联系商家: opens the system dialer with the store number pre-filled. */
  callStore() {
    const phoneNumber = this.globalData.storePhone;
    wx.makePhoneCall({
      phoneNumber,
      fail(err) {
        // User tapped cancel in the dialer sheet: nothing to do.
        if (err && /cancel/.test(err.errMsg || '')) return;
        wx.setClipboardData({ data: phoneNumber });
      },
    });
  },

  clearCart() {
    this.globalData.cart = {};
    wx.setStorageSync('ruyiCart', {});
  },
});
