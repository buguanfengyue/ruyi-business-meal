const { request, ensureLogin } = require('../../utils/request');
const { money, formatTime, isToday, toast } = require('../../utils/format');
const { isLoggedOutError, goLogin } = require('../../utils/auth');

Page({
  data: {
    scopes: [
      { id: 'today', label: '今日订单' },
      { id: 'booking', label: '预订单' },
      { id: 'all', label: '全部' },
    ],
    scopeActive: 0,
    tabs: [
      { id: 'all', label: '全部' },
      { id: 'pending_payment', label: '待支付' },
      { id: 'paid', label: '待接单' },
      { id: 'preparing', label: '备餐中' },
      { id: 'completed', label: '已完成' },
      { id: 'cancelled', label: '已取消' },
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
    const scope = this.data.scopes[this.data.scopeActive];
    const tab = this.data.tabs[this.data.active];
    let list = this.data.orders;

    if (scope.id === 'today') list = list.filter((o) => o.isToday);
    else if (scope.id === 'booking') list = list.filter((o) => !o.isToday);

    if (tab.id !== 'all') list = list.filter((o) => o.status === tab.id);

    let emptyText = '暂无订单';
    if (scope.id === 'today') emptyText = '今天还没有订单';
    else if (scope.id === 'booking') emptyText = '暂无预订单';
    else emptyText = '您当前还没有订单';
    if (tab.id !== 'all' && !list.length) emptyText = `暂无「${tab.label}」订单`;

    // 「全部」日期范围 + 状态「全部」时展示再来一单
    const showReorder = scope.id === 'all' && tab.id === 'all';

    this.setData({ filtered: list, emptyText, showReorder });
  },

  pickScope(e) {
    this.setData({ scopeActive: Number(e.currentTarget.dataset.index), active: 0 });
    this.applyFilter();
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
});
