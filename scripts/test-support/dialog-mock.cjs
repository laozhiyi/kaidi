'use strict';
const vm = require('node:vm');

function mockDialogs(platform = {}, getPages = () => []) {
  const open = (name, options) => new Promise(resolve => {
    const success = result => {
      resolve(result);
      if (options.success) options.success(result);
    };
    const fail = result => {
      resolve(result);
      if (options.fail) options.fail(result);
    };
    if (platform[name]) platform[name]({ ...options, success, fail });
    else {
      const result = { confirm: false, cancel: true, tapIndex: -1 };
      fail(result);
      if (options.complete) options.complete(result);
    }
  });
  return {
    showModal: options => open('showModal', options),
    showActionSheet: options => open('showActionSheet', options),
    currentPage() { return getPages().slice(-1)[0]; },
  };
}

function runWithDialogs(source, globals, options) {
  return vm.runInNewContext(source, {
    ...globals,
    require(name) {
      if (name.endsWith('/dialog_helper.js')) return mockDialogs(globals.wx, globals.getCurrentPages);
      return globals.require(name);
    },
  }, options);
}

module.exports = { mockDialogs, runWithDialogs };
