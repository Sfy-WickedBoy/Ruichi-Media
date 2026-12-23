'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { resolveStorageFile } = require('../utils/storagePath');
const credit = require('./linkCredit');
const { safeTag } = credit;
const costTransport = require('./costTransport');

const MiB = 1024 * 1024;
const requestLimit = 64 * MiB;

// Do not return raw upstream errors, signed URLs, prompts or credentials.
function responseError(status, error, headers) {
  const code = safeTag(error?.code || error?.type);
  const param = safeTag(error?.param);
  const hint = ({
    400: '请检查参数和引擎能力', 401: '请核对站点和 API Key', 402: '请检查 DPU 余额和预算',
    403: '请检查引擎权限', 404: '请重新获取模型', 413: '请缩小输入文件', 429: '请求受限，请稍后再试',
  })[status] || '未取得确定结果，请核对供应商账单';
  const details = ['HTTP ' + status, code, param, headers.get('x-should-retry') === 'false' && '请勿重试'].filter(Boolean);
  return new Error('LinkCredit 请求失败（' + details.join('，') + '），' + hint);
}

async function readJson(response, limit) {
  const chunks = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > limit) throw new Error('LinkCredit 响应过大');
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function readChatStream(response, evidence, onProgress, refresh) {
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let done = false;
  let finish = null;
  let errorEvent = false;
  let size = 0;
  function line(raw) {
    const value = raw.trim();
    if (/^event:\s*error$/i.test(value)) { errorEvent = true; return; }
    if (!value.startsWith('data:')) return;
    const content = value.slice(5).trim();
    if (content === '[DONE]') { done = true; return; }
    if (!content) return;
    const evt = JSON.parse(content);
    evidence.requestId ||= safeTag(evt.request_id);
    evidence.id ||= safeTag(evt.id);
    if (evt.usage) evidence.usage = evt.usage;
    if (evt.error || errorEvent) throw responseError(response.status, evt.error || evt, response.headers);
    const choice = evt.choices?.[0];
    if (choice?.finish_reason) finish = choice.finish_reason;
    const delta = choice?.delta?.content;
    if (typeof delta === 'string' && delta) {
      if (!text) onProgress?.(0, 'first_token', '');
      text += delta;
      onProgress?.(text.length, null, text);
    }
  }
  for await (const chunk of response.body) {
    refresh();
    size += chunk.length;
    if (size > 32 * MiB) throw new Error('LinkCredit 文本流过大');
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const part of lines) line(part);
  }
  line(buffer + decoder.decode());
  if (errorEvent) throw new Error('LinkCredit 返回流内错误');
  if (!done && !finish) throw new Error('LinkCredit 文本流在结束标记前中断');
  if (finish && finish !== 'stop') throw new Error(finish === 'length' ? 'LinkCredit 输出长度不足，回复已截断' : 'LinkCredit 未正常结束回复');
  return text;
}

