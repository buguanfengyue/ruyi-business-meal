const { request, ensureLogin } = require('../../../utils/request');
const { formatTime, toast } = require('../../../utils/format');
const { getPrivacySetting } = require('../../../utils/wechat-auth');
const { FIXED_FORMAT_TEXT, describeStaffError, isLoggedOutError } = require('../../../utils/staff-jielong');

const COPY_UNDECLARED_MESSAGE = '当前《用户隐私保护指引》尚未声明剪切板用途，审核通过后即可一键复制；也可先长按下方接龙文字手动复制';
const COPY_PRIVACY_REJECT_MESSAGE = '需先同意隐私保护指引才能复制';
const COPY_FAILED_MESSAGE = '复制失败，可长按下方文字手动复制';
const COPY_UNDECLARED_RE = /api scope is not declared|not declared in the privacy agreement|scope is not declared/i;
const FORWARD_UNCONFIGURED_MESSAGE = '转发目标尚未配置，待服务端配置后可用';
const FORWARD_SUCCESS_MESSAGE = '接龙已转发';
const FORWARD_FAILED_FALLBACK = '转发失败，请稍后重试';

function fallbackEntryText(entry, index) {
  const note = entry.note ? `（${entry.note}）` : '';
  return `${entry.seq || index + 1}. ${entry.name} ${entry.optionLabel} ${entry.quantity}份${note}`;
}

