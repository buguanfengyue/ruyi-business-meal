const { maskPhone, displayNickname } = require('../../utils/format');
const { getBootstrap } = require('../../utils/bootstrap');
const { inviteShareMessage, storeShareMessage } = require('../../utils/share');

Page({
  data: {
    loading: true,
    error: '',
    user: getApp().globalData.user || null,
    store: null,
    accountName: '未登录',
    phoneText: '点击快速登录',
    avatarUrl: wx.getStorageSync('ruyiAvatar') || '',
  },

  onShow() { this.load(); },

  onPullDownRefresh() {
    this.load(true).finally(() => wx.stopPullDownRefresh());
  },

  onShareAppMessage(e) {
    if (e.from === 'button' && e.target && e.target.dataset && e.target.dataset.share === 'invite') {
      return inviteShareMessage();
    }
    return storeShareMessage();
  },

  async load(force) {
    this.setData({ error: '' });
    try {
      const data = await getBootstrap({ force: Boolean(force), allowGuest: true });
      const loggedOut = Boolean(wx.getStorageSync('ruyiLoggedOut'));
      const user = loggedOut ? null : data.user;
      this.setData({
        loading: false,
        user,
        store: data.store,
        avatarUrl: wx.getStorageSync('ruyiAvatar') || '',
        accountName: user ? displayNickname(user.nickname) : '未登录',
        phoneText: loggedOut
          ? '点击快速登录'
          : (user && user.phone ? maskPhone(user.phone) : '已登录 · 可完善手机号'),
      });
    } catch (error) {
      this.setData({ loading: false, error: error.message || '网络异常，请重试' });
    }
  },

  goMenu() { wx.navigateTo({ url: '/pages/menu/menu' }); },
  goAccount() {
    if (!this.data.user || wx.getStorageSync('ruyiLoggedOut')) {
      wx.navigateTo({ url: '/pages/auth/auth' });
      return;
    }
    wx.switchTab({ url: '/pages/me/me' });
  },
  goInfo(e) { wx.navigateTo({ url: `/pages/info/info?kind=${e.currentTarget.dataset.kind}` }); },
  goPage(e) { wx.navigateTo({ url: e.currentTarget.dataset.url }); },
  goInvitePage() { wx.navigateTo({ url: '/pages/invite/invite' }); },
  callStore() { getApp().callStore(); },
});
