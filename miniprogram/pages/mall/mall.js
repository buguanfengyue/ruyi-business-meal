const { getBootstrap } = require('../../utils/bootstrap');
const { money } = require('../../utils/format');
const { ORDER_MODULES, goModule } = require('../../utils/modules');

const localCover = {
  a: '/images/products/set38a-1.jpg',
  set38b: '/images/products/set38b-1.jpg',
  b: '/images/products/set58-1.jpg',
  set98: '/images/products/set98-1.jpg',
};

Page({
  data: {
    modules: ORDER_MODULES,
    moduleActive: 'mall',
    products: [],
    loading: true,
    error: '',
  },

  onShow() { this.load(); },

  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const data = await getBootstrap({ allowGuest: true });
      const products = (data.products || [])
        .filter((p) => p.id !== 'd' && p.id !== 'p_paytest')
        .map((p) => Object.assign({}, p, {
          cover: localCover[p.id] || p.imageUrl || '/images/empty/goods.png',
          priceText: money(p.oldPrice != null ? p.oldPrice : p.price),
          description: String(p.description || p.desc || '').slice(0, 36),
        }));
      this.setData({ products, loading: false });
    } catch (error) {
      this.setData({ loading: false, error: error.message || '加载失败' });
    }
  },

  pickModule(e) {
    const id = e.currentTarget.dataset.id;
    if (id === 'mall') return;
    goModule(id);
  },

  openMenu() { wx.navigateTo({ url: '/pages/menu/menu' }); },
});
