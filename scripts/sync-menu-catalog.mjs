/**
 * Upsert the meal-set catalog (categories + products) into an existing DB.
 * Usage: node --env-file-if-exists=.env scripts/sync-menu-catalog.mjs
 */
import { openDatabase } from '../server/db.mjs';
import { DEFAULT_CATEGORIES, DEFAULT_PRODUCTS } from '../server/data.mjs';

const dbPath = process.env.DATABASE_PATH || 'data/ruyi.db';
const db = openDatabase(dbPath);
const now = new Date().toISOString();

db.tx(() => {
  for (const c of DEFAULT_CATEGORIES) {
    db.run(
      `INSERT INTO categories (id, label, emoji, sort, created_at)
       VALUES (:id, :label, :emoji, :sort, :now)
       ON CONFLICT(id) DO UPDATE SET label = excluded.label, emoji = excluded.emoji, sort = excluded.sort`,
      { ...c, now },
    );
  }

  // Hide legacy soup/demo duplicates that are not in the new catalog.
  const keep = new Set(DEFAULT_PRODUCTS.map((p) => p.id));
  for (const row of db.all('SELECT id FROM products')) {
    if (!keep.has(row.id) && row.id !== 'p_paytest') {
      db.run('UPDATE products SET available = 0, updated_at = :now WHERE id = :id', { id: row.id, now });
    }
  }

  const imageBase = (process.env.IMAGE_BASE || '').replace(/\/$/, '');

  DEFAULT_PRODUCTS.forEach((p, index) => {
    const price = Math.round(p.price * 100);
    const listPrice = Math.round(p.listPrice * 100);
    let imageUrl = p.imageUrl || '';
    if (imageBase && imageUrl.startsWith('/images/products/')) {
      imageUrl = `${imageBase}/${imageUrl.split('/').pop()}`;
    }
    const existing = db.one('SELECT id FROM products WHERE id = :id', { id: p.id });
    if (existing) {
      db.run(
        `UPDATE products SET category_id = :categoryId, name = :name, price_fen = :price, list_price_fen = :listPrice,
          description = :description, emoji = :emoji, image_url = :imageUrl, available = 1, sort = :sort, updated_at = :now
         WHERE id = :id`,
        { ...p, price, listPrice, imageUrl, sort: index, now },
      );
    } else {
      db.run(
        `INSERT INTO products (id, category_id, name, price_fen, list_price_fen, description, emoji, image_url, available, sort, created_at, updated_at)
         VALUES (:id, :categoryId, :name, :price, :listPrice, :description, :emoji, :imageUrl, 1, :sort, :now, :now)`,
        { ...p, price, listPrice, imageUrl, sort: index, now },
      );
    }
  });

  // Custom example is for homepage showcase; keep out of the sellable menu in production.
  if (process.env.HIDE_CUSTOM_EXAMPLE === '1') {
    db.run('UPDATE products SET available = 0, updated_at = :now WHERE id = :id', { id: 'd', now });
  }
});

const products = db.all('SELECT id, name, available, image_url FROM products ORDER BY sort, id');
console.log('Synced catalog:', products);
db.close();
