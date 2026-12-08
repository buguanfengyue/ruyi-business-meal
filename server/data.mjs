/**
 * Initial data written into an empty database.
 *
 * Catalog entries are synthetic/demo values, not copied from the original
 * mini-program backend. The merchant replaces them through the admin API.
 */

const OPEN_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const CLOSE_RE = /^(24:00|([01]\d|2[0-3]):[0-5]\d)$/;

/** Fixed seed hours — never read STORE_HOURS here (production first boot safety). */
export const SEEDED_STORE_HOURS = { open: '10:00', close: '20:00' };

/**
 * Parse STORE_HOURS=HH:MM-HH:MM for non-production runtime overrides only.
 * close may be 24:00; open must be earlier than close (same-day window).
 */
export function parseStoreHours(raw, { warn = console.warn } = {}) {
  const value = String(raw ?? process.env.STORE_HOURS ?? '').trim();
  if (!value) return { ...SEEDED_STORE_HOURS };
  const [open, close] = value.split('-');
  if (!OPEN_RE.test(open || '') || !CLOSE_RE.test(close || '') || open >= close) {
    warn?.(`[ruyi-api] invalid STORE_HOURS="${value}", falling back to ${SEEDED_STORE_HOURS.open}-${SEEDED_STORE_HOURS.close}`);
    return { ...SEEDED_STORE_HOURS };
  }
  return { open, close };
}

export const DEFAULT_SETTINGS = {
  store: {
    id: 'ruyi-store',
    name: '如一商务餐',
    // Leave empty until the merchant sets a real address/distance; never show a fake km.
    distanceText: '',
    phone: '15805320100',
    fulfillmentModes: ['delivery'],
    hours: { ...SEEDED_STORE_HOURS },
    accepting: true,
    notice: '',
  },
  memberLevels: [
    { level: 1, name: '白银会员', rate: 0.98, minSpent: 0, rule: '绑定手机号即成为白银会员，消费享98折' },
    { level: 2, name: '黄金会员', rate: 0.95, minSpent: 888, rule: '消费满888元成为黄金会员，消费享95折' },
    { level: 3, name: '钻石会员', rate: 0.9, minSpent: 2888, rule: '消费满2888元成为钻石会员，消费享90折' },
  ],
  pointsRule: '所有会员消费1元积1分，积分后期可换购商品、优惠券或抵扣现金',
  rewards: {
    newUser: { title: '10元邀新券', amount: 10, threshold: 100, validDays: 30, count: 1 },
    inviter: { title: '10元邀新券', amount: 10, threshold: 100, validDays: 30, count: 1 },
  },
  partner: {
    // Server-side partner settings retained; mini-program partner page is offline.
    commissionRate: 0,
    rules: '邀请好友注册并在本店消费后，可按设定比例获得单级邀请奖励。奖励规则以门店公示为准，提现需开通微信支付商家转账；未开通前仅记录佣金。详情请咨询店内人员。',
  },
};

export const DEFAULT_CATEGORIES = [
  { id: 'recommend', label: '推荐', emoji: '', sort: 0 },
  { id: 'a', label: '38元A招牌', emoji: '', sort: 1 },
  { id: 'set38b', label: '38元B时令', emoji: '', sort: 2 },
  { id: 'set58', label: '58元科会餐', emoji: '', sort: 3 },
  { id: 'set98', label: '98元轻奢', emoji: '', sort: 4 },
];

