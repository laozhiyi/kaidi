function open(kind, options, owner) {
	const page = owner === undefined ? currentPage() : owner;
	return new Promise(resolve => {
		const finish = (result, dismissed) => {
			resolve(result);
			try {
				const callback = dismissed ? options.fail : options.success;
				if (callback) callback(result);
			} finally {
				if (options.complete) options.complete(result);
			}
		};
		const findHost = () => page && page === currentPage() && page.selectComponent && page.selectComponent('#app-dialog');
		const host = findHost();
		if (host) host.enqueueDialog(kind, options, finish);
		else if (page && typeof wx.nextTick === 'function') {
			// An onLoad request can arrive before the page's child components are ready.
			wx.nextTick(() => {
				const ready = findHost();
				if (ready) ready.enqueueDialog(kind, options, finish);
				else finish(cancelResult(kind), true);
			});
		} else finish(cancelResult(kind), true);
	});
}

function currentPage() {
	const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
	return pages[pages.length - 1];
}

function cancelResult(kind) {
	return kind === 'sheet'
		? { tapIndex: -1, errMsg: 'showActionSheet:fail cancel' }
		: { confirm: false, cancel: true, errMsg: 'showModal:fail cancel' };
}

function showModal(options, page) {
	return open('modal', options, page);
}

function showActionSheet(options, page) {
	return open('sheet', options, page);
}

module.exports = { showModal, showActionSheet, cancelResult, currentPage };
