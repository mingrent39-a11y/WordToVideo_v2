// Collect independent failures for the JSON Schema subset used by storyboard V2.
export function validateShape(schema,value,path='$') {
  const errors=[];
  function visit(s,v,p) {
    const actual=v===null?'null':Array.isArray(v)?'array':typeof v;
    const fail=why=>errors.push(p+' '+why+'，实际 '+actual+' '+String(JSON.stringify(v)).slice(0,80));
    if(s.type==='object'){
      if(actual!=='object')return fail('应为对象');
      for(const k of s.required)if(!Object.hasOwn(v,k))errors.push(p+' 缺少 '+k);
      for(const [k,item] of Object.entries(v)){
        if(Object.hasOwn(s.properties,k))visit(s.properties[k],item,p+'.'+k);
        else if(s.additionalProperties===false)errors.push(p+' 禁止字段 '+k);
        else if(!k.trim())errors.push(p+' 键名不能为空');
        else visit(s.additionalProperties,item,p+'.'+k);
      }
    }else if(s.type==='array'){
      if(!Array.isArray(v))return fail('应为数组');
      if(v.length<s.minItems||v.length>s.maxItems)fail('数组长度不合规');
      v.forEach((x,i)=>visit(s.items,x,p+'['+i+']'));
    }else if(s.type==='string'){
      if(typeof v!=='string'||(s.pattern&&!new RegExp(s.pattern).test(v)))fail('应为'+(s.pattern?'非空':'')+'字符串');
      else if(s.enum&&!s.enum.includes(v))fail((p.endsWith('.transition_to_next')?'转场':'')+'只允许 '+s.enum.join(' / '));
    }else if(s.type==='integer'){
      if(!Number.isSafeInteger(v)||v<s.minimum||v>s.maximum)fail('应为整数 '+s.minimum+'–'+(s.maximum??'∞'));
    }else throw Error('未支持的 Schema 类型 '+s.type);
  }
  visit(schema,value,path);
  if(errors.length)throw Error(errors.join('；'));
}
