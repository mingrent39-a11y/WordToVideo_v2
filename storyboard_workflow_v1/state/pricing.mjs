import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const currency = v => typeof v === 'string' && /^[A-Z]{3}$/.test(v);
const count = v => Number.isSafeInteger(v) && v >= 0;
const valid = v => Number.isFinite(v) && v >= 0;
const numeric = v => typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) ? Number(v) : v;
const rates = ['input_per_million','output_per_million','per_image','per_second'];
const object = v => v && typeof v === 'object' && !Array.isArray(v);

export function readPricing(path = process.env.WORKFLOW_PRICING_FILE) {
  if (!path) return {models:{}};
  try {
    const data = JSON.parse(readFileSync(resolve(import.meta.dirname,'../..',path),'utf8').replace(/^\uFEFF/,''));
    if (!object(data) || !object(data.models) || !currency(data.currency) ||
        (data.reported_currency !== undefined && !currency(data.reported_currency))) throw Error();
    for (const prices of Object.values(data.models)) {
      if (!object(prices) || !Object.keys(prices).length ||
          !Object.entries(prices).every(([k,v]) => rates.includes(k) && valid(v))) throw Error();
    }
    return data;
  } catch {
    // 配置问题不可诱发已计费模型的重试，也不能静默套用其他模型的单价。
    return {models:{},warning:'计价表不可用，请检查 WORKFLOW_PRICING_FILE、币种和单价。仍会记录原始用量。'};
  }
}

export function counters(data) {
  const u = data?.usage ?? data?.data?.usage ?? {};
  const input = u.prompt_tokens ?? u.input_tokens;
  const output = u.completion_tokens ?? u.output_tokens;
  const total = u.total_tokens ?? (count(input) && count(output) ? input + output : undefined);
  return {
    input_tokens:count(input) ? input : null, output_tokens:count(output) ? output : null,
    total_tokens:count(total) ? total : null,
  };
}

function reported(data, pricing) {
  for (const source of [data?.usage,data?.data?.usage,data,data?.data]) {
    if (!object(source)) continue;
    const usd = numeric(source.cost_usd);
    if (valid(usd)) return {currency:'USD',amount:usd};
    const cost = numeric(source.total_cost ?? source.cost);
    const unit = source.currency ?? data?.currency ?? pricing.reported_currency;
    if (valid(cost) && currency(unit)) return {currency:unit,amount:cost};
  }
}

// 保留请求当时的估算。仅接受明确金额和币种，不把供应商积分、余额或 token 数当作货币。
export function priceCall(row, data, pricing) {
  const tokens = counters(data);
  const images = row.kind === 'image' ? (data?.usage?.generated_images ?? data?.usage?.images ??
    (Array.isArray(data?.data) ? data.data.filter(r => r?.url || r?.b64_json).length : undefined)) : undefined;
  const stats = {...tokens,images:count(images) ? images : null};
  const bill = reported(data, pricing);
  if (bill) return {...stats,...bill,source:'reported'};
  const rate = Object.hasOwn(pricing.models,row.model) ? pricing.models[row.model] : {};
  let amount;
  if (row.kind === 'video') {
    const accepted = [data?.id,data?.task_id,data?.data?.id,data?.data?.task_id]
      .some(id => typeof id === 'string' && id.trim());
    if (accepted && valid(rate.per_second) && row.seconds > 0) amount = row.seconds * rate.per_second;
  } else if (row.kind === 'image') {
    if (valid(rate.per_image) && images > 0) amount = images * rate.per_image;
  } else if (count(tokens.input_tokens) && count(tokens.output_tokens) &&
             valid(rate.input_per_million) && valid(rate.output_per_million)) {
    amount = (tokens.input_tokens * rate.input_per_million + tokens.output_tokens * rate.output_per_million) / 1e6;
  }
  if (valid(amount)) return {...stats,amount,currency:pricing.currency,source:'estimated'};
  return {...stats,source:'unknown',amount:null,currency:null};
}