// price = 白银会员价; listPrice = 原价（结算以 listPrice 为基数再打折）.
// imageUrl: mini-program local path (also mirrored to https://aftwy007.com/assets/products/ on the server).
export const DEFAULT_PRODUCTS = [
  {
    id: 'a',
    categoryId: 'a',
    name: '38元·A招牌套餐',
    price: 37.24,
    listPrice: 38,
    description: '红烧精排骨、酱香鸡翅根、椒盐海捕大虾、番茄木耳炒蛋、爽口莴苣、西芹花生、板栗窝头、东北长粒香大米（图片仅供参考，以实际供餐为准）',
    emoji: '🍱',
    imageUrl: '/images/products/set38a-1.jpg',
  },
  {
    id: 'set38b',
    categoryId: 'set38b',
    name: '38元·B时令套餐',
    price: 37.24,
    listPrice: 38,
    description: '鸽蛋红烧肉、川香酸菜鱼、椒盐大虾个吃、干煸有机菜花、菜心白玉菇、红油金针菇、红糖开花馒头、长粒香大米饭（图片仅供参考，以实际供餐为准）',
    emoji: '🍱',
    imageUrl: '/images/products/set38b-1.jpg',
  },
  {
    id: 'b',
    categoryId: 'set58',
    name: '58元·如一科会餐（时令款）',
    price: 56.84,
    listPrice: 58,
    description: '金牌牛肉、盐焗大虾、奥尔良烤鸡翅、芥味秋葵（姜汁松花鸽蛋）、茭瓜木耳煲鸡蛋、白灼西蓝花、冬瓜排骨汤、板栗窝窝头、五常大米（图片仅供参考，以实际供餐为准）',
    emoji: '🍱',
    imageUrl: '/images/products/set58-1.jpg',
  },
  {
    id: 'set98',
    categoryId: 'set98',
    name: '98元·如一科会餐（轻奢款）',
    price: 96.04,
    listPrice: 98,
    description: '海参个吃、捞汁鲍鱼、椒盐海扑大虾、黑椒牛柳、小白菜粉丝笔管鱼、芥味秋葵、红枣板栗窝头、五常大米（图片仅供参考，以实际供餐为准）',
    emoji: '🍱',
    imageUrl: '/images/products/set98-1.jpg',
  },
  {
    id: 'd',
    categoryId: 'recommend',
    name: '定制餐示例',
    price: 0.01,
    listPrice: 0.01,
    description: '我们的服务目标是：为客户提供营养、健康、安全、多样的美食和最优质的服务，不断满足客户的个性化需求。',
    emoji: '🍽',
    imageUrl: '/images/products/custom-example.jpg',
  },
];

export const DEMO_USER = { id: 'demo-user', nickname: '未授权', phone: '15805320100' };

/** Seed an empty database. Safe to call on every start. */
export function seedDatabase(db, { demo = false, seedCatalog = demo, issueCoupon } = {}) {
  const now = new Date().toISOString();
  db.tx(() => {
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      // Always seed fixed hours — STORE_HOURS must not permanently alter production DB.
      const payload = key === 'store' ? { ...value, hours: { ...SEEDED_STORE_HOURS } } : value;
      db.run('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (:key, :value, :now)', { key, value: JSON.stringify(payload), now });
    }
    // Catalog: local/mock convenience or explicit SEED_DEMO. Production wechat starts with empty menu for the merchant to import.
    if (seedCatalog && !db.one('SELECT 1 AS x FROM categories LIMIT 1')) {
      for (const c of DEFAULT_CATEGORIES) {
        db.run('INSERT INTO categories (id, label, emoji, sort, created_at) VALUES (:id, :label, :emoji, :sort, :now)', { ...c, now });
      }
      DEFAULT_PRODUCTS.forEach((p, index) => {
        db.run(`INSERT INTO products (id, category_id, name, price_fen, list_price_fen, description, emoji, image_url, available, sort, created_at, updated_at)
          VALUES (:id, :categoryId, :name, :price, :listPrice, :description, :emoji, :imageUrl, 1, :sort, :now, :now)`,
        {
          ...p,
          price: Math.round(p.price * 100),
          listPrice: Math.round(p.listPrice * 100),
          imageUrl: p.imageUrl || '',
          sort: index,
          now,
        });
      });
    }
    if (demo && !db.one('SELECT 1 AS x FROM users WHERE id = :id', { id: DEMO_USER.id })) {
      db.run(`INSERT INTO users (id, nickname, phone, registered, auth_mode, created_at)
        VALUES (:id, :nickname, :phone, 0, 'mock', :now)`, { ...DEMO_USER, now });
      issueCoupon(DEMO_USER.id, DEFAULT_SETTINGS.rewards.newUser, 'invite');
      issueCoupon(DEMO_USER.id, DEFAULT_SETTINGS.rewards.newUser, 'invite');
    }
  });
}
