import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {productionSize,ratioUnits} from './creative-fields.mjs';
import {createImageRateGate} from './image-rate.mjs';
import {trackRequest,recordModelUsage} from './model-usage.mjs';

const exec = promisify(execFile);
const DEFAULT_MODEL = 'doubao-seedream-5-0-lite-260128';
const DEFAULT_URL = 'https://ark.cn-beijing.volces.com/api/v3/images/generations';
const MAX_IMAGE_BYTES = 30_000_000;
const TIMEOUT_MS = Number(process.env.SEEDREAM_TIMEOUT_MS) > 0
  ? Number(process.env.SEEDREAM_TIMEOUT_MS)
  : 600_000;

const isSeedreamModel = model => /seedream/i.test(String(model || DEFAULT_MODEL));

// Node fetch 不会自动读取 Windows 系统代理。只让官方生图请求使用指定的代理。
let openaiProxy;
function imageDispatcher(endpoint, fallback) {
  const uri = process.env.WORKFLOW_OPENAI_IMAGE_PROXY?.trim();
  if (!uri || new URL(endpoint).origin !== 'https://api.openai.com') return fallback;
  if (!openaiProxy) {
    const { ProxyAgent } = createRequire(new URL('../keyframe_node_v1/package.json', import.meta.url))('undici');
    openaiProxy = new ProxyAgent({ uri, headersTimeout: TIMEOUT_MS, bodyTimeout: TIMEOUT_MS });
  }
  return openaiProxy;
}

export const isGptImage2Model = model => /(?:^|[^a-z0-9])gpt-image-2(?:\.\d+)?(?:$|[-_])/i.test(model ?? '');

export function imageRequestSize(model, size, aspectRatio) {
  const [x,y]=ratioUnits(aspectRatio);
  if (!isGptImage2Model(model)) {
    if(!aspectRatio)return size;
    if(/seedream/i.test(model??DEFAULT_MODEL) && (!size || size==='2K' || size==='auto'))
      return x===y?'2048x2048':productionSize('2560x1440',aspectRatio);
    return productionSize(size,aspectRatio);
  }
  const fallback=x===y?'1024x1024':productionSize('1536x864',aspectRatio);
  const match = typeof size === 'string' && /^([1-9]\d*)x([1-9]\d*)$/.exec(size);
  if (!match) return fallback;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width % 16 === 0 && height % 16 === 0 && width * y === height * x) return size;
  if(aspectRatio && width % 16 === 0 && height % 16 === 0 && width*x===height*y)return height+'x'+width;
  return fallback;
}

/**
 * 图生图端点：OpenAI 兼容网关的 /images/generations 会忽略 image 字段，
 * 只有 /images/edits（multipart，字段名 image）才真正消费参考图。
 * 仅当路径明确是 generations 时改写，其他自定义地址原样使用。
 */
export function editsEndpoint(apiUrl = DEFAULT_URL) {
  const url = new URL(apiUrl);
  if (/\/images\/generations\/?$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/images\/generations\/?$/, '/images/edits');
  }
  return url.href;
}

/** 非 Seedream 模型 + 有参考图 → 必须走 edits；Seedream 原生协议仍走 JSON generations。 */
export function usesEditTransport(model, imageCount) {
  return imageCount > 0 && !isSeedreamModel(model);
}

function httpsUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('需要 HTTPS 地址，地址中不能含凭据');
  return url.href;
}

function format(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  throw new Error('图片格式需要为 PNG、JPEG 或 WebP');
}

function decodeBase64(value) {
  if (typeof value !== 'string' || !value.length || value.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) {
    throw new Error('图片为空或过大');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value || bytes.length > MAX_IMAGE_BYTES) throw new Error('图片 Base64 无效或过大');
  return bytes;
}

export async function readReference(ref, inputDir = '.') {
  if (/^data:/i.test(ref)) {
    const match = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(ref);
    if (!match || format(decodeBase64(match[2])) !== match[1]) throw new Error('图片 data URL 的类型与内容不匹配');
    return ref;
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(ref)) return httpsUrl(ref);
  const handle = await open(resolve(inputDir, ref), 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size <= 0 || info.size > MAX_IMAGE_BYTES) throw new Error('参考图为空、过大或不是文件');
    const bytes = await handle.readFile();
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('参考图过大');
    return `data:image/${format(bytes)};base64,${bytes.toString('base64')}`;
  } finally {
    await handle.close();
  }
}

