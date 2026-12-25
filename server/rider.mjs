import { httpError, readJson, str } from './http.mjs';
import { ORDER_STATUS_TEXT } from './services.mjs';

/** Rider-side order states derived from order status + rider milestones. */
export const RIDER_STATUS_TEXT = {
  available: '待接单',
  assigned: '待取餐',
  delivering: '配送中',
  completed: '已完成',
  cancelled: '已取消',
};

/** A rider action (accept/pickup/deliver) needs a location no older than this. */
export const LOCATION_FRESH_MS = 10 * 60 * 1000;
const ACCEPTABLE_ORDER_STATUSES = new Set(['paid', 'preparing']);

function parseLocation(body = {}) {
  const raw = body && typeof body.location === 'object' && body.location ? body.location : (body || {});
  if (raw.latitude === undefined && raw.longitude === undefined) return null;
  const latitude = Number(raw.latitude);
  const longitude = Number(raw.longitude);
  if (
    !Number.isFinite(latitude) || !Number.isFinite(longitude)
    || latitude < -90 || latitude > 90
    || longitude < -180 || longitude > 180
  ) {
    throw httpError(400, 'INVALID_LOCATION', '定位坐标不合法');
  }
  const optional = (key, { signed = false } = {}) => {
    const value = raw[key];
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    if (!Number.isFinite(number) || (!signed && number < 0)) {
      throw httpError(400, 'INVALID_LOCATION', `定位字段 ${key} 不合法`);
    }
    return number;
  };
  return {
    latitude,
    longitude,
    accuracy: optional('accuracy'),
    speed: optional('speed'),
    altitude: optional('altitude', { signed: true }),
    horizontalAccuracy: optional('horizontalAccuracy'),
    verticalAccuracy: optional('verticalAccuracy'),
  };
}

