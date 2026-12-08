const { request } = require('../../utils/request');
const { money, formatTime, toast } = require('../../utils/format');
const { isLoggedOutError, goLogin } = require('../../utils/auth');

const CLOSED = new Set(['completed', 'cancelled']);

Page({
  data: { orders: [], loading: true, needLogin: false, error: '' },
  onShow() { return this.load(); },

  async load() {
    if (!this.data.orders.length && !this.data.error) this.setData({ loading: true, error: '' });
    else this.setData({ error: '' });
    try {
      const data = await request('/api/orders');
      const orders = data.orders
        .filter((o) => CLOSED.has(o.status))
        .map((o) => Object.assign({}, o, {
          summary: o.items.map((i) => `${i.name}×${i.quantity}`).join('、'),
          totalText: money(o.totals.total),
          timeText: formatTime(o.createdAt),
        }));
      this.setData({ orders, loading: false, needLogin: false, error: '' });
    } catch (error) {
      if (isLoggedOutError(error)) {
        this.setData({ loading: false, needLogin: true, orders: [], error: '' });
        return;
      }
      this.setData({ loading: false, error: error.message || '网络异常，请重试' });
    }
  },

  goAuth() { goLogin(); },
  open(e) { wx.navigateTo({ url: `/pages/order-detail/order-detail?id=${e.currentTarget.dataset.id}` }); },
  goMenu() { wx.navigateTo({ url: '/pages/menu/menu' }); },

  reorder(e) {
    const id = e.currentTarget.dataset.id;
    const order = this.data.orders.find((o) => o.id === id);
    if (!order || !order.items || !order.items.length) return toast('订单商品不可用');
    const app = getApp();
    order.items.forEach((i) => app.updateCart(i.productId, i.quantity));
    toast('已加入购物袋');
    wx.navigateTo({ url: '/pages/menu/menu' });
  },
});
