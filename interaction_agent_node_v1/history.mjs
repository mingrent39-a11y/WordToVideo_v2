// Shared by the local history search and the model's read-only recall tool.
export function referencedTurn(query,standalone=false) {
  const match=query.trim().match(standalone
    ? /^第?\s*(\d+|[一二三四五六七八九十两]+)\s*轮$/
    : /第\s*(\d+|[一二三四五六七八九十两]+)\s*轮/);
  if (!match) return null;
  const number=match[1].replace('两','二');
  if (/^\d+$/.test(number)) return Number(number);
  const digits='零一二三四五六七八九';
  if (number.length===1 && number!=='十') return digits.indexOf(number);
  if (!/^[一二三四五六七八九]?十[一二三四五六七八九]?$/.test(number)) return null;
  const [tens,ones]=number.split('十');
  return (tens?digits.indexOf(tens):1)*10+(ones?digits.indexOf(ones):0);
}

// Long turns are retained on disk. Fit the most relevant passage in the
// existing context budget instead of always supplying the beginning.
export function excerpt(text,limit,tokens) {
  if (text.length<=limit) return text;
  const size=limit-2;
  const step=Math.floor(size/2);
  let start=0,best=0;
  for (let i=0;i<text.length;i+=step) {
    const part=text.slice(i,i+size).toLowerCase();
    let score=0;
    for (const token of tokens) if (part.includes(token)) score++;
    if (score>best) {
      best=score;
      start=i;
    }
    if (i+size>=text.length) break;
  }
  return (start?'…':'')+text.slice(start,start+size)+(start+size<text.length?'…':'');
}
