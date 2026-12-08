const { getBootstrap } = require('../../utils/bootstrap');

const PAGES = {
  wechat: {
    title: '老板微信',
    text: '添加老板微信，咨询定制餐与配送安排。',
    image: '/images/ui/boss-wechat-qr.jpg',
    imageMode: 'aspectFit',
    showStore: true,
  },
  certs: {
    title: '资质认证',
    text: '青岛如一国餐饮管理有限公司：食品安全管理体系认证、质量管理体系认证。',
    image: '/images/products/certs.jpg',
    imageMode: 'widthFix',
    showStore: false,
  },
};

Page({
  data: {
    title: '',
    text: '',
    icon: '',
    image: '',
    imageMode: 'aspectFit',
    showStore: false,
    store: null,
    hoursText: '',
    company: '青岛如一国餐饮管理有限公司',
  },

  async onLoad(query) {
    const info = PAGES[query.kind] || {
      title: '功能暂未开放',
      text: '该功能暂未开放，如有需要请联系商家。',
      image: '/images/empty/content.png',
      imageMode: 'aspectFit',
      showStore: false,
    };
    wx.setNavigationBarTitle({ title: info.title });
    this.setData({
      title: info.title,
      text: info.text,
      icon: info.icon || '',
      image: info.image || '',
      imageMode: info.imageMode || 'aspectFit',
      showStore: Boolean(info.showStore),
    });
    if (info.showStore) await this.loadStore();
  },

  async loadStore() {
    try {
      const data = await getBootstrap({ allowGuest: true });
      const store = data.store || {};
      const hours = store.hours || {};
      const hoursText = hours.open && hours.close ? `${hours.open} - ${hours.close}` : '';
      this.setData({ store, hoursText });
    } catch (_) {
      this.setData({
        store: { name: '如一商务餐', phone: getApp().globalData.storePhone || '15805320100' },
        hoursText: '',
      });
    }
  },

  previewQr() {
    if (!this.data.image) return;
    wx.previewImage({ urls: [this.data.image], current: this.data.image });
  },

  callStore() { getApp().callStore(); },
});
