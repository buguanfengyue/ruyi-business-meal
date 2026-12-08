const { request, ensureLogin } = require('../../utils/request');
const { money, formatTime, isToday, toast } = require('../../utils/format');
const { isLoggedOutError, goLogin } = require('../../utils/auth');

Page({
  data: {
    tabs: [
      { id: 'today', label: '我的订单' },
      { id: 'booking', label: '预订单' },
      { id: 'all', label: '全部' },
    ],
    active: 0,
    orders: [],
    filtered: [],
    loading: true,
    error: '',
    needLogin: false,
    showReorder: false,
    emptyText: '今天还没有订单',
  },

  onShow() { return this.load(); },

  onPullDownRefresh() { return this.load().finally(() => wx.stopPullDownRefresh()); },

  async load() {
    try {
      await ensureLogin();
      const data = await request('/api/orders');
      const orders = data.orders.map((o) => Object.assign({}, o, {
        summary: o.items.map((i) => `${i.name}×${i.quantity}`).join('、'),
        count: o.items.reduce((s, i) => s + i.quantity, 0),
        totalText: money(o.totals.total),
        timeText: formatTime(o.createdAt),
        isToday: isToday(o.createdAt),
      }));
      this.setData({ orders, loading: false, error: '', needLogin: false });
      this.applyFilter();
    } catch (error) {
      if (isLoggedOutError(error)) {
        this.setData({ loading: false, needLogin: true, orders: [], filtered: [], error: '' });
        return;
      }
      this.setData({ loading: false, error: error.message });
    }
  },

  goAuth() { goLogin(); },

  applyFilter() {
    const tab = this.data.tabs[this.data.active];
    let filtered = this.data.orders;
    let emptyText = '暂无订单';
    let showReorder = false;
    if (tab.id === 'today') {
      filtered = this.data.orders.filter((o) => o.isToday);
      emptyText = '今天还没有订单';
    } else if (tab.id === 'booking') {
      filtered = this.data.orders.filter((o) => !o.isToday);
      emptyText = '暂无预订单（非当日订单会出现在这里）';
    } else {
      showReorder = true;
      emptyText = '您当前还没有订单';
    }
    this.setData({ filtered, emptyText, showReorder });
  },

  pickTab(e) {
    this.setData({ active: Number(e.currentTarget.dataset.index) });
    this.applyFilter();
  },

  open(e) { wx.navigateTo({ url: `/pages/order-detail/order-detail?id=${e.currentTarget.dataset.id}` }); },

  reorder(e) {
    const id = e.currentTarget.dataset.id;
    const order = this.data.orders.find((o) => o.id === id);
    if (!order || !order.items || !order.items.length) return toast('订单商品不可用');
    const app = getApp();
    order.items.forEach((i) => app.updateCart(i.productId, i.quantity));
    toast('已加入购物袋');
    wx.navigateTo({ url: '/pages/menu/menu' });
  },

  goMenu() { wx.navigateTo({ url: '/pages/menu/menu' }); },
  goMall() { wx.navigateTo({ url: '/pages/menu/menu' }); },
  goCoupons() { wx.navigateTo({ url: '/pages/coupons/coupons' }); },
  goBookings() { wx.navigateTo({ url: '/pages/bookings/bookings' }); },
});