function requestFields(prompt, { model = DEFAULT_MODEL, size: requestedSize = '2K', quality,aspectRatio }, singleImage) {
  if (typeof model !== 'string' || !model.trim()) throw new Error('需要设置有效的生图模型 ID');
  const size = imageRequestSize(model, requestedSize,aspectRatio);
  const isSeedream = /seedream/i.test(model);
  if (typeof size !== 'string' || !/^(?:auto|[1-9]K|[1-9]\d*x[1-9]\d*)$/.test(size)) {
    throw new Error('size 应使用 2K 这样的分辨率档位、2560x1440 这样的宽高，或 auto');
  }
  if (isSeedream) {
    return {
      model, prompt, size, response_format: 'b64_json', watermark: false,
      ...(singleImage ? { sequential_image_generation: 'disabled' } : {})
    };
  }
  return {
    model, prompt, size,
    ...(quality ? { quality } : {})
  };
}

const imageField = images => images.length === 1 ? images[0] : images;

export function previewSeedreamRequest(plan, config, singleImage = false) {
  const roles = Array.isArray(plan.roles) ? plan.roles : [];
  const fields = requestFields(plan.prompt, config, singleImage);
  if (!roles.length) return fields;
  const placeholders = roles.map(({ image_number }) => `<图${image_number}>`);
  const request = { ...fields, image: imageField(placeholders) };
  if (usesEditTransport(config.model, roles.length)) {
    request.transport = 'multipart/form-data';
    request.endpoint = editsEndpoint(config.apiUrl ?? DEFAULT_URL);
    request.image = placeholders;
  }
  return request;
}

/** 把参考图（data URL 或 https URL）读成可放进 multipart 的字节与 MIME。 */
async function readImageBytes(ref, fetchImpl, timeoutMs) {
  if (/^data:/i.test(ref)) {
    const match = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(ref);
    if (!match) throw new Error('图片 data URL 的类型与内容不匹配');
    return { bytes: decodeBase64(match[2]), mime: `image/${match[1]}` };
  }
  const response = await fetchImpl(httpsUrl(ref), {
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`参考图下载 HTTP ${response.status}`);
  }
  const bytes = await readBody(response, MAX_IMAGE_BYTES);
  return { bytes, mime: `image/${format(bytes)}` };
}

