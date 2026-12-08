const { request, ensureLogin } = require('../../utils/request');
const { money, maskPhone, toast } = require('../../utils/format');

Page({
  data: {
    user: getApp().globalData.user || null,
    phoneText: '',
    rows: [],
    loggedOut: false,
    error: '',
    showProfile: false,
    nickname: '',
    savingNick: false,
    memberName: '会员中心',
    storePhone: getApp().globalData.storePhone,
  },

  onShow() { this.load(); },

  async load() {
    this.setData({ error: '' });
    try {
      await ensureLogin();
      const { user } = await request('/api/me');
      getApp().setUser(user);
      this.present(user);
      this.setData({ loggedOut: false });
    } catch (error) {
      if (error.code === 'LOGGED_OUT') {
        this.setData({
          loggedOut: true,
          user: null,
          phoneText: '未登录',
          rows: [],
          memberName: '会员中心',
        });
        return;
      }
      this.setData({ error: error.message || '网络异常' });
      toast(error.message);
    }
  },

  present(user) {
    this.setData({
      user,
      phoneText: maskPhone(user.phone),
      memberName: (user.member && user.member.name) || '会员中心',
      storePhone: getApp().globalData.storePhone,
      rows: [
        { title: '我的积分', value: `${user.points || 0}分`, url: '/pages/points/points', icon: '/images/ui/points.png' },
        { title: '我的订单', value: '', url: '/pages/orders/orders', tab: true, icon: '/images/tab/orders.png' },
        { title: '我的券包', value: user.availableCoupons ? `${user.availableCoupons}张可用` : '', url: '/pages/coupons/coupons', icon: '/images/ui/quan.png' },
        { title: '我的预约', value: '', url: '/pages/bookings/bookings', icon: '/images/ui/location.png' },
        { title: '我的地址', value: '', url: '/pages/addresses/addresses', icon: '/images/ui/location.png' },
        { title: '微信授权 / 手机号', value: user.phone ? '' : '未绑定', url: '/pages/auth/auth', icon: '/images/ui/phone.png' },
      ],
    });
  },

  go(e) {
    const { url, tab } = e.currentTarget.dataset;
    if (tab) wx.switchTab({ url });
    else wx.navigateTo({ url });
  },

  goAuth() { wx.navigateTo({ url: '/pages/auth/auth' }); },

  callStore() { getApp().callStore(); },

  tapProfile() {
    if (this.data.loggedOut || !this.data.user) return this.goAuth();
    this.setData({
      showProfile: true,
      nickname: this.data.user.nickname && this.data.user.nickname !== '未授权' ? this.data.user.nickname : '',
    });
  },
  onNickname(e) { this.setData({ nickname: e.detail.value }); },
  skipProfile() { this.setData({ showProfile: false }); },
  noop() {},

  async saveNickname() {
    const nickname = this.data.nickname.trim();
    if (!nickname) return toast('请通过微信昵称组件填写');
    this.setData({ savingNick: true });
    try {
      const data = await request('/api/session/register', { method: 'POST', data: { nickname } });
      getApp().setUser(data.user);
      this.present(data.user);
      this.setData({ savingNick: false });
      toast('昵称已更新');
    } catch (error) {
      this.setData({ savingNick: false });
      toast(error.message);
    }
  },

  async onGetPhoneNumber(event) {
    const code = event.detail && event.detail.code;
    if (!code) return toast('未获得微信手机号授权');
    try {
      const data = await request('/api/auth/phone', { method: 'POST', data: { code } });
      getApp().setUser(data.user);
      this.present(data.user);
      this.setData({ showProfile: false });
      toast('手机号已绑定');
    } catch (error) {
      toast(error.message || '手机号绑定失败');
    }
  },

  async logout() {
    try {
      await request('/api/auth/logout', { method: 'POST' });
    } catch (_) { /* local clear still needed */ }
    getApp().clearSession();
    getApp().clearCart();
    wx.setStorageSync('ruyiLoggedOut', 1);
    toast('已退出登录');
    this.setData({ user: null, phoneText: '未登录', rows: [], loggedOut: true });
    wx.switchTab({ url: '/pages/home/home' });
  },

  deleteAccount() {
    wx.showModal({
      title: '注销账号',
      content: '注销后将匿名化您的个人信息并清空地址。有未完成订单时无法注销。此操作不可撤销。',
      confirmText: '确认注销',
      confirmColor: '#d91e26',
      success: async ({ confirm }) => {
        if (!confirm) return;
        try {
          await request('/api/me', { method: 'DELETE' });
          getApp().clearSession();
          getApp().clearCart();
          wx.removeStorageSync('ruyiLoggedOut');
          toast('账号已注销');
          wx.switchTab({ url: '/pages/home/home' });
        } catch (error) {
          toast(error.message);
        }
      },
    });
  },
});
