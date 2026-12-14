import {auditVisibility} from './visibility.mjs';
import {readFile,mkdir,writeFile,rename,rm,lstat,mkdtemp} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {validateScriptInput} from './input.mjs';
import {validate,canonicalGender} from './contracts.mjs';

export {validateScriptInput};
export const system = await readFile(new URL('./prompts/system.txt',import.meta.url),'utf8');

function verifyAssets(input,output) {
  const ids = new Set(input.characters.map(c=>c.id));
  const known = new Map([...input.characters,...input.locations,...input.props].map(x=>[x.id,x]));
  for (const key of ['locations','props']) {
    const names = new Set();
    for (const item of output[key]) {
      if (ids.has(item.id) || names.has(item.name)) throw new Error('重复资产 '+item.id);
      ids.add(item.id);
      names.add(item.name);
      const old = known.get(item.id);
      if (old && (!input[key].includes(old) || old.name!==item.name || (key==='locations' && old.visibility!=='on_screen'))) {
        throw new Error('资产身份或出镜权限不符 '+item.id);
      }
      if (input[key].some(x=>x.name===item.name && x.id!==item.id)) throw new Error('未沿用原 ID '+item.name);
      if (old?.visibility==='on_screen' && old.appearance && old.appearance!==item.appearance) throw new Error('修改了道具外观 '+item.id);
    }
  }
}

const groupWords = /周围的?人|有人|其他同学|同学们|大家|路人|人群|群众|围观者|旁白|画外音/;
function verifyStory(input,scenes,output) {
  const cast = input.characters.filter(x=>x.visibility==='on_screen');
  const byId = new Map(cast.map(c=>[c.id,c.name]));
  const expected = input.locked_dialogue.map(l=>byId.get(l.speaker)+': '+l.text);
  const locked = new Set(expected);
  const originals = new Set(input.locked_dialogue.map(l=>l.text));
  const speakers = new Set(), narration=[];
  let cursor=0, seconds=0;
  for (const [key,scene] of Object.entries(scenes)) {
    seconds += scene.estimated_duration_sec;
    for (const line of scene.script.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const speaker = cast.find(c=>line.startsWith(c.name+': '));
      if (speaker) {
        speakers.add(speaker.id);
        if (line===expected[cursor]) { cursor++; continue; }
        if (locked.has(line)) throw new Error(key+' 原文台词重复或乱序 '+line);
        const added = line.slice(speaker.name.length+2);
        if (originals.has(added)) throw new Error(key+' 原文台词被改派 '+line);
        if (!/[a-z]/i.test(added) || /[\u3400-\u9fff]/.test(added)) throw new Error(key+' 新增台词应为英文');
        continue;
      }
      if (/^[^:：。！？\n]+[:：]/.test(line)) throw new Error(key+' 未知说话人或对白格式错误 '+line);
      if (groupWords.test(line)) throw new Error(key+' 出现未指明身份的人物 '+line);
      narration.push({key,line});
    }
  }
  if (cursor!==expected.length) throw new Error('原文台词缺失、改写或说话人错误 '+input.locked_dialogue[cursor].id);
  const {used,props,warnings:checks} = auditVisibility(input,output,narration);
  for (const id of speakers) used.add(id);
  if (!used.size) throw new Error('正文中无法识别出场人物，请使用完整人物名');
  const {min_sec,max_sec} = input.target_duration_range;
  const warnings = seconds<min_sec || seconds>max_sec ? ['预计 '+seconds+' 秒，目标 '+min_sec+'–'+max_sec+' 秒'] : [];
  return {used,props,seconds,warnings:[...warnings,...checks]};
}

function assembleCharacters(input,profiles,used) {
  const byId = new Map();
  for (const profile of profiles) {
    if (!used.has(profile.id)) throw new Error('非出场人物设定 '+profile.id);
    if (byId.has(profile.id)) throw new Error('重复人物设定 '+profile.id);
    byId.set(profile.id,profile);
  }
  return input.characters.filter(c=>used.has(c.id)).map(c=>{
    const {id,name,role,costume,accessories} = c;
    const profile = byId.get(id);
    if (!profile) throw new Error('缺少出场人物设定 '+id);
    const age = c.age ?? profile.age;
    const gender = c.gender === null ? profile.gender : canonicalGender(c.gender);
    const appearance = c.appearance ?? profile.appearance;
    if (/^(未知|未指定|不详|待定|暂无|无|null|unknown|n\/a)$/i.test(appearance.trim())) {
      throw new Error('人物设定不能使用占位词 '+id);
    }
    const parts = new Set([appearance,costume,...accessories].filter(Boolean));
    return {id,name,role,age,gender,appearance:[...parts].join('；')};
  });
}

export function buildPackages(script) {
  const keys = validate('script',script);
  const {logline,visual_style,characters,props,locations} = script;
  const scenes = Object.fromEntries(keys.map(k=>[k,script[k]]));
  const packets = {
    action_input:{logline,...scenes},
    art_input:{visual_style,characters,props},
    scene_input:{visual_style,locations}
  };
  for (const [name,packet] of Object.entries(packets)) validate(name,packet);
  return Object.fromEntries(Object.entries(packets).map(([k,v])=>[k,structuredClone(v)]));
}

export function assemble(input,raw) {
  validateScriptInput(input);
  const output = typeof raw==='string' ? JSON.parse(raw) : structuredClone(raw);
  const keys = validate('model_output',output);
  verifyAssets(input,output);
  const scenes = Object.fromEntries(keys.map(k=>[k,output[k]]));
  const {used,props,seconds,warnings} = verifyStory(input,scenes,output);
  const characters = assembleCharacters(input,output.characters,used);
  const script = {logline:input.logline,visual_style:structuredClone(input.visual_style),
    characters,props,locations:output.locations,...scenes};
  return {script,packages:buildPackages(script),seconds,warnings};
}

export async function runScript(input,model) {
  validateScriptInput(input);
  const raw = await model.complete({system,input:structuredClone(input)});
  return assemble(input,raw);
}

export async function ensureNew(target) {
  try { await lstat(target); }
  catch (error) { if(error.code==='ENOENT') return; throw error; }
  throw new Error('输出目录已存在 '+target);
}

export async function saveScript(script,target) {
  const packets = buildPackages(script);
  const dir = resolve(target);
  await ensureNew(dir);
  await mkdir(dirname(dir),{recursive:true});
  const temp = await mkdtemp(dir+'.tmp-');
  const write = (path,data)=>writeFile(join(temp,path),JSON.stringify(data,null,2)+'\n',{mode:0o600});
  try {
    await mkdir(join(temp,'delivery_packages'));
    await write('script.json',script);
    for (const [key,value] of Object.entries(packets)) await write('delivery_packages/'+key+'.json',value);
    await rename(temp,dir);
  } finally { await rm(temp,{recursive:true,force:true}); }
}