async function readBody(response, limit) {
  const chunks = [];
  let length = 0;
  if (!response.body) throw new Error('响应没有内容');
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw new Error('响应内容过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

/** Flatten alpha onto white and reject an obviously tinted or opaque backdrop. */
export async function writeWhiteTurnaroundPng(source, destination) {
  const filter = '[0:v]format=rgba,split[foreground][copy];'
    + '[copy]format=rgb24,lutrgb=r=255:g=255:b=255[white];'
    + '[white][foreground]overlay=format=rgb,format=rgb24';
  await exec('ffmpeg', [
    '-nostdin', '-v', 'error', '-xerror', '-i', source, '-filter_complex', filter,
    '-frames:v', '1', '-update', '1', '-y', destination,
  ], { timeout: 30_000 });
  const { stdout } = await exec('ffmpeg', [
    '-nostdin', '-v', 'error', '-i', destination, '-vf', 'scale=64:64:flags=area',
    '-pix_fmt', 'rgb24', '-frames:v', '1', '-f', 'rawvideo', 'pipe:1',
  ], { timeout: 30_000, encoding: 'buffer' });
  for (const [startX, startY] of [[0, 0], [60, 0], [0, 60], [60, 60]]) {
    let whitePixels = 0;
    for (let y = startY; y < startY + 4; y++) {
      for (let x = startX; x < startX + 4; x++) {
        const index = (y * 64 + x) * 3;
        if (Math.min(stdout[index], stdout[index + 1], stdout[index + 2]) >= 250) whitePixels++;
      }
    }
    if (whitePixels < 14) throw new Error('三视图外缘留白未通过白底检查');
  }
}

// Only an error from the POST transport *before* the HTTP request can
// prove it was not submitted. A generic reset or response timeout cannot.
function beforeImageSubmit(error) {
  const cause=error?.cause??error;
  if (!cause || [error,cause].some(e=>e.name==='AbortError' || e.name==='TimeoutError')) return false;
  return ['EAI_AGAIN','ECONNREFUSED','UND_ERR_CONNECT_TIMEOUT'].includes(cause.code) ||
    (cause.code==='ECONNRESET' && cause.message==='Client network socket disconnected before secure TLS connection was established');
}

export async function generateSeedreamImage(plan, config, {
  dirPrefix, basename, label, apiKeySetting, singleImage, resolvePrompt,
  exactDir = false, whiteBackground = false, submitTimeoutMs = TIMEOUT_MS, submitDispatcher, reportSize = false,
}) {
  const { inputDir = '.', outputDir, fetchImpl = fetch, apiKey, apiUrl = DEFAULT_URL } = config;
  let stage = 'configure';
  let runDir;
  let partialFile;
  let whiteFile;
  const fail = (status, issue) => ({ status, stage, issue });
  try {
    const model = config.model || DEFAULT_MODEL;
    const endpoint = httpsUrl(apiUrl);
    if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error(`需要设置 ${apiKeySetting} 或 ARK_API_KEY`);
    const fields = requestFields(plan.prompt, config, singleImage);
    stage = 'prepare_images';
    const roles = Array.isArray(plan.roles) ? plan.roles : [];
    const images = [];
    for (const role of roles) {
      try {
        images.push(await readReference(role.image, inputDir));
      } catch (error) {
        const reason = error.code ? `读取文件失败（${error.code}）` : error.message;
        throw new Error(`图${role.image_number}（${role.id ?? '场景图'}）：${reason}`);
      }
    }
    const useEdits = usesEditTransport(model, images.length);
    const request = images.length && !useEdits ? { ...fields, image: imageField(images) } : { ...fields };

    stage = 'prepare_output';
    await exec('ffmpeg', ['-version'], { timeout: 10_000 }).catch(() => { throw new Error('需要可执行的 ffmpeg'); });
    await mkdir(resolve(outputDir), { recursive: true });

    if (resolvePrompt) {
      stage = 'compile_prompt';
      request.prompt = await resolvePrompt();
    }
    stage = 'submit';
    let submitUrl = endpoint;
    let submitHeaders = { Authorization: `Bearer ${apiKey.trim()}` };
    let submitBody;
    if (useEdits) {
      // OpenAI 官方接口以 image[] 接收多张参考图，其他网关沿用重复的 image 字段。
      submitUrl = httpsUrl(editsEndpoint(apiUrl));
      const field = images.length > 1 && new URL(submitUrl).origin === 'https://api.openai.com' ? 'image[]' : 'image';
      const form = new FormData();
      form.append('model', model);
      form.append('prompt', request.prompt);
      if (config.size || isGptImage2Model(model)) form.append('size', request.size);
      if (config.quality) form.append('quality', config.quality);
      for (const [index, image] of images.entries()) {
        const { bytes, mime } = await readImageBytes(image, fetchImpl, TIMEOUT_MS);
        form.append(field, new Blob([bytes], { type: mime }), `image_${index + 1}.${mime.split('/')[1]}`);
      }
      submitBody = form;
    } else {
      submitHeaders['Content-Type'] = 'application/json';
      submitBody = JSON.stringify(request);
    }
    const dispatcher = imageDispatcher(submitUrl, submitDispatcher);
    const gate=config.imageRateGate??createImageRateGate();
    let guard,response,connectRetries=0,rateRetries=0;
    for (;;) {
      await gate.acquire();
      guard=await config.imageGuard?.([config.shotId,dirPrefix,basename],[submitUrl,request,images]);
      if(guard?.result) return guard.result;
      const signal=AbortSignal.timeout(submitTimeoutMs);
      try {
        response = await trackRequest({kind:'image',model},()=>fetchImpl(submitUrl, {
          method: 'POST',
          headers: submitHeaders,
          body: submitBody,
          redirect: 'error',
          signal,
          ...(dispatcher ? { dispatcher } : {}),
        }));
      } catch(error) {
        if (signal.aborted || !beforeImageSubmit(error)) throw error;
        await guard?.reject();
        if (config.retryConnections===false) return fail('failed',label+'未建立连接，未重试（'+(error.cause??error).code+'）');
        if (connectRetries>=2) return fail('failed',label+'未建立连接，已重试 2 次，未提交请求（'+(error.cause??error).code+'）');
        await delay(500 * 2**connectRetries++);
        continue;
      }
      if (response.ok) break;
      if(response.status>=400 && response.status<500 && response.status!==408) await guard?.reject();
      let failure;
      let detail = '';
      try {
        const errText = (await readBody(response, 32_768)).toString('utf8');
        failure=errText;
        const errJson = JSON.parse(errText);
        recordModelUsage(response,errJson);
        failure=errJson?.error??errJson;
        const msg = errJson?.error?.message || errJson?.message || errText;
        if (typeof msg === 'string' && msg.trim()) {
          detail = `：${msg.trim().replaceAll(apiKey.trim(), '[已隐藏]').slice(0, 300)}`;
        }
      } catch {
        await response.body?.cancel().catch(() => {});
      }
      if (response.status===429 && gate.retry(response,failure,rateRetries++)) continue;
      const requestId = response.headers.get('x-request-id') || response.headers.get('x-tt-logid');
      const service = useEdits ? '图生图接口' : isSeedreamModel(model) ? 'Seedream' : '文生图接口';
      const unknown=response.status===408 || response.status>=500;
      return fail(unknown?'unknown':'failed', service+' HTTP '+response.status+(requestId?'，请求 ID '+requestId:'')+detail+
        (unknown?'，已停止自动重发，请先核对平台记录':''));
    }

    stage = 'read_result';
    let payload;
    try {
      payload = JSON.parse(await readBody(response, Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 65_536));
    } finally { recordModelUsage(response,payload); }
    if (!Array.isArray(payload?.data) || payload.data.length !== 1 || payload.data[0]?.error) {
      throw new Error(`接口应返回一张可用的${label}`);
    }
    const image = payload.data[0];
    let bytes;
    if (image?.b64_json) {
      bytes = decodeBase64(image.b64_json);
    } else if (image?.url) {
      const downloaded = await fetchImpl(httpsUrl(image.url), { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!downloaded.ok) {
        await downloaded.body?.cancel().catch(() => {});
        throw new Error(`${label}下载 HTTP ${downloaded.status}`);
      }
      bytes = await readBody(downloaded, MAX_IMAGE_BYTES);
    } else {
      throw new Error('Seedream 返回的图片缺少内容');
    }

    stage = 'save';
    const extension = format(bytes);
    const targetDir = exactDir ? resolve(outputDir) : await mkdtemp(join(resolve(outputDir), dirPrefix));
    if (!exactDir) runDir = targetDir;
    const file = join(targetDir, `${basename}.${whiteBackground ? 'png' : extension}`);
    partialFile = join(targetDir, `.${basename}.${process.pid}.${Date.now()}.partial.${extension}`);
    await writeFile(partialFile, bytes, { flag: 'wx', mode: 0o600 });
    if (whiteBackground) {
      whiteFile = partialFile + '.white.png';
      await writeWhiteTurnaroundPng(partialFile, whiteFile);
      await rename(whiteFile, file);
      whiteFile = undefined;
      await rm(partialFile, { force: true });
    } else {
      await exec('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-i', partialFile, '-frames:v', '1', '-f', 'null', '-'],
        { timeout: 30_000 }).catch(() => { throw new Error(`${label}无法解码`); });
      await rename(partialFile, file);
    }
    partialFile = undefined;

    const dimensions = reportSize && await exec('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
      '-of', 'csv=p=0:s=x', file,
    ], { timeout: 15_000 }).then(({ stdout }) => stdout.trim(), () => '');
    const result={ status: 'succeeded', file_path: file, ...(dimensions && { image_size: dimensions }) };
    // The decoded file is already paid for. Preserve it if recording the
    // receipt fails so an operator can reconcile it without regenerating.
    try {await guard?.complete(result);}
    catch {
      return {...fail('unknown',label+'已保存但回执写入失败，已停止自动重发，请先核对候选图和平台记录'),
        candidate_image:file,...(dimensions && {image_size:dimensions})};
    }
    return result;
  } catch (error) {
    if (runDir) await rm(runDir, { recursive: true, force: true }).catch(() => {});
    else {
      if (partialFile) await rm(partialFile, { force: true }).catch(() => {});
      if (whiteFile) await rm(whiteFile, { force: true }).catch(() => {});
    }
    if (stage === 'submit') {
      const cause = error?.cause;
      const causeText = typeof cause === 'string' ? cause : [cause?.code, cause?.message].filter(Boolean).join(' ');
      const detail = [error?.name, error?.message, causeText].filter(Boolean).join(' / ');
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
        || cause?.code === 'UND_ERR_HEADERS_TIMEOUT';
      return fail('unknown', (timedOut?'生成请求超时':'生成请求未得到确认')+'（'+
        (detail||'无错误详情').replaceAll(apiKey.trim(),'[已隐藏]').slice(0,600)+'），已停止自动重发，请先核对平台记录');
    }
    if (stage==='read_result' || stage==='save') {
      return fail('unknown',label+'请求已返回，但'+(stage==='read_result'?'读取响应':'保存图片')+'失败（'+
        String(error.message).replaceAll(apiKey.trim(),'[已隐藏]').slice(0,300)+'），已停止自动重发，请先核对平台记录');
    }
    return fail('failed', error.message);
  }
}
