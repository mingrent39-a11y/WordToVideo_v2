import { setTimeout as sleep } from 'node:timers/promises';

// One gate per batch, shared by its workers. A 429 is an explicit rejection.
// No timeout, ambiguous submission or billing error is eligible for resubmission.
export function createImageRateGate({now=Date.now,wait=sleep}={}) {
  let next=0, spacing=0;
  return {
    async acquire() {
      // Another worker may have taken a slot or extended the pause while we slept.
      for (;;) {
        const time=now();
        if (time>=next) {
          next=time+spacing;
          return;
        }
        await wait(next-time);
      }
    },
    retry(response, error, attempt) {
      if (response.status!==429) return false;
      const message=typeof error==='string'?error:[error?.code,error?.type,error?.message].filter(Boolean).join(' ');
      if (/insufficient[_ ]quota|billing|exceeded your current quota|hard[_ ]limit|not enough credits|余额不足|欠费/i.test(message)) return false;
      const header=response.headers.get('retry-after')?.trim();
      const millis=Number(response.headers.get('retry-after-ms'));
      const hint=message.match(/try again in\s*([\d.]+)\s*(ms|s|m)(?:\b|\.)/i);
      if (!header && !(millis>0) && !hint && !/rate[_ -]?limit|too many requests|限流|请求过于频繁/i.test(message)) return false;
      const until=header && !Number.isFinite(Number(header)) ? Date.parse(header)-now() : Number(header)*1000;
      const delay=hint ? Number(hint[1])*({ms:1,s:1000,m:60000})[hint[2].toLowerCase()] : 0;
      const ms=Math.max(millis||0,until||0,delay||0,1000*2**attempt);
      if (!Number.isFinite(ms) || ms>120_000) return false;
      // Respect a provider's advertised per-minute rate instead of hardcoding a model or plan.
      const perMinute=Number(message.match(/(?:input-images|requests|images) per min(?:ute)?:\s*Limit\s+(\d+)/i)?.[1]);
      spacing=Math.max(spacing,perMinute>0 ? Math.ceil(60_000/perMinute) : 1000);
      next=Math.max(next,now()+Math.ceil(ms)+250);
      return attempt<4;
    },
  };
}
