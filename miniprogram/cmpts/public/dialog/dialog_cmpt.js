const { cancelResult } = require('../../../helper/dialog_helper.js');

Component({
	options: { virtualHost: true },
	data: { dialog: null },
	lifetimes: {
		attached() { this._queue = []; },
		detached() { this.dismissDialogs(false); },
	},
	pageLifetimes: {
		show() { this._hidden = false; },
		hide() { this.dismissDialogs(); },
	},
	methods: {
		enqueueDialog(kind, options, finish) {
			if (this._hidden || !this._queue) return finish(cancelResult(kind), true);
			this._queue.push({ kind, options, finish });
			this.showNext();
		},
		showNext() {
			if (this._hidden || this._active || !this._queue.length) return;
			const entry = this._queue.shift(), options = entry.options;
			const content = String(options.content || '');
			const rows = Array.from(options.rows || [], ({ label, value }) => ({ label, value }));
			const profileSummary = options.profileSummary === true;
			const itemList = Array.from(options.itemList || []);
			const id = (this._dialogId || 0) + 1;
			this._dialogId = id;
			this._active = { ...entry, id };
			this.setData({ dialog: {
				id, kind: entry.kind,
				title: options.title === undefined && entry.kind === 'modal' ? '温馨提示' : options.title || '',
				content, rows, profileSummary,
				scrollBody: !profileSummary && (rows.length > 3 || content.length > 110 || content.split('\n').length > 5),
				image: options.image || '', itemList,
				showCancel: options.showCancel !== false,
				cancelText: options.cancelText || '取消', confirmText: options.confirmText || '确定',
				confirmColor: options.confirmColor || '', cancelColor: options.cancelColor || '',
				itemColor: options.itemColor || '',
			} });
		},
		finishDialog(e, index) {
			const entry = this._active;
			if (!entry || Number(e.currentTarget.dataset.id) !== entry.id) return;
			if (entry.kind === 'modal' && index < 0 && entry.options.showCancel === false) return;
			this._active = null;
			this.setData({ dialog: null });
			try {
				if (entry.kind === 'sheet') {
					if (index < 0) entry.finish(cancelResult(entry.kind), true);
					else entry.finish({ tapIndex: index, errMsg: 'showActionSheet:ok' }, false);
				} else entry.finish({ confirm: index >= 0, cancel: index < 0, errMsg: 'showModal:ok' }, false);
			} finally { this.showNext(); }
		},
		dismissDialogs(clearView = true) {
			this._hidden = true;
			const entries = this._active ? [this._active, ...this._queue] : this._queue || [];
			this._active = null;
			this._queue = [];
			if (clearView && this.data.dialog) this.setData({ dialog: null });
			for (const entry of entries) entry.finish(cancelResult(entry.kind), true);
		},
		bindConfirm(e) { this.finishDialog(e, 0); },
		bindCancel(e) { this.finishDialog(e, -1); },
		bindBackdrop(e) { if (this._active && this._active.kind === 'sheet') this.bindCancel(e); },
		bindSelect(e) { this.finishDialog(e, Number(e.currentTarget.dataset.index)); },
		stop() {},
	},
});