Page({
  data: {
    loading: true,
    error: '',
    actionError: '',
    needLogin: false,
    needVerify: false,
    id: '',
    activity: null,
    entries: [],
    myEntries: [],
    summary: { totalPeople: 0, totalQuantity: 0, optionCounts: [] },
    shareText: '',
    options: [],
    form: { name: '', optionIndex: 0, quantity: 1, note: '' },
    editingEntryId: '',
    status: '',
    statusText: '',
    deadlineText: '',
    closed: false,
    closedAtText: '',
    canJoin: false,
    canClose: false,
    isCreator: false,
    creatorName: '',
    notice: '',
    recommendedIndex: 0,
    fixedFormatText: FIXED_FORMAT_TEXT,
    submitting: false,
    cancelling: false,
    closing: false,
    forwarding: false,
    forwardNotice: '',
    forwardNoticeType: '',
    privacyShow: false,
    privacyContractName: '',
    privacyNeedAuth: false,
    copyFallbackShow: false,
    copyFallbackText: '',
    copyError: '',
  },

  onLoad(query) {
    this._loaded = false;
    this.id = (query && query.id) || '';
    this.setData({ id: this.id });
    this.refreshPrivacySetting();
    return this.load();
  },

  onShow() {
    this.refreshPrivacySetting();
    if (this.id && this._loaded) return this.load();
    return Promise.resolve();
  },

  onPullDownRefresh() {
    return this.load().finally(() => wx.stopPullDownRefresh());
  },

  retry() {
    return this.load();
  },

  goAuth() {
    wx.navigateTo({
      url: '/pages/auth/auth',
      fail: () => wx.redirectTo({ url: '/pages/auth/auth' }),
    });
  },

  goVerify() {
    wx.redirectTo({
      url: '/pages/staff-jielong/verify/verify',
      fail: () => wx.navigateTo({ url: '/pages/staff-jielong/verify/verify' }),
    });
  },

  goList() {
    wx.redirectTo({
      url: '/pages/staff-jielong/list/list',
      fail: () => wx.navigateTo({ url: '/pages/staff-jielong/list/list' }),
    });
  },

  async refreshPrivacySetting() {
    const setting = await getPrivacySetting();
    if (!setting) return;
    this.setData({
      privacyContractName: setting.contractName,
      privacyNeedAuth: setting.needAuthorization,
    });
  },

  // 由 app.js 的 wx.onNeedPrivacyAuthorization 转交过来：复制接龙文字等隐私接口调用前先弹窗征得同意。
  async handlePrivacyRequest(resolve) {
    this._privacyResolve = resolve;
    this._privacyRejected = false;
    const setting = await getPrivacySetting();
    this.setData({
      privacyShow: true,
      privacyContractName: (setting && setting.contractName) || this.data.privacyContractName || '',
      privacyNeedAuth: setting ? setting.needAuthorization : this.data.privacyNeedAuth,
    });
  },

  onPrivacyAgree() {
    const resolve = this._privacyResolve;
    this._privacyResolve = null;
    this.setData({ privacyShow: false, privacyNeedAuth: false });
    if (resolve) resolve({ buttonId: 'privacy-agree-btn', event: 'agree' });
    this.refreshPrivacySetting();
  },

  onPrivacyDisagree() {
    const resolve = this._privacyResolve;
    this._privacyResolve = null;
    this._privacyRejected = true;
    this._copying = false;
    this.setData({ privacyShow: false });
    if (resolve) resolve({ event: 'disagree' });
    this.showCopyFallback(COPY_PRIVACY_REJECT_MESSAGE);
  },

  async load() {
    if (!this.id) {
      this.setData({ loading: false, error: '接龙不存在或已删除' });
      return;
    }
    this.setData({ loading: true, error: '', actionError: '' });
    try {
      await ensureLogin();
      const data = await request(`/api/staff/jielong/activities/${encodeURIComponent(this.id)}`);
      this._loaded = true;
      this.applyActivity(data && data.activity);
    } catch (error) {
      this._loaded = true;
      if (isLoggedOutError(error)) {
        this.setData({ loading: false, needLogin: true, error: '' });
        return;
      }
      const message = describeStaffError(error);
      this.setData({
        loading: false,
        needLogin: false,
        needVerify: error.code === 'STAFF_ONLY' || error.code === 'STAFF_DISABLED',
        error: message,
      });
    }
  },

  applyActivity(activity) {
    if (!activity) {
      this.setData({ loading: false, error: '接龙不存在或已删除' });
      return;
    }
    const summary = activity.summary || { totalPeople: 0, totalQuantity: 0, optionCounts: [] };
    const recommendedIndex = Number.isInteger(activity.recommendedIndex) ? activity.recommendedIndex : 0;
    const options = (activity.options || []).map((option) => Object.assign({}, option, { selected: false }));
    const recommendedOptionIndex = recommendedIndex >= 0 && recommendedIndex < options.length ? recommendedIndex : 0;
    const entries = (activity.entries || []).map((entry, index) => ({
      id: entry.id,
      seq: entry.seq || index + 1,
      name: entry.name,
      optionIndex: entry.optionIndex,
      optionLabel: entry.optionLabel,
      quantity: entry.quantity,
      note: entry.note || '',
      mine: Boolean(entry.mine),
      text: entry.text || fallbackEntryText(entry, index),
    }));
    const myEntries = Array.isArray(activity.myEntries)
      ? activity.myEntries.map((entry, index) => ({
        id: entry.id,
        seq: entry.seq || 0,
        name: entry.name,
        optionIndex: entry.optionIndex,
        optionLabel: entry.optionLabel,
        quantity: entry.quantity,
        note: entry.note || '',
        mine: true,
        text: entry.text || fallbackEntryText(entry, index),
      }))
      : entries.filter((entry) => entry.mine);
    const shareText = activity.shareText != null
      ? String(activity.shareText || '')
      : entries.map((entry) => entry.text).join('\n');
    // 新增客户订单默认值：客户姓名留空、套餐默认推荐项、份数默认 1、备注留空。
    const form = { name: '', optionIndex: recommendedOptionIndex, quantity: 1, note: '' };
    for (const option of options) option.selected = option.index === form.optionIndex;
    this.setData({
      loading: false,
      error: '',
      actionError: '',
      needLogin: false,
      needVerify: false,
      activity,
      entries,
      myEntries,
      summary,
      shareText,
      options,
      form,
      editingEntryId: '',
      fixedFormatText: activity.formatText || FIXED_FORMAT_TEXT,
      notice: activity.notice || '',
      recommendedIndex,
      canJoin: Boolean(activity.canJoin),
      canClose: Boolean(activity.canClose),
      isCreator: Boolean(activity.isCreator),
      creatorName: activity.creatorName || '',
      status: activity.status || '',
      statusText: activity.statusText || (activity.status === 'active' ? '进行中' : '已结束'),
      deadlineText: formatTime(activity.deadline),
      closed: Boolean(activity.closed),
      closedAtText: activity.closedAt ? formatTime(activity.closedAt) : '',
      forwardNotice: '',
      forwardNoticeType: '',
    });
  },

  onNameInput(e) {
    this.setData({ 'form.name': (e && e.detail && e.detail.value) || '', actionError: '' });
  },

  onNoteInput(e) {
    this.setData({ 'form.note': (e && e.detail && e.detail.value) || '', actionError: '' });
  },

  onQuantityInput(e) {
    const raw = String((e && e.detail && e.detail.value) || '').trim();
    if (raw === '') {
      this.setData({ 'form.quantity': 1, actionError: '' });
      return;
    }
    if (!/^\d+$/.test(raw)) return;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 1) return;
    this.setData({ 'form.quantity': value, actionError: '' });
  },

  stepQuantity(e) {
    if (!this.data.canJoin) {
      toast(this.data.closed ? '接龙已关闭' : '接龙已截止');
      return;
    }
    const delta = Number(e.currentTarget.dataset.delta || 0);
    const current = Number(this.data.form.quantity) || 1;
    const quantity = current + delta;
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      if (delta < 0) this.setData({ 'form.quantity': 1 });
      else toast('份数过大');
      return;
    }
    this.setData({ 'form.quantity': quantity, actionError: '' });
  },

  pickOption(e) {
    if (!this.data.canJoin) {
      toast(this.data.closed ? '接龙已关闭' : '接龙已截止');
      return;
    }
    const index = Number(e.currentTarget.dataset.index);
    if (!this.data.options.some((option) => option.index === index)) return;
    const options = this.data.options.map((option) => Object.assign({}, option, { selected: option.index === index }));
    this.setData({ 'form.optionIndex': index, options, actionError: '' });
  },

  editEntry(e) {
    const entryId = e.currentTarget.dataset.id;
    if (!entryId) return;
    if (!this.data.canJoin) {
      const message = this.data.closed ? '接龙已关闭，无法修改' : '接龙已截止，无法修改';
      this.setData({ actionError: message });
      toast(message);
      return;
    }
    const entry = (this.data.myEntries || []).find((item) => item.id === entryId);
    if (!entry) return toast('记录不存在或已取消');
    let optionIndex = Number(entry.optionIndex);
    if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= this.data.options.length) {
      optionIndex = this.data.recommendedIndex >= 0 && this.data.recommendedIndex < this.data.options.length
        ? this.data.recommendedIndex
        : 0;
    }
    const options = this.data.options.map((option) => Object.assign({}, option, { selected: option.index === optionIndex }));
    this.setData({
      editingEntryId: entryId,
      options,
      form: {
        name: entry.name,
        optionIndex,
        quantity: entry.quantity,
        note: entry.note || '',
      },
      actionError: '',
    }, () => {
      // 表单在详情页上方，点「修改」后滚动到表单区域便于直接编辑。
      if (typeof wx.pageScrollTo === 'function') {
        wx.pageScrollTo({ selector: '#order-form', duration: 200, fail: () => {} });
      }
    });
  },

  cancelEdit() {
    const recommendedIndex = this.data.recommendedIndex >= 0 && this.data.recommendedIndex < this.data.options.length
      ? this.data.recommendedIndex
      : 0;
    const options = this.data.options.map((option) => Object.assign({}, option, { selected: option.index === recommendedIndex }));
    this.setData({
      editingEntryId: '',
      options,
      form: { name: '', optionIndex: recommendedIndex, quantity: 1, note: '' },
      actionError: '',
    });
  },

  async submitEntry() {
    if (this.data.submitting || !this.data.activity) return;
    if (!this.data.canJoin) {
      const message = this.data.closed ? '接龙已关闭，无法操作' : '接龙已截止，无法操作';
      this.setData({ actionError: message });
      toast(message);
      return;
    }
    const fail = (message) => {
      this.setData({ actionError: message });
      toast(message);
    };
    const form = this.data.form || {};
    const name = String(form.name || '').trim();
    const note = String(form.note || '').trim();
    const optionIndex = Number(form.optionIndex);
    const quantity = Number(form.quantity);
    if (!name) return fail('请填写客户姓名');
    if (name.length > 20) return fail('客户姓名不超过 20 个字符');
    if (/[\r\n]/.test(name)) return fail('客户姓名不能包含换行');
    if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= this.data.options.length) return fail('请选择套餐选项');
    if (!Number.isSafeInteger(quantity) || quantity < 1) return fail('份数需为正整数');
    if (note.length > 60) return fail('备注不超过 60 个字符');
    if (/[\r\n]/.test(note)) return fail('备注不能包含换行');

    const editingEntryId = this.data.editingEntryId;
    const path = editingEntryId
      ? `/api/staff/jielong/activities/${encodeURIComponent(this.id)}/entries/${encodeURIComponent(editingEntryId)}`
      : `/api/staff/jielong/activities/${encodeURIComponent(this.id)}/entries`;
    this.setData({ submitting: true, actionError: '' });
    try {
      await request(path, {
        method: editingEntryId ? 'PUT' : 'POST',
        data: { name, optionIndex, quantity, note },
      });
      toast(editingEntryId ? '已保存修改' : '订单已提交');
      this.setData({ editingEntryId: '' });
      await this.load();
    } catch (error) {
      const message = describeStaffError(error);
      this.setData({
        actionError: message,
        needLogin: isLoggedOutError(error),
        needVerify: error.code === 'STAFF_ONLY' || error.code === 'STAFF_DISABLED',
      });
      toast(message);
      if (
        error.code === 'JIELONG_CLOSED'
        || error.code === 'JIELONG_ENDED'
        || error.code === 'ENTRY_NOT_FOUND'
        || error.code === 'ENTRY_FORBIDDEN'
      ) {
        await this.load();
      }
    } finally {
      this.setData({ submitting: false });
    }
  },

  confirmModal(options) {
    return new Promise((resolve) => {
      wx.showModal({
        title: options.title,
        content: options.content,
        confirmText: options.confirmText || '确定',
        cancelText: options.cancelText || '取消',
        success: ({ confirm }) => resolve(Boolean(confirm)),
        fail: () => resolve(false),
      });
    });
  },

  async cancelEntry(e) {
    const entryId = e.currentTarget.dataset.id;
    if (this.data.cancelling || !this.data.activity || !entryId) return;
    if (!this.data.canJoin) {
      const message = this.data.closed ? '接龙已关闭，无法取消' : '接龙已截止，无法取消';
      this.setData({ actionError: message });
      toast(message);
      return;
    }
    const confirmed = await this.confirmModal({
      title: '取消客户订单',
      content: '确定取消这条客户订单记录吗？',
      confirmText: '取消订单',
      cancelText: '再想想',
    });
    if (!confirmed) return;
    this.setData({ cancelling: true, actionError: '' });
    try {
      await request(`/api/staff/jielong/activities/${encodeURIComponent(this.id)}/entries/${encodeURIComponent(entryId)}`, {
        method: 'DELETE',
      });
      toast('已取消该订单');
      if (this.data.editingEntryId === entryId) this.setData({ editingEntryId: '' });
      await this.load();
    } catch (error) {
      const message = describeStaffError(error);
      this.setData({ actionError: message });
      toast(message);
      if (error.status === 409 || error.status === 404 || error.code === 'ENTRY_FORBIDDEN') await this.load();
    } finally {
      this.setData({ cancelling: false });
    }
  },

  async closeActivity() {
    if (this.data.closing || !this.data.activity || !this.data.canClose) return;
    const confirmed = await this.confirmModal({
      title: '关闭接龙',
      content: '关闭后员工将无法新增、修改或取消客户订单，是否继续？',
      confirmText: '关闭接龙',
      cancelText: '暂不',
    });
    if (!confirmed) return;
    this.setData({ closing: true, actionError: '' });
    try {
      await request(`/api/staff/jielong/activities/${encodeURIComponent(this.id)}/close`, { method: 'POST' });
      toast('接龙已关闭');
      await this.load();
    } catch (error) {
      const message = describeStaffError(error);
      this.setData({ actionError: message });
      toast(message);
    } finally {
      this.setData({ closing: false });
    }
  },

  showCopyFallback(message) {
    const text = String(this.data.shareText || '').trim();
    this.setData({
      copyFallbackShow: Boolean(text),
      copyFallbackText: text,
      copyError: message,
    });
    // 只在名单卡片内展示兜底区（错误原因 + 可长按文字 + 关闭按钮），不再叠加 toast / showModal。
  },

  closeCopyFallback() {
    this.setData({ copyFallbackShow: false, copyFallbackText: '', copyError: '' });
  },

  async forwardActivity() {
    if (this.data.forwarding || !this.data.activity) return;
    const entries = this.data.entries || [];
    if (!entries.length) {
      const message = '暂无接龙记录';
      this.setData({ forwardNotice: message, forwardNoticeType: 'info' });
      toast(message);
      return;
    }
    this.setData({ forwarding: true, forwardNotice: '', forwardNoticeType: '' });
    try {
      const data = await request(`/api/staff/jielong/activities/${encodeURIComponent(this.id)}/forward`, {
        method: 'POST',
      });
      if (data && data.forwarded) {
        this.setData({ forwardNotice: FORWARD_SUCCESS_MESSAGE, forwardNoticeType: 'success' });
        toast(FORWARD_SUCCESS_MESSAGE);
        return;
      }
      // configured:false 表示服务端尚未配置转发目标，不是失败，使用中性提示。
      const message = data && data.configured === false
        ? FORWARD_UNCONFIGURED_MESSAGE
        : (data && data.message) || FORWARD_UNCONFIGURED_MESSAGE;
      this.setData({ forwardNotice: message, forwardNoticeType: 'info' });
      toast(message);
    } catch (error) {
      // 外部转发失败只在名单卡片内提示，不影响页面其他内容。
      const message = describeStaffError(error) || FORWARD_FAILED_FALLBACK;
      this.setData({ forwardNotice: message, forwardNoticeType: 'error' });
      toast(message);
    } finally {
      this.setData({ forwarding: false });
    }
  },

  copyShareText() {
    const text = String(this.data.shareText || '').trim();
    const entries = this.data.entries || [];
    if (!entries.length || !text) {
      toast('暂无接龙记录');
      return;
    }
    if (this._copying) return;
    const complete = () => {
      this._copying = false;
      this._privacyRejected = false;
      this.setData({ copyFallbackShow: false, copyFallbackText: '', copyError: '' });
      toast('已复制，可直接粘贴到微信发送');
    };
    const fail = (err) => {
      this._copying = false;
      const errMsg = (err && (err.errMsg || err.message)) || '';
      const errno = err && (err.errno !== undefined ? err.errno : err.errcode);
      let message;
      if (this._privacyRejected) {
        message = COPY_PRIVACY_REJECT_MESSAGE;
      } else if (errno === 112 || COPY_UNDECLARED_RE.test(errMsg)) {
        // 例如 errno 112「setClipboardData:fail api scope is not declared in the privacy agreement」：
        // 表示当前生效的《用户隐私保护指引》尚未声明剪切板用途，不是用户拒绝授权。
        message = COPY_UNDECLARED_MESSAGE;
      } else if (/privacy|deny|auth/i.test(errMsg)) {
        message = COPY_PRIVACY_REJECT_MESSAGE;
      } else {
        message = COPY_FAILED_MESSAGE;
      }
      this._privacyRejected = false;
      this.showCopyFallback(message);
    };
    if (typeof wx.setClipboardData !== 'function') {
      this.showCopyFallback(COPY_FAILED_MESSAGE);
      return;
    }
    this._copying = true;
    this._privacyRejected = false;
    wx.setClipboardData({
      data: text,
      success: complete,
      fail,
    });
  },
});
