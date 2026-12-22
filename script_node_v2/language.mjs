export function dialogueLanguage(value) {
  if (typeof value!=='string') return null;
  const token=value.trim().normalize('NFKC').toLowerCase().replace(/\s+/g,'')
    .replace(/^(?:自然|日常|地道|简明|口语化|对话用|对白用|使用|用)+/,'')
    .replace(/(?:[，,、·-]?(?:口语化|日常口语|口语|对白|对话|配音|解说|表达)|\((?:日常|自然)?口语(?:化)?\))+$/,'');
  if (['zh','zh-cn','zh-hans','zh-hans-cn','中文','汉语','普通话','简体中文','chinese','mandarin','普通话中文','中文普通话','中文(普通话)'].includes(token)) return 'zh-CN';
  if (['en','en-us','en-gb','英语','英文','english','spokenenglish','美式英语','英式英语'].includes(token)) return 'en';
  if (['zh-en','zh+en','bilingual','中英双语','中英文','中英混合','中文和英文','中英双语混合','中文+英文','英中双语','中英文双语'].includes(token)) return 'zh-en';
  return null;
}

// A bilingual work permits Chinese or English in a line. Individual slots can
// require a particular language without having to prescribe the words.
export function matchesLanguage(value,text) {
  const language=dialogueLanguage(value);
  const han=/\p{Script=Han}/u.test(text);
  const latin=/\p{Script=Latin}/u.test(text);
  const other=/\p{Letter}/u.test(text.replace(/[\p{Script=Han}\p{Script=Latin}]/gu,''));
  if (!language || other) return false;
  return language==='zh-CN'?han:language==='en'?!han && latin:han || latin;
}
