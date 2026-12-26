import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { httpError, json, readJson, validPhone } from './http.mjs';

/**
 * Employee-only fixed-format jielong (接龙) inside the mini-program.
 *
 * Access model:
 * - Every endpoint requires a mini-program bearer session (401 otherwise).
 * - /api/staff/verify checks the server-side staff access code and records the
 *   user in `staff_members` (one row per user_id, stays verified afterwards).
 * - Every /api/staff/jielong/* endpoint re-checks staff membership server-side;
 *   non-staff/disabled users get 403 and never see any jielong data.
 */

export const FIXED_FORMAT_TEXT = '固定格式：姓名 + 套餐 + 份数 + 备注（备注选填）';
export const JIELONG_FIELDS = ['name', 'option', 'quantity', 'note'];
export const JIELONG_LIMITS = {
  titleMax: 40,
  noticeMax: 100,
  optionsMax: 10,
  optionMax: 20,
  nameMax: 20,
  noteMax: 60,
  staffNameMax: 20,
};

const nowIso = () => new Date().toISOString();
const shortId = (prefix) => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 12)}`;
const text = (value) => (value === undefined || value === null ? '' : String(value)).trim();
const parseJson = (value, fallback) => {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
};
const DEADLINE_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Menu products that are never meal-set choices for staff jielong.
const PACKAGE_EXCLUDED_CATEGORY_IDS = new Set(['soup']);
const PACKAGE_EXCLUDED_KEYWORDS = ['例汤', '定制餐', '定制', '示例'];

function safeEqual(a, b) {
  const left = createHash('sha256').update(String(a)).digest();
  const right = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(left, right);
}

function localDate(date, timeZone) {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(date).map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** Format one roster line exactly like a WeChat group jielong. */
export function formatEntryLine(seq, row) {
  const note = row.note ? `（${row.note}）` : '';
  return `${seq}. ${row.name} ${row.option_label} ${row.quantity}份${note}`;
}

function parseOptionsInput(input) {
  if (!Array.isArray(input)) throw httpError(400, 'INVALID_OPTIONS', '请至少填写 1 个套餐选项');
  const options = input
    .map((item) => (item && typeof item === 'object' ? text(item.label ?? item.name ?? '') : text(item)))
    .filter(Boolean);
  if (!options.length) throw httpError(400, 'INVALID_OPTIONS', '请至少填写 1 个套餐选项');
  if (options.length > JIELONG_LIMITS.optionsMax) {
    throw httpError(400, 'INVALID_OPTIONS', `选项最多 ${JIELONG_LIMITS.optionsMax} 个`);
  }
  const seen = new Set();
  for (const option of options) {
    if (option.length > JIELONG_LIMITS.optionMax) {
      throw httpError(400, 'INVALID_OPTIONS', `单个选项不超过 ${JIELONG_LIMITS.optionMax} 个字符`);
    }
    if (/[\r\n]/.test(option)) throw httpError(400, 'INVALID_OPTIONS', '选项不能包含换行');
    const key = option.toLowerCase();
    if (seen.has(key)) throw httpError(400, 'DUPLICATE_OPTION', `选项不能重复：${option}`);
    seen.add(key);
  }
  return options;
}

/** Real, on-sale meal packages from the live menu (no hardcoded demo options). */
function isRealMenuPackage(product, categoryMap) {
  if (!product || product.available === false) return false;
  const name = text(product.name);
  if (!name) return false;
  const categoryId = text(product.categoryId);
  if (PACKAGE_EXCLUDED_CATEGORY_IDS.has(categoryId)) return false;
  const category = categoryMap.get(categoryId);
  const categoryLabel = text(category?.label);
  const haystack = `${name} ${categoryLabel}`;
  if (PACKAGE_EXCLUDED_KEYWORDS.some((keyword) => haystack.includes(keyword))) return false;
  // Meal sets read either as "…套餐" or as a price-tier item such as "38元·A招牌套餐".
  return name.includes('套餐')
    || /^\d+(?:\.\d+)?元/.test(name)
    || /^\d+(?:\.\d+)?元/.test(categoryLabel);
}

/** Default recommended package: 58元·如一科会餐（时令款） if present, else the first one. */
function defaultPackageRecommendedIndex(packages) {
  if (!packages.length) return 0;
  const index = packages.findIndex((item) => item.name.includes('58元') && item.name.includes('时令'));
  return index >= 0 ? index : 0;
}

function parseDeadlineInput(value) {
  const raw = text(value);
  if (!raw) throw httpError(400, 'INVALID_DEADLINE', '请填写截止时间');
  if (!DEADLINE_RE.test(raw)) throw httpError(400, 'INVALID_DEADLINE', '截止时间格式不正确，需为 YYYY-MM-DD HH:mm 或 ISO 时间');
  const ms = Date.parse(raw.replace(' ', 'T'));
  if (!Number.isFinite(ms)) throw httpError(400, 'INVALID_DEADLINE', '截止时间格式不正确');
  return new Date(ms).toISOString();
}

function parseRecommendedIndex(value, count) {
  if (value === undefined || value === null || value === '') return 0;
  const index = Number(value);
  if (!Number.isInteger(index) || index < 0 || index >= count) {
    throw httpError(400, 'INVALID_RECOMMENDED', '推荐选项不合法');
  }
  return index;
}

function parseEntryOptionIndex(value, count, recommendedIndex) {
  if (value === undefined || value === null || value === '') return recommendedIndex;
  const index = Number(value);
  if (!Number.isInteger(index) || index < 0 || index >= count) {
    throw httpError(400, 'INVALID_OPTION', '请选择列表中的套餐选项');
  }
  return index;
}

function parseQuantity(value) {
  if (value === undefined || value === null || value === '') return 1;
  const quantity = Number(value);
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw httpError(400, 'INVALID_QUANTITY', '份数需为正整数');
  }
  return quantity;
}

function parseNote(value) {
  const note = text(value);
  if (note.length > JIELONG_LIMITS.noteMax) {
    throw httpError(400, 'INVALID_NOTE', `备注不超过 ${JIELONG_LIMITS.noteMax} 个字符`);
  }
  if (/[\r\n]/.test(note)) throw httpError(400, 'INVALID_NOTE', '备注不能包含换行');
  return note;
}

function assertActivityOpen(row) {
  if (row.closed_at) throw httpError(409, 'JIELONG_CLOSED', '接龙已关闭，无法操作');
  const deadlineMs = Date.parse(row.deadline);
  if (!Number.isFinite(deadlineMs) || Date.now() >= deadlineMs) {
    throw httpError(409, 'JIELONG_ENDED', '接龙已截止，无法操作');
  }
}

function activityOptions(row) {
  const options = parseJson(row.options_json, []);
  return Array.isArray(options) ? options.filter((item) => typeof item === 'string' && item) : [];
}

function recommendedIndexOf(row, options) {
  return Number.isInteger(row.recommended_index) && row.recommended_index >= 0 && row.recommended_index < options.length
    ? row.recommended_index
    : 0;
}

/** Normalize customer names for duplicate detection: trim, collapse spaces, ignore case. */
function normalizeCustomerName(value) {
  return text(value).replace(/\s+/g, ' ').toLowerCase();
}

function parseEntryBody(row, body = {}) {
  const options = activityOptions(row);
  const rawName = text(body.name);
  if (!rawName) throw httpError(400, 'INVALID_NAME', '请填写客户姓名');
  if (rawName.length > JIELONG_LIMITS.nameMax) {
    throw httpError(400, 'INVALID_NAME', `客户姓名不超过 ${JIELONG_LIMITS.nameMax} 个字符`);
  }
  if (/[\r\n]/.test(rawName)) throw httpError(400, 'INVALID_NAME', '客户姓名不能包含换行');
  const name = rawName.replace(/\s+/g, ' ');
  const optionIndex = parseEntryOptionIndex(body.optionIndex, options.length, recommendedIndexOf(row, options));
  const quantity = parseQuantity(body.quantity);
  const note = parseNote(body.note);
  return { name, optionIndex, optionLabel: options[optionIndex], quantity, note };
}

function presentEntry(row, seq, mine) {
  return {
    id: row.id,
    seq,
    name: row.name,
    optionIndex: row.option_index,
    optionLabel: row.option_label,
    quantity: row.quantity,
    note: row.note,
    mine: Boolean(mine),
    text: formatEntryLine(seq, row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function summarize(entries, options) {
  const optionCounts = options.map((label, index) => ({ index, label, people: 0, quantity: 0 }));
  let totalQuantity = 0;
  for (const entry of entries) {
    const bucket = optionCounts[entry.option_index];
    if (bucket) {
      bucket.people += 1;
      bucket.quantity += entry.quantity;
    }
    totalQuantity += entry.quantity;
  }
  return { totalPeople: entries.length, totalQuantity, optionCounts };
}

function presentActivity(row, entries, user, { withEntries = false } = {}) {
  const options = activityOptions(row);
  const deadlineMs = Date.parse(row.deadline);
  const closed = Boolean(row.closed_at);
  const endedByDeadline = Number.isFinite(deadlineMs) && Date.now() >= deadlineMs;
  const active = !closed && !endedByDeadline;
  const recommendedIndex = recommendedIndexOf(row, options);
  const entryViews = entries.map((entry, index) => presentEntry(entry, index + 1, entry.user_id === user.id));
  const activity = {
    id: row.id,
    title: row.title,
    deadline: row.deadline,
    status: active ? 'active' : 'ended',
    statusText: active ? '进行中' : (closed ? '已关闭' : '已截止'),
    closed,
    closedAt: row.closed_at || null,
    endedByDeadline,
    canJoin: active,
    isCreator: row.created_by === user.id,
    canClose: row.created_by === user.id && active,
    creatorName: row.created_by_name || '',
    recommendedIndex,
    options: options.map((label, index) => ({ index, label, recommended: index === recommendedIndex })),
    notice: row.notice || '',
    formatText: FIXED_FORMAT_TEXT,
    fields: JIELONG_FIELDS,
    summary: summarize(entries, options),
    entries: entryViews,
    myEntries: entryViews.filter((entry) => entry.mine),
    // Plain text for forwarding to WeChat: every line strictly starts with "1. ", "2. ", ...
    shareText: entryViews.map((entry) => entry.text).join('\n'),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (!withEntries) delete activity.entries;
  return activity;
}

export function createStaffService({ db, config, services }) {
  const timeZone = config.timezone || 'Asia/Shanghai';
  const getStaffRow = (userId) => db.one('SELECT * FROM staff_members WHERE user_id = :userId', { userId });

  function presentStaff(row) {
    return {
      id: row.id,
      name: row.name,
      phone: row.phone,
      joinedAt: row.joined_at,
      enabled: Boolean(row.enabled),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function parseStaffProfile(body, user, existing) {
    const rawName = text(body.name);
    let name;
    if (rawName) {
      if (rawName.length > JIELONG_LIMITS.staffNameMax) {
        throw httpError(400, 'INVALID_STAFF_NAME', `姓名不超过 ${JIELONG_LIMITS.staffNameMax} 个字符`);
      }
      if (/[\r\n]/.test(rawName)) throw httpError(400, 'INVALID_STAFF_NAME', '姓名不能包含换行');
      name = rawName;
    } else if (existing && existing.name) {
      name = existing.name;
    } else {
      const nick = text(user.nickname);
      name = nick && !['未授权', '微信用户'].includes(nick)
        ? nick.slice(0, JIELONG_LIMITS.staffNameMax)
        : `员工${String(user.id).slice(-4).toUpperCase()}`;
    }

    const rawPhone = text(body.phone);
    let phone;
    if (rawPhone) {
      const valid = validPhone(rawPhone);
      if (!valid) throw httpError(400, 'INVALID_PHONE', '手机号格式不正确');
      phone = valid;
    } else if (existing) {
      phone = existing.phone || '';
    } else {
      phone = validPhone(user.phone) || '';
    }

    const rawJoined = text(body.joinedAt);
    let joinedAt;
    if (rawJoined) {
      if (!DATE_RE.test(rawJoined) || !Number.isFinite(Date.parse(rawJoined))) {
        throw httpError(400, 'INVALID_JOINED_AT', '入职日期格式应为 YYYY-MM-DD');
      }
      joinedAt = rawJoined;
    } else if (existing && existing.joined_at) {
      joinedAt = existing.joined_at;
    } else {
      joinedAt = localDate(new Date(), timeZone);
    }
    return { name, phone, joinedAt };
  }

  function getMe(user) {
    const row = getStaffRow(user.id);
    if (!row || !row.enabled) return { isStaff: false, staff: null };
    return { isStaff: true, staff: presentStaff(row) };
  }

  function requireStaff(user) {
    const row = getStaffRow(user.id);
    if (!row) throw httpError(403, 'STAFF_ONLY', '仅员工可使用');
    if (!row.enabled) throw httpError(403, 'STAFF_DISABLED', '员工账号已停用，请联系管理员');
    return row;
  }

  function verify(user, body = {}) {
    const code = text(body.code);
    if (!code) throw httpError(400, 'CODE_REQUIRED', '请输入员工口令');
    const expected = config.staff?.accessCode || '';
    if (!expected || !safeEqual(code, expected)) {
      throw httpError(403, 'INVALID_STAFF_CODE', '员工口令不正确');
    }
    const existing = getStaffRow(user.id);
    if (existing && !existing.enabled) throw httpError(403, 'STAFF_DISABLED', '员工账号已停用，请联系管理员');

    const profile = parseStaffProfile(body, user, existing);
    const now = nowIso();
    if (existing) {
      db.run(`UPDATE staff_members SET name = :name, phone = :phone, joined_at = :joinedAt, updated_at = :now
        WHERE user_id = :userId`, {
        userId: user.id, name: profile.name, phone: profile.phone, joinedAt: profile.joinedAt, now,
      });
    } else {
      db.run(`INSERT INTO staff_members (id, user_id, name, phone, joined_at, enabled, created_at, updated_at)
        VALUES (:id, :userId, :name, :phone, :joinedAt, 1, :now, :now)`, {
        id: shortId('sm'), userId: user.id, name: profile.name, phone: profile.phone, joinedAt: profile.joinedAt, now,
      });
    }
    const row = getStaffRow(user.id);
    services?.audit?.(`staff:${user.id}`, 'staff.verify', row.id, { name: row.name });
    return { isStaff: true, staff: presentStaff(row), verified: true };
  }

  const getActivityRow = (id) => {
    const row = db.one('SELECT * FROM jielong_activities WHERE id = :id', { id });
    if (!row) throw httpError(404, 'JIELONG_NOT_FOUND', '接龙不存在或已删除');
    return row;
  };
  const listEntries = (activityId) => db.all(
    'SELECT * FROM jielong_entries WHERE activity_id = :activityId ORDER BY created_at ASC, rowid ASC',
    { activityId },
  );

  function listActivities(user, scope) {
    const rows = db.all('SELECT * FROM jielong_activities ORDER BY created_at DESC, rowid DESC');
    const activities = rows.map((row) => presentActivity(row, listEntries(row.id), user));
    const counts = {
      active: activities.filter((item) => item.status === 'active').length,
      ended: activities.filter((item) => item.status === 'ended').length,
      all: activities.length,
    };
    const requested = text(scope).toLowerCase();
    const activeScope = requested === 'active' || requested === 'ended' ? requested : 'all';
    const filtered = activities
      .filter((item) => activeScope === 'all' || item.status === activeScope)
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
        return String(b.createdAt).localeCompare(String(a.createdAt));
      });
    return { activities: filtered, counts, scope: activeScope, total: filtered.length };
  }

  function createActivity(user, staff, body = {}) {
    const title = text(body.title);
    if (!title) throw httpError(400, 'TITLE_REQUIRED', '请填写接龙标题');
    if (title.length > JIELONG_LIMITS.titleMax) {
      throw httpError(400, 'INVALID_TITLE', `标题不超过 ${JIELONG_LIMITS.titleMax} 个字符`);
    }
    if (/[\r\n]/.test(title)) throw httpError(400, 'INVALID_TITLE', '标题不能包含换行');
    const options = parseOptionsInput(body.options);
    const recommendedIndex = parseRecommendedIndex(body.recommendedIndex, options.length);
    const deadline = parseDeadlineInput(body.deadline);
    const deadlineMs = Date.parse(deadline);
    if (!Number.isFinite(deadlineMs) || deadlineMs <= Date.now()) {
      throw httpError(400, 'DEADLINE_PASSED', '截止时间必须晚于当前时间');
    }
    const notice = text(body.notice);
    if (notice.length > JIELONG_LIMITS.noticeMax) {
      throw httpError(400, 'INVALID_NOTICE', `补充说明不超过 ${JIELONG_LIMITS.noticeMax} 个字符`);
    }
    if (/[\r\n]/.test(notice)) throw httpError(400, 'INVALID_NOTICE', '补充说明不能包含换行');

    const now = nowIso();
    const id = shortId('jl');
    const creatorName = staff?.name || text(user.nickname) || '员工';
    db.run(`INSERT INTO jielong_activities
      (id, title, deadline, options_json, recommended_index, notice, closed_at, created_by, created_by_name, created_at, updated_at)
      VALUES (:id, :title, :deadline, :optionsJson, :recommendedIndex, :notice, NULL, :createdBy, :createdByName, :now, :now)`, {
      id, title, deadline, optionsJson: JSON.stringify(options), recommendedIndex, notice,
      createdBy: user.id, createdByName: creatorName, now,
    });
    services?.audit?.(`staff:${user.id}`, 'jielong.create', id, { title });
    return presentActivity(getActivityRow(id), [], user, { withEntries: true });
  }

  function getActivity(user, staff, id) {
    const row = getActivityRow(id);
    return {
      activity: presentActivity(row, listEntries(id), user, { withEntries: true }),
      staffName: staff?.name || '',
    };
  }

  function findDuplicateEntry(activityId, name, optionIndex, excludeId = null) {
    const normalized = normalizeCustomerName(name);
    const rows = db.all('SELECT * FROM jielong_entries WHERE activity_id = :activityId', { activityId });
    return rows.find((row) => (
      row.id !== excludeId
      && row.option_index === optionIndex
      && normalizeCustomerName(row.name) === normalized
    )) || null;
  }

  function submitEntry(user, staff, activityId, body = {}) {
    const row = getActivityRow(activityId);
    assertActivityOpen(row);
    const fields = parseEntryBody(row, body);

    return db.tx(() => {
      // Re-check inside the transaction so a concurrent close/deadline cannot slip through.
      const fresh = getActivityRow(activityId);
      assertActivityOpen(fresh);
      if (findDuplicateEntry(activityId, fields.name, fields.optionIndex)) {
        throw httpError(409, 'DUPLICATE_ENTRY', '该客户已选择该套餐，请勿重复提交；如需修改请编辑原记录');
      }
      const now = nowIso();
      const id = shortId('je');
      db.run(`INSERT INTO jielong_entries
        (id, activity_id, user_id, name, option_index, option_label, quantity, note, created_at, updated_at)
        VALUES (:id, :activityId, :userId, :name, :optionIndex, :optionLabel, :quantity, :note, :now, :now)`, {
        id, activityId, userId: user.id, ...fields, now,
      });
      services?.audit?.(`staff:${user.id}`, 'jielong.entry.create', activityId, {
        entryId: id, optionIndex: fields.optionIndex, quantity: fields.quantity,
      });
      const activity = presentActivity(fresh, listEntries(activityId), user, { withEntries: true });
      return {
        created: true,
        entry: activity.entries.find((item) => item.id === id) || null,
        activity,
      };
    });
  }

  function updateEntry(user, activityId, entryId, body = {}) {
    const row = getActivityRow(activityId);
    const existing = db.one(
      'SELECT * FROM jielong_entries WHERE id = :entryId AND activity_id = :activityId',
      { entryId, activityId },
    );
    if (!existing) throw httpError(404, 'ENTRY_NOT_FOUND', '记录不存在或已取消');
    if (existing.user_id !== user.id) throw httpError(403, 'ENTRY_FORBIDDEN', '只能修改或取消自己的录入');
    assertActivityOpen(row);
    const fields = parseEntryBody(row, body);
    return db.tx(() => {
      const fresh = getActivityRow(activityId);
      assertActivityOpen(fresh);
      const current = db.one(
        'SELECT * FROM jielong_entries WHERE id = :entryId AND activity_id = :activityId',
        { entryId, activityId },
      );
      if (!current) throw httpError(404, 'ENTRY_NOT_FOUND', '记录不存在或已取消');
      if (current.user_id !== user.id) throw httpError(403, 'ENTRY_FORBIDDEN', '只能修改或取消自己的录入');
      if (findDuplicateEntry(activityId, fields.name, fields.optionIndex, entryId)) {
        throw httpError(409, 'DUPLICATE_ENTRY', '该客户已选择该套餐，请修改原记录或选择其他套餐');
      }
      const now = nowIso();
      db.run(`UPDATE jielong_entries SET name = :name, option_index = :optionIndex, option_label = :optionLabel,
        quantity = :quantity, note = :note, updated_at = :now WHERE id = :id`, {
        id: entryId, ...fields, now,
      });
      services?.audit?.(`staff:${user.id}`, 'jielong.entry.update', activityId, {
        entryId, optionIndex: fields.optionIndex, quantity: fields.quantity,
      });
      const activity = presentActivity(fresh, listEntries(activityId), user, { withEntries: true });
      return {
        updated: true,
        entry: activity.entries.find((item) => item.id === entryId) || null,
        activity,
      };
    });
  }

  function cancelEntry(user, activityId, entryId) {
    const row = getActivityRow(activityId);
    const existing = db.one(
      'SELECT * FROM jielong_entries WHERE id = :entryId AND activity_id = :activityId',
      { entryId, activityId },
    );
    if (!existing) throw httpError(404, 'ENTRY_NOT_FOUND', '记录不存在或已取消');
    if (existing.user_id !== user.id) throw httpError(403, 'ENTRY_FORBIDDEN', '只能修改或取消自己的录入');
    assertActivityOpen(row);
    return db.tx(() => {
      const fresh = getActivityRow(activityId);
      assertActivityOpen(fresh);
      const current = db.one(
        'SELECT * FROM jielong_entries WHERE id = :entryId AND activity_id = :activityId',
        { entryId, activityId },
      );
      if (!current) throw httpError(404, 'ENTRY_NOT_FOUND', '记录不存在或已取消');
      if (current.user_id !== user.id) throw httpError(403, 'ENTRY_FORBIDDEN', '只能修改或取消自己的录入');
      db.run('DELETE FROM jielong_entries WHERE id = :id', { id: entryId });
      services?.audit?.(`staff:${user.id}`, 'jielong.entry.cancel', activityId, { entryId });
      return {
        removed: true,
        entryId,
        activity: presentActivity(fresh, listEntries(activityId), user, { withEntries: true }),
      };
    });
  }

  function closeActivity(user, activityId) {
    const row = getActivityRow(activityId);
    if (row.created_by !== user.id) throw httpError(403, 'NOT_CREATOR', '只有创建者可以关闭接龙');
    if (!row.closed_at) {
      const now = nowIso();
      db.run('UPDATE jielong_activities SET closed_at = :now, updated_at = :now WHERE id = :id', { id: activityId, now });
      services?.audit?.(`staff:${user.id}`, 'jielong.close', activityId);
    }
    return { activity: presentActivity(getActivityRow(activityId), listEntries(activityId), user, { withEntries: true }) };
  }

  /**
   * Forward the current full jielong text to the configured external endpoint
   * (JIELONG_FORWARD_URL). Closed/ended activities can still be forwarded since
   * this only reads the current roster. When the URL is empty it is treated as
   * "not configured yet": return 200 configured:false and never call out.
   */
  async function forwardActivity(user, staff, activityId) {
    const row = getActivityRow(activityId);
    const activity = presentActivity(row, listEntries(activityId), user, { withEntries: true });
    const forwardedAt = nowIso();
    const payload = {
      event: 'staff_jielong_forward',
      activityId: activity.id,
      title: activity.title,
      text: activity.shareText,
      entries: activity.entries.map((entry) => ({
        seq: entry.seq,
        name: entry.name,
        optionLabel: entry.optionLabel,
        quantity: entry.quantity,
        note: entry.note,
        text: entry.text,
      })),
      summary: activity.summary,
      forwardedBy: { id: staff?.id || '', name: staff?.name || '' },
      forwardedAt,
    };
    const auditForward = (detail) => services?.audit?.(`staff:${user.id}`, 'jielong.forward', activityId, detail);
    const settings = config.staff || {};
    const targetUrl = text(settings.forwardUrl);
    if (!targetUrl) {
      auditForward({ configured: false, forwarded: false });
      return {
        forwarded: false,
        configured: false,
        message: '转发目标尚未配置，待服务端配置 JIELONG_FORWARD_URL 后可用',
      };
    }

    const token = text(settings.forwardToken);
    const configuredTimeout = Number(settings.forwardTimeoutMs);
    const timeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout >= 100
      ? Math.floor(configuredTimeout)
      : 5000;
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;

    let response;
    try {
      response = await fetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      auditForward({ configured: true, forwarded: false, reason: timedOut ? 'timeout' : 'network' });
      throw httpError(
        502,
        'FORWARD_FAILED',
        timedOut ? '转发超时，请稍后重试' : '转发失败，无法连接转发目标，请稍后重试',
      );
    }
    try {
      await response.text();
    } catch {
      // Response body is not needed; only the status decides success.
    }
    if (!response.ok) {
      auditForward({ configured: true, forwarded: false, reason: 'http_error', status: response.status });
      throw httpError(502, 'FORWARD_FAILED', `转发失败：转发目标返回 HTTP ${response.status}`);
    }
    auditForward({ configured: true, forwarded: true, status: response.status });
    return { forwarded: true, configured: true, status: response.status };
  }

  function listPackages() {
    const categories = services.listCategories();
    const categoryMap = new Map(categories.map((category) => [category.id, category]));
    const seenNames = new Set();
    const packages = [];
    for (const product of services.listProducts()) {
      if (!isRealMenuPackage(product, categoryMap)) continue;
      const name = text(product.name);
      if (seenNames.has(name)) continue;
      seenNames.add(name);
      packages.push({
        id: product.id,
        name,
        categoryId: product.categoryId || '',
        categoryLabel: text(categoryMap.get(product.categoryId)?.label),
        price: product.price,
        listPrice: product.oldPrice,
      });
    }
    const recommendedIndex = defaultPackageRecommendedIndex(packages);
    return {
      packages: packages.map((item, index) => ({ ...item, recommended: index === recommendedIndex })),
      recommendedIndex,
      recommendedId: packages[recommendedIndex]?.id || '',
      total: packages.length,
    };
  }

  return {
    getMe,
    requireStaff,
    verify,
    listPackages,
    listActivities,
    createActivity,
    getActivity,
    submitEntry,
    updateEntry,
    cancelEntry,
    closeActivity,
    forwardActivity,
  };
}

/** Staff jielong API. Auth: mini-program bearer session + verified staff member. */
export function registerStaffJielongRoutes(router, { db, config, services, auth, limiter }) {
  const staffService = createStaffService({ db, config, services });

  function requireUser(req) {
    const session = auth.sessionFromRequest(req);
    if (!session) throw httpError(401, 'AUTH_REQUIRED', '请先完成微信登录');
    return session.user;
  }

  function requireStaff(req) {
    const user = requireUser(req);
    return { user, staff: staffService.requireStaff(user) };
  }

  router.get('/api/staff/me', ({ req }) => staffService.getMe(requireUser(req)));

  router.post('/api/staff/verify', async ({ req }) => {
    const user = requireUser(req);
    limiter.check(`staff-verify:${user.id}`);
    return staffService.verify(user, await readJson(req));
  });

  // Real menu meal packages for the create-jielong picker (staff only).
  router.get('/api/staff/jielong/packages', ({ req }) => {
    requireStaff(req);
    return staffService.listPackages();
  });

  router.get('/api/staff/jielong/activities', ({ req, query }) => {
    const user = requireUser(req);
    staffService.requireStaff(user);
    return staffService.listActivities(user, query.get('status'));
  });

  router.post('/api/staff/jielong/activities', async ({ req }) => {
    const { user, staff } = requireStaff(req);
    return { status: 201, activity: staffService.createActivity(user, staff, await readJson(req)) };
  });

  router.get('/api/staff/jielong/activities/:id', ({ req, params }) => {
    const { user, staff } = requireStaff(req);
    return staffService.getActivity(user, staff, params.id);
  });

  router.post('/api/staff/jielong/activities/:id/entries', async ({ req, params }) => {
    const { user, staff } = requireStaff(req);
    return { status: 201, ...staffService.submitEntry(user, staff, params.id, await readJson(req)) };
  });

  const updateEntryHandler = async ({ req, params }) => {
    const { user } = requireStaff(req);
    return staffService.updateEntry(user, params.id, params.entryId, await readJson(req));
  };
  router.put('/api/staff/jielong/activities/:id/entries/:entryId', updateEntryHandler);
  router.add('PATCH', '/api/staff/jielong/activities/:id/entries/:entryId', updateEntryHandler);

  router.del('/api/staff/jielong/activities/:id/entries/:entryId', ({ req, params }) => {
    const { user } = requireStaff(req);
    return staffService.cancelEntry(user, params.id, params.entryId);
  });

  router.post('/api/staff/jielong/activities/:id/close', ({ req, params }) => {
    const { user } = requireStaff(req);
    return staffService.closeActivity(user, params.id);
  });

  router.post('/api/staff/jielong/activities/:id/forward', async ({ req, res, params }) => {
    const { user, staff } = requireStaff(req);
    const result = await staffService.forwardActivity(user, staff, params.id);
    // Write directly so the external `status` field is kept (the router treats
    // a top-level `status` on returned payloads as the HTTP response status).
    json(res, 200, { ok: true, ...result });
    return undefined;
  });
}
