/** Top modules shared by 订单 / 商城 / 优惠券 pages. */
const ORDER_MODULES = [
  { id: 'orders', label: '我的订单', url: '/pages/orders/orders', tab: true },
  { id: 'mall', label: '商城', url: '/pages/mall/mall', tab: false },
  { id: 'coupons', label: '优惠券', url: '/pages/coupons/coupons', tab: false },
];

function goModule(moduleId) {
  const item = ORDER_MODULES.find((m) => m.id === moduleId);
  if (!item) return;
  if (item.tab) {
    wx.switchTab({ url: item.url });
    return;
  }
  const pages = getCurrentPages();
  const cur = pages[pages.length - 1];
  const route = cur && cur.route ? `/${cur.route}` : '';
  if (route === item.url) return;
  // Replace within the module stack so back doesn't pile mall/coupons.
  wx.redirectTo({
    url: item.url,
    fail: () => wx.navigateTo({ url: item.url }),
  });
}

module.exports = { ORDER_MODULES, goModule };
