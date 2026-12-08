const { request, ensureLogin } = require('../../utils/request');
const { money, formatTime, isToday, toast } = require('../../utils/format');
const { isLoggedOutError, goLogin } = require('../../utils/auth');
const { ORDER_MODULES, goModule } = require('../../utils/modules');

const CLOSED = new Set(['completed', 'cancelled']);

Page({
  data: {
    modules: ORDER_MODULES,
    moduleActive: 'orders',
    scopes: [
      { id: 'today', label: '今日订单' },
      { id: 'booking', label: '预订单' },
    ],
    scopeActive: 0,
    orders: [],
    filtered: [],
    loading: true,
    error: '',
    needLogin: false,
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
        closed: CLOSED.has(o.status),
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
    const scope = this.data.scopes[this.data.scopeActive];
    let list = this.data.orders;
    // 今日订单：当天；预订单：非当天且未完结（历史进「我的」）
    if (scope.id === 'today') {
      list = list.filter((o) => o.isToday);
    } else {
      list = list.filter((o) => !o.isToday && !o.closed);
    }
    this.setData({
      filtered: list,
      emptyText: scope.id === 'today' ? '今天还没有订单' : '暂无预订单',
    });
  },

  pickModule(e) {
    const id = e.currentTarget.dataset.id;
    if (id === 'orders') return;
    goModule(id);
  },

  pickScope(e) {
    this.setData({ scopeActive: Number(e.currentTarget.dataset.index) });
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
});