// One submission only. LinkCredit can charge after a timeout or an undeliverable
// response. Keep the provider's request ID and any measured usage for review.
async function send(config, path, body, contentType, timeout, onProgress) {
  const controller = new AbortController();
  let timer;
  const refresh = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), timeout); };
  const evidence = {};
  let response;
  try {
    refresh();
    response = await fetch(credit.baseUrl(config.base_url) + path, {
      method: 'POST', body, redirect: 'manual', signal: controller.signal,
      headers: { Authorization: 'Bearer ' + credit.normalizedKey(config.api_key), 'Content-Type': contentType, 'X-Client-Request-Id': randomUUID() },
    });
    evidence.requestId = safeTag(response.headers.get('x-request-id'));
    const image = path.startsWith('/images/');
    let result;
    if (!response.ok) {
      const payload = await readJson(response, MiB).catch(() => null);
      evidence.requestId ||= safeTag(payload?.request_id);
      evidence.usage = payload?.usage;
      throw responseError(response.status, payload?.error, response.headers);
    }
    if (!image && response.headers.get('content-type')?.includes('text/event-stream')) {
      result = await readChatStream(response, evidence, onProgress, refresh);
    } else {
      const data = await readJson(response, (image ? 128 : 16) * MiB);
      evidence.requestId ||= safeTag(data?.request_id);
      evidence.id = safeTag(data?.id);
      evidence.usage = data?.usage;
      if (data?.error) throw responseError(response.status, data.error, response.headers);
      result = image ? data : data?.choices?.[0]?.message?.content;
      if (!image && data?.choices?.[0]?.finish_reason && data.choices[0].finish_reason !== 'stop') {
        throw new Error('LinkCredit 未正常结束回复');
      }
      if (!image && typeof result === 'string' && result) onProgress?.(result.length, null, result);
    }
    if (!image && (typeof result !== 'string' || !result.trim())) throw new Error('LinkCredit 未返回文本正文');
    return { status: response.status, body: result, usage: evidence.usage || null, provider_request_id: evidence.requestId || evidence.id || null };
  } catch (error) {
    const status = response?.status;
    const ambiguous = !status || status < 400 || status === 408 || status >= 500 || !!evidence.usage;
    const message = error.message?.startsWith('LinkCredit ') ? error.message
      : controller.signal.aborted ? 'LinkCredit 请求超时，请先核对用量' : 'LinkCredit 传输中断或响应格式异常，请先核对用量';
    throw Object.assign(new Error(message), {
      noRetry: true,
      cost_evidence: { status, ambiguous, usage: evidence.usage, provider_request_id: evidence.requestId || evidence.id || null },
    });
  } finally { clearTimeout(timer); }
}

async function chat(db, config, authorizationId, body, timeout, onProgress) {
  const { model, messages } = body;
  const vision = messages.some(message => Array.isArray(message.content));
  const payload = {
    model, messages, max_completion_tokens: body.max_tokens ?? body.max_completion_tokens,
    ...(!vision ? { stream: true, stream_options: { include_usage: true } } : {}),
  };
  const encoded = JSON.stringify(payload);
  if (Buffer.byteLength(encoded) > requestLimit) throw new Error('LinkCredit 对话请求不能超过 64 MiB');
  const auth = await credit.prepareDispatch(db, config, model, authorizationId, vision);
  credit.assertDispatch(db, config, auth);
  return costTransport.submit(() => send(config, '/chat/completions', encoded, 'application/json', timeout, onProgress),
    payload, auth.snapshot.linkcredit.trial_id ? auth.id : undefined);
}

function generationSize(value) {
  const match = /^(\d+)[x*](\d+)$/i.exec(String(value || '').trim());
  if (!match) return undefined;
  const ratio = Number(match[1]) / Number(match[2]);
  return ratio > 1.2 ? '1536x1024' : ratio < 1 / 1.2 ? '1024x1536' : '1024x1024';
}

async function imageFormat(bytes) {
  const image = require('sharp')(bytes, { limitInputPixels: 64 * 1024 * 1024, failOn: 'error' });
  const meta = await image.metadata();
  if (!['png', 'jpeg', 'webp'].includes(meta.format) || !meta.width || !meta.height) throw new Error('图片格式不支持');
  // Metadata alone can succeed for truncated images. Decode before archiving.
  await image.resize(1, 1).raw().toBuffer();
  return meta.format;
}

async function readReference(db, userId, source, cfg, root) {
  const media = require('./mediaAuthorizationService');
  const access = media.authorizeMediaPath(db, source, { id: userId }, { storageRoot: root });
  if (!access.allowed) throw new Error('LinkCredit 参考图不存在或无权使用，请选择已授权的本地素材');
  let bytes;
  try {
    if (fs.existsSync(path.join(root, access.key))) {
      const file = resolveStorageFile(root, access.key);
      if (fs.statSync(file).size >= 50000000) throw new Error();
      bytes = await fs.promises.readFile(file);
    } else {
      bytes = await require('./mediaStorageService').readMediaBuffer(cfg, root, access.key);
    }
    if (!bytes?.length || bytes.length >= 50000000) throw new Error();
    return { bytes, format: await imageFormat(bytes) };
  } catch {
    throw new Error('LinkCredit 参考图须是可读取的 PNG、JPEG 或 WebP，单张小于 50 MB');
  }
}

