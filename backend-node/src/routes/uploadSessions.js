'use strict';

const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const response = require('../response');
const media = require('../services/mediaAssetService');
const assets = require('../services/assetService');
const jobs = require('../services/standaloneVideoUpscaleService');
const access = require('../services/projectAccessService');
const context = require('../services/billingRequestContext');
const { resolveStorageFile } = require('../utils/storagePath');

const PART = 2 * 1024 * 1024;
const digest = /^[a-f0-9]{64}$/;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

function describe(row) {
  return { id: row.id, part_size: PART, received_bytes: row.received_bytes, total_bytes: row.total_bytes, completed: !!row.result_id };
}

function fileMetadata(body) {
  const filename = String(body.filename || '').split(/[/\\]/).pop();
  const extension = path.extname(filename).toLowerCase();
  const upscale = body.purpose === 'upscale';
  if (!['media', 'upscale'].includes(body.purpose) || !filename || filename.length > 255 ||
      !media.EXTENSIONS.video.includes(extension) || (upscale && !['.mp4', '.mov'].includes(extension))) {
    fail(400, '视频格式不支持分片上传');
  }
  if (!Number.isSafeInteger(body.size) || body.size < 12 || body.size > media.LIMITS.video * 1024 ** 2) fail(400, '视频大小超出范围');
  if (typeof body.sha256 !== 'string' || !digest.test(body.sha256) ||
      typeof body.client_id !== 'string' || !/^[\w-]{12,96}$/.test(body.client_id)) fail(400, '上传编号或校验值错误');
  const mime = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.m4v': 'video/x-m4v' }[extension];
  return JSON.stringify({ filename, mime, name: String(body.name || filename).slice(0, 255), category: String(body.category || '').slice(0, 80) });
}

// Separate from the legacy temporary upload sweep. The client never supplies a
// filesystem path. Refuse redirected directories and non-regular partial files.
function partial(root, row) {
  const dir = path.join(root, '.upload-parts');
  fs.mkdirSync(dir, { recursive: true });
  if (fs.lstatSync(dir).isSymbolicLink() || fs.realpathSync(dir) !== path.join(fs.realpathSync(root), '.upload-parts')) fail(400, '分片目录不可用');
  if (!/^[a-f0-9-]{36}$/.test(row.id)) fail(400, '上传编号无效');
  const file = path.join(dir, row.id + '.part');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) fail(400, '分片文件不可用');
  return file;
}

