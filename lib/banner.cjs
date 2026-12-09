'use strict';
const { createHash } = require('node:crypto');

const MATERIALS_ENDPOINT = '/v2/media-images';
const MATERIAL_LIMIT = 10 * 1024 * 1024;
const SUCCESS_TTL_MS = 3600000;
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;

const validReference = url => typeof url === 'string' && /^qqbot-media:\/\/image\/v1\/[^\s()]+$/.test(url);

function sniffImage(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) throw Error('横幅原图数据不完整');
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return { mime: 'image/png', ext: 'png' };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  throw Error('仅支持 PNG、JPEG 或 WebP 格式的横幅图片');
}

async function readCapped(response, maxBytes) {
  const headerLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(headerLength) && headerLength > maxBytes) {
    try { await response.body?.cancel?.(); } catch {}
    throw Error('横幅原图体积超过上限');
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body || []) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Error('横幅原图体积超过上限');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function uploadMaterial(bot, fileName, mime, bytes, signal) {
  const md5 = createHash('md5').update(bytes).digest('hex');
  const plan = await bot.http.post(MATERIALS_ENDPOINT + '/prepare', {
    file_name: fileName, file_size: bytes.length, content_type: mime,
    md5, sha1: createHash('sha1').update(bytes).digest('hex'),
  }, { signal });
  const target = new URL(plan.presigned_url);
  if (target.protocol !== 'https:') throw Error('QQ 素材上传地址无效');
  const upload = await fetch(target, { method: 'PUT', headers: { 'Content-Type': mime }, body: bytes, signal, redirect: 'error' });
  if (!upload.ok || upload.headers.get('etag')?.replaceAll('"', '').toLowerCase() !== md5) throw Error('QQ 素材上传校验失败');
  return bot.http.post(MATERIALS_ENDPOINT + '/complete', { upload_id: plan.upload_id, md5 }, { signal });
}

function createBannerCache() {
  const cache = new WeakMap();
  const keyMapFor = bot => {
    let map = cache.get(bot);
    if (!map) { map = new Map(); cache.set(bot, map); }
    return map;
  };

  async function findOrUpload(bot, bannerUrl) {
    const parsed = new URL(bannerUrl);
    if (parsed.protocol !== 'https:') throw Error('横幅图片仅支持 HTTPS 地址');
    const hash = createHash('sha256').update(parsed.href).digest('hex').slice(0, 12);
    const prefix = `qq-panel-banner-${hash}.`;
    const signal = AbortSignal.timeout(15000);
    const seen = new Set();
    let cursor = '';
    do {
      if (seen.has(cursor)) throw Error('QQ 图片素材分页异常');
      seen.add(cursor);
      const page = await bot.http.get(MATERIALS_ENDPOINT, { params: cursor ? { cursor } : {}, signal });
      const list = Array.isArray(page?.images) ? page.images : [];
      const existing = list.find(image => typeof image?.file_name === 'string' && image.file_name.startsWith(prefix));
      if (existing) return existing.url;
      cursor = page?.next_cursor || '';
    } while (cursor);

    const response = await fetch(parsed.href, { signal, redirect: 'error' });
    if (!response.ok) {
      try { await response.body?.cancel?.(); } catch {}
      throw Error('横幅原图下载失败');
    }
    const bytes = await readCapped(response, MATERIAL_LIMIT);
    const { mime, ext } = sniffImage(bytes);
    const image = await uploadMaterial(bot, `${prefix}${ext}`, mime, bytes, signal);
    return image.url;
  }

  return {
    get(bot, bannerUrl) {
      if (!bannerUrl) return Promise.resolve(undefined);
      const now = Date.now();
      const map = keyMapFor(bot);
      const cached = map.get(bannerUrl);
      if (cached?.until > now) {
        return cached.failed ? Promise.reject(cached.error) : cached.pending;
      }
      let pending;
      pending = findOrUpload(bot, bannerUrl).then(url => {
        if (!validReference(url)) throw Error('QQ 横幅素材引用无效');
        return url;
      }).catch(error => {
        if (map.get(bannerUrl)?.pending === pending) {
          map.set(bannerUrl, { until: Date.now() + FAILURE_COOLDOWN_MS, failed: true, error });
        }
        throw error;
      });
      map.set(bannerUrl, { until: now + SUCCESS_TTL_MS, failed: false, pending });
      return pending;
    },
    forget(bot, bannerUrl) {
      const map = cache.get(bot);
      if (!map) return;
      if (bannerUrl) map.delete(bannerUrl);
      else map.clear();
    },
  };
}

module.exports = { createBannerCache, validReference, MATERIAL_LIMIT };
