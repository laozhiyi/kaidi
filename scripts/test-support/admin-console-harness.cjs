'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { runWithDialogs } = require('./dialog-mock.cjs');
const root = path.resolve(__dirname, '../..');
const mini = path.join(root, 'miniprogram');
function harness(relative, get = () => ({}), options = {}) {
  let definition;
  const calls = [], navigation = [], errors = [], patches = [], scrolls = [], events = [], confirmations = [], sheets = [], cache = {};
  const wx = {
    setNavigationBarColor() {}, setNavigationBarTitle() {}, stopPullDownRefresh() {}, showToast() {}, showLoading() {}, hideLoading() {},
    previewImage(data) { if (data.success) data.success(); }, makePhoneCall() {},
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getImageInfo(data) { data.success({path:data.src}); },
    getFileSystemManager() { return {copyFile(data) { data.success(); }}; },
    setClipboardData: data => events.push({ copy: data.data }),
    pageScrollTo: data => scrolls.push(data),
    chooseMedia(data) {
      if (options.mediaCancelled) { if (data.fail) data.fail({ errMsg: 'chooseMedia:fail cancel' }); if (data.complete) data.complete(); return; }
      if (data.success) data.success({ tempFiles: [{ tempFilePath: 'wxfile://tmp/qr.png', size: 640 * 1024 }] });
      if (data.complete) data.complete();
    },
    showModal(data) { confirmations.push(data); if (data.success) data.success({ confirm: options.confirm !== false }); },
    showActionSheet(data) { sheets.push(data); },
    navigateTo: data => { navigation.push({ ...data, method: 'navigateTo' }); if (data.complete) data.complete(); },
    redirectTo: data => { navigation.push({ ...data, method: 'redirectTo' }); if (data.complete) data.complete(); },
    reLaunch: data => navigation.push({ ...data, method: 'reLaunch' }),
    navigateBack: () => navigation.push({ method: 'navigateBack' })
  };
  const Ops = {
    get: async (route, params) => { calls.push({ route, params }); return get(route, params); },
    command: async (route, params) => { calls.push({ route, params, command: true }); return get(route, params); },
    error: error => errors.push(error && (error.msg || error.message) || String(error))
  };
  const Admin = { isAdmin(page, superOnly) { if (options.denied || (superOnly && options.superAdmin === false)) return false; page.setData({ isAdmin: true, isSuperAdmin: options.superAdmin !== false, isRootAdmin: options.root === true, admin: { name: 'admin', type: options.superAdmin === false ? 0 : 1, userId: options.selfUserId || '', root: options.root === true } }); return true; }, clearAdminToken() { events.push({ logout: true }); } };
  Admin.getAdminToken = () => ({platform:options.platform !== false});
  // 与后端 Roles 同规则：root（初始管理员）可管全部；普通超管不能管超管；管理员只能管客服。
  Admin.getAdminRole = () => options.root === true ? 'root' : (options.superAdmin === false ? 'admin' : 'super');
  Admin.canManageRole = role => options.root === true ? true : options.superAdmin === false ? !['super', 'admin'].includes(String(role || '')) : !['root', 'super'].includes(String(role || ''));
  Admin.canGrantRole = role => options.root === true ? true : options.superAdmin === false ? (!role || role === 'service') : (!role || ['admin', 'service'].includes(role));
  // Use the production validation rules and content summary helper.
  const adminModule = { exports: {} };
  runWithDialogs(fs.readFileSync(path.join(mini, 'comm/biz/admin_biz.js'), 'utf8'), { module: adminModule, require: request => request.endsWith('/base_biz.js') ? class {} : {} });
  for (const name of ['CHECK_FORM_MGR_ADD', 'CHECK_FORM_MGR_EDIT', 'CHECK_FORM_MGR_PWD', 'setContentDesc']) Admin[name] = adminModule.exports[name];
  const cloud = {
    callCloud: async (route, params) => ({ code: 200, data: await Ops.get(route, params) }),
    callCloudSumbit: async (route, params) => ({ code: 200, data: await Ops.command(route, params) }),
    callCloudData: async (route, params) => Ops.get(route, params),
    transRichEditorTempPics: async (content, folder, id, route) => { await Ops.command(route, { id, content, folder }); return content; },
    // uploadResult 传空串表示「上传没拿到 fileID」，用于覆盖失败分支。
    transTempPicOne: async (image, folder, id, check) => { events.push({ upload: image, folder, check }); return options.uploadResult !== undefined ? options.uploadResult : 'cloud://crun/setup/qr-new.png'; },
    getTempFileURLOne: async fileID => 'https://example.invalid/temp.png?file=' + encodeURIComponent(fileID),
    transCoverTempPics: async (images, folder, id, route) => Ops.command(route, { id, images, folder }),
    transFormsTempPics: async (forms, folder, id, route) => Ops.command(route, { id, forms, folder })
  };
  const pageHelper = {
    anchor() {},
    model(page, e) { page.setData({ [e.currentTarget.dataset.item]: e.detail.value }); },
    showModal(message) { errors.push(message); },
    showSuccToast(message, duration, callback) { if (callback) callback(); },
    getPrevPage: () => options.parent,
    modifyPrevPageListNodeObject() {},
    url(e) { const data = e.currentTarget.dataset; if (data.type === 'back') wx.navigateBack(); else if (data.url) wx.navigateTo({ url: data.url }); }
  };
  function evaluate(file, page = false) {
    const absolute = path.join(mini, file);
    if (!page && cache[absolute]) return cache[absolute];
    const module = { exports: {} };
    runWithDialogs(fs.readFileSync(absolute, 'utf8'), {
      module, exports: module.exports, console, wx, Date, setTimeout, clearTimeout,
      getApp: () => ({ globalData: { customBarHeight: 64 } }),
      getCurrentPages: () => Array(options.stackLength || 1).fill({}),
      Page: value => { definition = value; }, Component: value => { definition = value; },
      require(request) {
        if (request.endsWith('/operations_biz.js')) return Ops;
        if (request.endsWith('/tenant_biz.js')) return {directory:async load => load()};
        if (request.endsWith('/admin_biz.js')) return Admin;
        if (request.endsWith('/cloud_helper.js')) return cloud;
        if (request.endsWith('/page_helper.js')) return pageHelper;
        if (request.endsWith('/cache_helper.js')) return { remove() {}, get() {} };
        if (request.endsWith('/passport_biz.js')) return { getToken: () => ({ id: 'sample-user-id' }), setToken() {}, loginByUser: async () => ({ id: 'sample-user-id' }) };
        if (request.endsWith('/base_biz.js')) return class {};
        if (request.endsWith('/data_helper.js')) return {};
        // 内容安全校验依赖服务市场，测试里默认「不可用」（返回 null），
        // 需要模拟命中风险时传 options.imgCheck = false。
        if (request.endsWith('/content_check_helper.js')) return {
          imgCheck: async () => (options.imgCheck === undefined ? null : options.imgCheck),
          imgTypeCheck: image => /\.(png|jpe?g)$/i.test(String(image || '')),
          imgSizeCheck: (size, max) => size < max
        };
        if (request.endsWith('/public_biz.js')) return { removeCacheList() {}, getRichEditorDesc: (desc, content) => desc || content.filter(item => item.type === 'text').map(item => item.val).join('').slice(0, 100) };
        if (request.endsWith('/file_helper.js')) return { openDoc: (title, url) => events.push({ open: url, title }) };
        if (/\/(?:admin_(?:console|settings|export|catalog|manager_form|news)_biz|mail_ui_biz|address_biz|news_biz|validate|project_setting|feedback_group|feedback_image_biz|chat_page)\.js$/.test(request)) return evaluate(path.relative(mini, path.resolve(path.dirname(absolute), request)));
        throw new Error('Unexpected dependency: ' + request);
      }
    }, { filename: absolute });
    cache[absolute] = module.exports;
    return module.exports;
  }
  evaluate(relative.startsWith('projects/') ? relative : 'projects/crun/pages/admin/' + relative, true);
  const page = { ...definition, data: JSON.parse(JSON.stringify(definition.data || {})),
    setData(values, callback) {
      patches.push(values);
      for (const [key, value] of Object.entries(values)) {
        const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.'); let target = this.data;
        for (const name of parts.slice(0, -1)) target = target[name] ||= {};
        target[parts.at(-1)] = value;
      }
      if (callback) callback();
    },
    getOpenerEventChannel: () => ({ emit: name => events.push({ emit: name }) }),
    selectComponent: id => options.components && options.components[id]
  };
  if (definition.methods) Object.assign(page, definition.methods);
  return { page, calls, navigation, errors, patches, scrolls, events, confirmations, sheets, UI: evaluate('projects/crun/biz/admin_console_biz.js'), Ops, Admin };
}
module.exports = { harness, root, mini };