module.exports = function uploadSessions(db, cfg, log) {
  const router = express.Router();
  const root = media.resolveStoragePath(cfg);
  const finishing = new Map();
  const writing = new Map();
  const scope = req => [req.auth.id, context.current()?.tenant_id || 0];
  const owned = req => {
    const row = db.prepare('SELECT * FROM media_upload_sessions WHERE id=? AND owner_user_id=? AND tenant_id=?')
      .get(req.params.id, ...scope(req));
    if (!row) fail(404, '上传记录不存在');
    if (row.drama_id) access.requireAccess(db, row.drama_id, req.auth.id, 'edit');
    return row;
  };

  router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  router.post('/', (req, res) => {
    const body = req.body || {};
    const meta = fileMetadata(body);
    const dramaId = body.drama_id == null ? null : Number(body.drama_id);
    if (dramaId !== null) {
      if (body.purpose !== 'media' || !Number.isSafeInteger(dramaId) || dramaId < 1) fail(400, '项目编号无效');
      access.requireAccess(db, dramaId, req.auth.id, 'edit');
    }
    const key = [...scope(req), body.client_id];
    const now = new Date().toISOString();
    db.prepare('INSERT INTO media_upload_sessions(id,owner_user_id,tenant_id,client_id,drama_id,purpose,file_json,total_bytes,checksum,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING')
      .run(randomUUID(), ...key, dramaId, body.purpose, meta, body.size, body.sha256, now, now);
    const row = db.prepare('SELECT * FROM media_upload_sessions WHERE owner_user_id=? AND tenant_id=? AND client_id=?').get(...key);
    if (row.drama_id !== dramaId || row.purpose !== body.purpose || row.file_json !== meta ||
        row.total_bytes !== body.size || row.checksum !== body.sha256) fail(409, '该上传编号已绑定其他文件');
    response.success(res, describe(row));
  });

  async function writePart(row, offset, bytes) {
    // Never truncate a concurrent writer. Only identical bytes may be retried at
    // this offset, and an interrupted write has no committed progress yet.
    const flags = fs.constants.O_WRONLY | (offset ? 0 : fs.constants.O_CREAT) | (fs.constants.O_NOFOLLOW || 0);
    const fd = await fs.promises.open(partial(root, row), flags, 0o600);
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size < offset) fail(409, '分片文件不完整');
      let n = 0;
      while (n < bytes.length) {
        const { bytesWritten } = await fd.write(bytes, n, bytes.length - n, offset + n);
        if (!bytesWritten) fail(503, '分片写入不完整');
        n += bytesWritten;
      }
      await fd.datasync();
    } finally { await fd.close(); }
  }

  router.get('/:id', (req, res) => response.success(res, describe(owned(req))));
  router.put('/:id/parts/:number', (req, _res, next) => { owned(req); next(); },
    express.raw({ type: 'application/octet-stream', limit: PART, inflate: false }), async (req, res) => {
      const index = Number(req.params.number);
      const bytes = req.body;
      if (!Number.isSafeInteger(index) || index < 0 || !Buffer.isBuffer(bytes)) fail(400, '无效分片');
      const sha = createHash('sha256').update(bytes).digest('hex');
      if (sha !== req.get('X-Chunk-SHA256')) fail(400, '分片校验失败');
      const offset = index * PART;
      // Reserve a digest before releasing the SQLite lock. Disk writes and
      // fsync must not block unrelated requests or hold the database writer.
      const row = db.transaction(() => {
        const row = owned(req);
        const old = db.prepare('SELECT checksum FROM media_upload_parts WHERE upload_id=? AND part_number=?').get(row.id, index);
        if ((old || offset < row.received_bytes) && old?.checksum !== sha) fail(409, '分片内容不一致');
        if (offset < row.received_bytes) return row;
        if (row.result_id || offset !== row.received_bytes || offset >= row.total_bytes) fail(409, '请从已确认位置继续上传');
        if (bytes.length !== Math.min(PART, row.total_bytes - offset)) fail(400, '分片长度错误');
        if (index === 0 && !media.hasExpectedSignature(bytes, 'video')) fail(400, '视频文件内容错误');
        if (!old) db.prepare('INSERT INTO media_upload_parts(upload_id,part_number,checksum) VALUES (?,?,?)').run(row.id, index, sha);
        return row;
      }).immediate();
      if (row.received_bytes > offset) return response.success(res, describe(row));
      const key = row.id + ':' + index;
      if (!writing.has(key)) writing.set(key, writePart(row, offset, bytes).finally(() => writing.delete(key)));
      await writing.get(key);
      owned(req);
      db.prepare('UPDATE media_upload_sessions SET received_bytes=?,updated_at=? WHERE id=? AND received_bytes=? AND result_id IS NULL')
        .run(offset + bytes.length, new Date().toISOString(), row.id, offset);
      response.success(res, describe(owned(req)));
    });

  function result(req, row) {
    const upscale = row.purpose === 'upscale';
    const record = upscale ? jobs.owned(db, req.auth, row.result_id) : assets.getByIdForOwner(db, row.result_id, req.auth.id);
    if (!record) fail(404, '上传结果已不可用');
    const location = resolveStorageFile(root, upscale ? record.source_path : record.local_path);
    if (fs.statSync(location).size !== row.total_bytes) fail(409, '上传文件长度校验失败');
    fs.accessSync(location, fs.constants.R_OK);
    return upscale ? jobs.publicJob(record) : { asset: record };
  }

  async function finish(req, row) {
    const file = partial(root, row);
    const meta = JSON.parse(row.file_json);
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    if (hash.digest('hex') !== row.checksum) fail(400, '视频完整性校验失败，请重新选择原文件');
    const input = { path: file, originalname: meta.filename, mimetype: meta.mime, size: row.total_bytes };
    // The importer moves its input. Keep the resumable copy until the final
    // object, its registration and the upload receipt are all available.
    const register = create => db.transaction(() => {
      if (owned(req).result_id) fail(409, '上传已完成，请重新查询');
      const record = create();
      db.prepare('UPDATE media_upload_sessions SET result_id=?,updated_at=? WHERE id=?')
        .run(String(record.id), new Date().toISOString(), row.id);
      return record;
    }).immediate();
    try {
      if (row.purpose === 'upscale') {
        await jobs.importVideo(db, cfg, req.auth, { ...input, resumable: true }, meta.name, register);
      } else {
        const temp = path.join(path.dirname(file), randomUUID() + path.extname(meta.filename));
        await fs.promises.copyFile(file, temp, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
        await media.upload(db, cfg, log, { ...input, path: temp }, {
          name: meta.name, category: meta.category, drama_id: row.drama_id, owner_user_id: req.auth.id,
        }, register);
      }
    } catch (error) {
      if (!owned(req).result_id) throw error;
    }
    const data = result(req, owned(req));
    try {
      if (partial(root, row) === file && resolveStorageFile(root, file) === fs.realpathSync(file)) fs.unlinkSync(file);
    } catch (error) { log.warn('已确认的上传分片清理失败', { upload_id: row.id, code: error.code }); }
    return data;
  }

  router.post('/:id/complete', async (req, res) => {
    const row = owned(req);
    if (row.result_id) return response.success(res, result(req, row));
    if (row.received_bytes !== row.total_bytes) fail(409, '视频分片尚未上传完整');
    if (!finishing.has(row.id)) {
      const pending = finish(req, row).finally(() => finishing.delete(row.id));
      finishing.set(row.id, pending);
    }
    await finishing.get(row.id);
    response.success(res, result(req, owned(req)));
  });

  router.use((error, _req, res, _next) => {
    const status = Number(error.status || 400);
    const message = error.code && !error.status ? '上传存储暂不可用，请稍后续传' : error.message;
    response.error(res, error.code && !error.status ? 503 : status, 'UPLOAD_SESSION_ERROR', message);
  });
  return router;
};
