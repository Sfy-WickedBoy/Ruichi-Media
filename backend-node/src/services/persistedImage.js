'use strict';

const fs = require('node:fs');
const { normalizeStorageKey, resolveStorageFile } = require('../utils/storagePath');
const { resolveStoragePath } = require('./mediaAssetService');

function url(cfg, localPath) {
  try {
    const key = normalizeStorageKey(localPath);
    const absolute = resolveStorageFile(resolveStoragePath(cfg), key);
    fs.accessSync(absolute, fs.constants.R_OK);
    if (fs.statSync(absolute).size > 0) return '/static/' + key;
  } catch (_) { /* No remote URL fallback for completed images. */ }
  throw new Error('生成图片未能保存到本地，请核对生成记录');
}

module.exports = { url };