async function editRequest(db, userId, cfg, root, model, prompt, refs) {
  const form = new FormData();
  form.set('model', model);
  form.set('prompt', prompt);
  let size = Buffer.byteLength(prompt);
  for (const [i, source] of refs.entries()) {
    const { bytes, format } = await readReference(db, userId, source, cfg, root);
    size += bytes.length;
    if (size > requestLimit) throw new Error('LinkCredit 图片编辑请求不能超过 64 MiB');
    form.append(refs.length === 1 ? 'image' : 'image[]', new Blob([bytes], { type: 'image/' + format }), 'ref-' + i + '.' + format);
  }
  // Account for multipart headers and boundaries in the 64 MiB limit.
  const encoded = new Response(form);
  return { endpoint: '/images/edits', body: Buffer.from(await encoded.arrayBuffer()), contentType: encoded.headers.get('content-type') };
}

async function image(db, config, log, opts) {
  const { model, prompt, billing_authorization_id: authorizationId } = opts;
  const refs = opts.reference_image_urls || [];
  if (!Array.isArray(refs) || refs.length > 16) throw new Error('LinkCredit 最多支持 16 张参考图');
  if (!prompt?.trim()) throw new Error('请填写图片提示词');
  const cfg = require('../config').loadConfig();
  const root = path.resolve(cfg.storage?.local_path || './data/storage');
  const auth = await credit.prepareDispatch(db, config, model, authorizationId, refs.length > 0);
  const request = refs.length ? await editRequest(db, auth.user_id, cfg, root, model, prompt, refs) : {
    endpoint: '/images/generations',
    body: JSON.stringify({ model, prompt, n: 1, size: generationSize(opts.size) }),
    contentType: 'application/json',
  };
  if (Buffer.byteLength(request.body) > requestLimit) throw new Error('LinkCredit 图片请求不能超过 64 MiB');
  credit.assertDispatch(db, config, auth);
  const result = await costTransport.submit(() => send(config, request.endpoint, request.body, request.contentType, 600000),
    { model }, auth.snapshot.linkcredit.trial_id ? auth.id : undefined);
  const items = result.body?.data;
  const encoded = items?.[0]?.b64_json;
  if (!Array.isArray(items) || items.length !== 1 || typeof encoded !== 'string' || !encoded
      || encoded.length % 4 || /[^a-zA-Z0-9+/=]/.test(encoded)
      || (result.usage?.generated_images != null && result.usage.generated_images !== 1)) {
    throw new Error('LinkCredit 未返回可核验的单张 Base64 图片，等待对账');
  }
  try {
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded) throw new Error();
    const format = await imageFormat(bytes);
    const category = opts.scene_id ? 'scenes' : opts.character_id ? 'characters' : 'images';
    const subdir = require('./storageLayout').getProjectStorageSubdir(db, opts.drama_id);
    const saved = require('./uploadService').uploadFile(root, '', log, bytes, 'image.' + format, 'image/' + format, category, subdir);
    if (fs.statSync(resolveStorageFile(root, saved.local_path)).size !== bytes.length) throw new Error();
    return {
      image_url: saved.url, local_path: saved.local_path, provider_request_id: result.provider_request_id,
      usage: { image: 1 }, billing_usage: { image: 1 },
    };
  } catch {
    throw new Error('LinkCredit 图片解码或本地保存失败，等待对账');
  }
}

module.exports = { chat, image };