export function createRiderService({ db, services }) {
  const nowIso = () => new Date().toISOString();
  const getRiderRow = (userId) => db.one('SELECT * FROM riders WHERE user_id = :userId', { userId });
  const getOrderRow = (id) => db.one('SELECT * FROM orders WHERE id = :id', { id });

  function ensureRider(user) {
    const existing = getRiderRow(user.id);
    if (existing) {
      if (!existing.phone && user.phone) {
        db.run('UPDATE riders SET phone = :phone, updated_at = :now WHERE user_id = :userId', { phone: user.phone, now: nowIso(), userId: user.id });
        return getRiderRow(user.id);
      }
      return existing;
    }
    const nick = String(user.nickname || '').trim();
    const name = nick && !['未授权', '微信用户'].includes(nick) ? nick : `骑手${String(user.id).slice(-4).toUpperCase()}`;
    const now = nowIso();
    db.run(`INSERT INTO riders (user_id, name, phone, created_at, updated_at)
      VALUES (:userId, :name, :phone, :now, :now)`, { userId: user.id, name, phone: user.phone || '', now });
    return getRiderRow(user.id);
  }

  function presentRider(row) {
    const location = row.last_lat != null && row.last_lng != null ? {
      latitude: row.last_lat,
      longitude: row.last_lng,
      accuracy: row.last_accuracy,
      speed: row.last_speed,
      updatedAt: row.last_location_at,
    } : null;
    return { id: row.user_id, name: row.name, phone: row.phone, location };
  }

  function riderStatusOf(row) {
    if (row.status === 'cancelled') return 'cancelled';
    if (row.delivered_at) return 'completed';
    if (row.picked_up_at) return 'delivering';
    if (row.rider_id) return 'assigned';
    return 'available';
  }

  function presentOrderForRider(row, riderId) {
    const base = services.presentOrder(row);
    const status = riderStatusOf(row);
    const mine = row.rider_id === riderId;
    const open = row.status !== 'cancelled' && !row.delivered_at;
    return {
      ...base,
      riderStatus: status,
      riderStatusText: RIDER_STATUS_TEXT[status] || base.statusText,
      rider: row.rider_id ? {
        id: row.rider_id,
        name: row.rider_name,
        phone: row.rider_phone,
        acceptedAt: row.rider_accepted_at,
      } : null,
      pickedUpAt: row.picked_up_at,
      deliveredAt: row.delivered_at,
      riderLocation: row.rider_lat != null && row.rider_lng != null ? {
        latitude: row.rider_lat,
        longitude: row.rider_lng,
        accuracy: row.rider_accuracy,
        updatedAt: row.rider_location_at,
      } : null,
      canAccept: !row.rider_id && open && ACCEPTABLE_ORDER_STATUSES.has(row.status),
      canPickup: mine && open && !row.picked_up_at,
      canDeliver: mine && open && Boolean(row.picked_up_at),
    };
  }

  function getDeliveryOrder(orderId) {
    const row = getOrderRow(orderId);
    if (!row) throw httpError(404, 'ORDER_NOT_FOUND', '订单不存在');
    if (row.fulfillment !== 'delivery') throw httpError(409, 'NOT_DELIVERY_ORDER', '该订单不是配送订单，骑手端不可操作');
    return row;
  }

  function currentRiderLocation(userId, provided) {
    if (provided) return provided;
    const rider = getRiderRow(userId);
    if (rider && rider.last_lat != null && rider.last_lng != null && rider.last_location_at) {
      const age = Date.now() - Date.parse(rider.last_location_at);
      if (Number.isFinite(age) && age >= 0 && age <= LOCATION_FRESH_MS) {
        return {
          latitude: rider.last_lat,
          longitude: rider.last_lng,
          accuracy: rider.last_accuracy,
          speed: rider.last_speed,
          altitude: null,
          horizontalAccuracy: rider.last_accuracy,
          verticalAccuracy: null,
        };
      }
    }
    throw httpError(409, 'LOCATION_REQUIRED', '请先开启实时定位并上报当前位置，再操作订单');
  }

  function updateRiderLocation(userId, location, now) {
    db.run(`UPDATE riders SET last_lat = :latitude, last_lng = :longitude, last_accuracy = :accuracy,
        last_speed = :speed, last_location_at = :now, updated_at = :now
      WHERE user_id = :userId`, {
      userId,
      latitude: location.latitude,
      longitude: location.longitude,
      accuracy: location.accuracy ?? null,
      speed: location.speed ?? null,
      now,
    });
  }

  function updateOrderLocation(orderId, location, now) {
    db.run(`UPDATE orders SET rider_lat = :latitude, rider_lng = :longitude,
        rider_accuracy = :accuracy, rider_location_at = :now
      WHERE id = :orderId`, {
      orderId,
      latitude: location.latitude,
      longitude: location.longitude,
      accuracy: location.accuracy ?? null,
      now,
    });
  }

  function insertLocationEvent(orderId, riderId, location, now) {
    db.run(`INSERT INTO rider_locations (order_id, rider_id, latitude, longitude, accuracy, speed,
        altitude, horizontal_accuracy, vertical_accuracy, created_at)
      VALUES (:orderId, :riderId, :latitude, :longitude, :accuracy, :speed, :altitude, :horizontalAccuracy, :verticalAccuracy, :now)`, {
      orderId,
      riderId,
      latitude: location.latitude,
      longitude: location.longitude,
      accuracy: location.accuracy ?? null,
      speed: location.speed ?? null,
      altitude: location.altitude ?? null,
      horizontalAccuracy: location.horizontalAccuracy ?? null,
      verticalAccuracy: location.verticalAccuracy ?? null,
      now,
    });
  }

  function getProfile(user) {
    return { rider: presentRider(ensureRider(user)) };
  }

  function listOrders(user, scope) {
    const rider = ensureRider(user);
    const rows = db.all(`SELECT * FROM orders
      WHERE fulfillment = 'delivery' AND (
        (rider_id IS NULL AND status IN ('paid', 'preparing'))
        OR rider_id = :riderId
      )
      ORDER BY created_at DESC LIMIT 200`, { riderId: user.id });
    const orders = rows.map((row) => presentOrderForRider(row, user.id));
    const priority = { assigned: 0, available: 1, delivering: 2, completed: 3, cancelled: 4 };
    orders.sort((a, b) => {
      const pa = priority[a.riderStatus] ?? 9;
      const pb = priority[b.riderStatus] ?? 9;
      if (pa !== pb) return pa - pb;
      const aTime = a.riderStatus === 'completed' || a.riderStatus === 'cancelled' ? (a.deliveredAt || a.createdAt) : a.createdAt;
      const bTime = b.riderStatus === 'completed' || b.riderStatus === 'cancelled' ? (b.deliveredAt || b.createdAt) : b.createdAt;
      const diff = String(aTime).localeCompare(String(bTime));
      return a.riderStatus === 'completed' || a.riderStatus === 'cancelled' ? -diff : diff;
    });
    const counts = {
      pending: orders.filter((o) => o.riderStatus === 'available' || o.riderStatus === 'assigned').length,
      delivering: orders.filter((o) => o.riderStatus === 'delivering').length,
      completed: orders.filter((o) => o.riderStatus === 'completed').length,
      cancelled: orders.filter((o) => o.riderStatus === 'cancelled').length,
    };
    const scopes = {
      pending: ['available', 'assigned'],
      delivering: ['delivering'],
      completed: ['completed'],
      cancelled: ['cancelled'],
      all: null,
    };
    const requested = str(scope, 20);
    const activeScope = Object.prototype.hasOwnProperty.call(scopes, requested) ? requested : null;
    const filtered = activeScope && scopes[activeScope]
      ? orders.filter((o) => scopes[activeScope].includes(o.riderStatus))
      : orders;
    return {
      rider: presentRider(rider),
      orders: filtered,
      counts,
      scope: activeScope,
      total: filtered.length,
    };
  }

  function acceptOrder(user, orderId, body = {}) {
    const rider = ensureRider(user);
    const provided = parseLocation(body);
    return db.tx(() => {
      let row = getDeliveryOrder(orderId);
      if (row.status === 'cancelled') throw httpError(409, 'ORDER_CANCELLED', '订单已取消，无法接单');
      if (row.delivered_at || row.status === 'completed') throw httpError(409, 'ORDER_COMPLETED', '订单已完成，无法接单');
      if (row.rider_id && row.rider_id !== user.id) throw httpError(409, 'ORDER_TAKEN', '该订单已被其他骑手接单');
      if (row.rider_id === user.id) return row;
      if (!ACCEPTABLE_ORDER_STATUSES.has(row.status)) {
        throw httpError(409, 'INVALID_ORDER_STATUS', `订单当前状态（${ORDER_STATUS_TEXT[row.status] || row.status}）不能接单`);
      }
      const location = currentRiderLocation(user.id, provided);
      const now = nowIso();
      const result = db.run(`UPDATE orders SET rider_id = :riderId, rider_name = :name, rider_phone = :phone,
          rider_accepted_at = :now, rider_lat = :latitude, rider_lng = :longitude,
          rider_accuracy = :accuracy, rider_location_at = :now
        WHERE id = :id AND rider_id IS NULL AND status IN ('paid', 'preparing')`, {
        id: orderId,
        riderId: user.id,
        name: rider.name,
        phone: rider.phone || '',
        latitude: location.latitude,
        longitude: location.longitude,
        accuracy: location.accuracy ?? null,
        now,
      });
      if (!result.changes) {
        row = getDeliveryOrder(orderId);
        if (row.rider_id === user.id) return row;
        if (row.rider_id) throw httpError(409, 'ORDER_TAKEN', '该订单已被其他骑手接单');
        throw httpError(409, 'INVALID_ORDER_STATUS', '订单状态已变化，无法接单');
      }
      updateRiderLocation(user.id, location, now);
      insertLocationEvent(orderId, user.id, location, now);
      services.audit(`rider:${user.id}`, 'order.rider_accept', orderId, { rider: rider.name });
      return getOrderRow(orderId);
    });
  }

  function pickupOrder(user, orderId, body = {}) {
    ensureRider(user);
    const provided = parseLocation(body);
    return db.tx(() => {
      const row = getDeliveryOrder(orderId);
      if (row.status === 'cancelled') throw httpError(409, 'ORDER_CANCELLED', '订单已取消，无法取餐');
      if (row.rider_id !== user.id) throw httpError(409, 'ORDER_NOT_ASSIGNED', '请先接单再取餐');
      if (row.delivered_at) throw httpError(409, 'ORDER_COMPLETED', '订单已送达，无需重复取餐');
      if (row.picked_up_at) return row;
      const location = currentRiderLocation(user.id, provided);
      const now = nowIso();
      db.run('UPDATE orders SET picked_up_at = :now WHERE id = :id', { now, id: orderId });
      updateRiderLocation(user.id, location, now);
      updateOrderLocation(orderId, location, now);
      insertLocationEvent(orderId, user.id, location, now);
      services.audit(`rider:${user.id}`, 'order.rider_pickup', orderId);
      return getOrderRow(orderId);
    });
  }

  function deliverOrder(user, orderId, body = {}) {
    ensureRider(user);
    const provided = parseLocation(body);
    return db.tx(() => {
      const row = getDeliveryOrder(orderId);
      if (row.status === 'cancelled') throw httpError(409, 'ORDER_CANCELLED', '订单已取消，无法送达');
      if (row.rider_id !== user.id) throw httpError(409, 'ORDER_NOT_ASSIGNED', '只能操作自己接单的订单');
      if (row.delivered_at) return row;
      if (!row.picked_up_at) throw httpError(409, 'PICKUP_REQUIRED', '请先取餐再送达');
      const location = currentRiderLocation(user.id, provided);
      const now = nowIso();
      db.run(`UPDATE orders SET status = 'completed', completed_at = :now, delivered_at = :now WHERE id = :id`, { now, id: orderId });
      updateRiderLocation(user.id, location, now);
      updateOrderLocation(orderId, location, now);
      insertLocationEvent(orderId, user.id, location, now);
      services.audit(`rider:${user.id}`, 'order.rider_deliver', orderId);
      return getOrderRow(orderId);
    });
  }

  function reportLocation(user, body = {}) {
    const rider = ensureRider(user);
    const location = parseLocation(body);
    if (!location) throw httpError(400, 'INVALID_LOCATION', '请提供当前位置坐标');
    const now = nowIso();
    let targetOrders;
    const orderId = str(body.orderId, 64);
    if (orderId) {
      const row = getDeliveryOrder(orderId);
      if (row.rider_id !== user.id) throw httpError(409, 'ORDER_NOT_ASSIGNED', '只能上报自己接单的订单定位');
      if (row.delivered_at || row.status === 'cancelled') throw httpError(409, 'ORDER_CLOSED', '订单已结束，无需上报定位');
      targetOrders = [row];
    } else {
      targetOrders = db.all(`SELECT * FROM orders
        WHERE rider_id = :userId AND fulfillment = 'delivery'
          AND delivered_at IS NULL AND status IN ('paid', 'preparing')`, { userId: user.id });
    }
    db.tx(() => {
      updateRiderLocation(user.id, location, now);
      for (const row of targetOrders) {
        updateOrderLocation(row.id, location, now);
        insertLocationEvent(row.id, user.id, location, now);
      }
    });
    return {
      rider: presentRider(getRiderRow(user.id)),
      location: { ...location, updatedAt: now },
      orderIds: targetOrders.map((row) => row.id),
      reportedAt: now,
    };
  }

  return {
    ensureRider,
    getProfile,
    listOrders,
    acceptOrder,
    pickupOrder,
    deliverOrder,
    reportLocation,
    presentOrderForRider,
  };
}

/** Rider workbench API. Auth: normal mini-program bearer session. */
export function registerRiderRoutes(router, { db, services, auth }) {
  const riderService = createRiderService({ db, services });

  function requireUser(req) {
    const session = auth.sessionFromRequest(req);
    if (!session) throw httpError(401, 'AUTH_REQUIRED', '请先完成微信登录');
    return session.user;
  }

  router.get('/api/rider/profile', ({ req }) => riderService.getProfile(requireUser(req)));
  router.get('/api/rider/orders', ({ req, query }) => riderService.listOrders(requireUser(req), query.get('scope')));

  for (const [action, method] of [['accept', 'acceptOrder'], ['pickup', 'pickupOrder'], ['deliver', 'deliverOrder']]) {
    router.post(`/api/rider/orders/:id/${action}`, async ({ req, params }) => {
      const user = requireUser(req);
      const body = await readJson(req);
      const row = riderService[method](user, params.id, body);
      return { order: riderService.presentOrderForRider(row, user.id) };
    });
  }

  router.post('/api/rider/location', async ({ req }) => {
    const user = requireUser(req);
    const result = riderService.reportLocation(user, await readJson(req));
    return result;
  });
}
