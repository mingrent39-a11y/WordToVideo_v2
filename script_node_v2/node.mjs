import {runFidelity} from './fidelity.mjs';
import {castRules,beatCast} from '../shared/creative-cast.mjs';
import {checkDialogueBreaks} from './cue-lines.mjs';
import {checkRepeatedCues} from './story-rules.mjs';
import { annotateError } from '../shared/node-issue.mjs';
import {auditVisibility,castIssues} from './visibility.mjs';
import {readFile,mkdir,writeFile,rename,rm,lstat,mkdtemp} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {validateScriptInput,prepareScriptInput,isCreativeInput} from './input.mjs';
import {checkNewLine,checkNarrative,reviewOutline} from './creative-review.mjs';
import {validate,canonicalGender} from './contracts.mjs';

export {validateScriptInput,prepareScriptInput};
export const creativeSystem = await readFile(new URL('./prompts/creative.txt',import.meta.url),'utf8')+'\n'+castRules;
const basePrompt = await readFile(new URL('./prompts/system.txt',import.meta.url),'utf8');
const storySkill = await readFile(new URL('./skills/childs-play/SKILL.md',import.meta.url),'utf8');
export const system = [basePrompt, storySkill.replace(/^---[\s\S]*?\n---\s*/, '')].join('\n\n');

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
  const policy=input.dialogue_policy;
  const lineScenes=new Map();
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
        if (line===expected[cursor]) {
          lineScenes.set(input.locked_dialogue[cursor].id,key);
          cursor++;
          continue;
        }
        if (locked.has(line)) throw new Error(key+' 原文台词重复或乱序 '+line);
        const added = line.slice(speaker.name.length+2);
        if (originals.has(added)) throw new Error(key+' 原文台词被改派 '+line);
        if (policy) checkNewLine(policy,key,added);
        else if (!/[a-z]/i.test(added) || /[\u3400-\u9fff]/.test(added)) throw new Error(key+' 新增台词应为英文');
        continue;
      }
      if (policy) checkNarrative(key,line);
      if (/^[^:：。！？\n]+[:：]/.test(line)) throw new Error(key+' 未知说话人或对白格式错误 '+line);
      if (groupWords.test(line)) throw new Error(key+' 出现未指明身份的人物 '+line);
      narration.push({key,line});
    }
  }
  if (cursor!==expected.length) throw new Error('原文台词缺失、改写或说话人错误 '+input.locked_dialogue[cursor].id);
  const {used,props,warnings:checks} = auditVisibility(input,output,narration);
  for (const id of speakers) used.add(id);
  if (!used.size && (!policy || cast.length)) throw new Error('正文中无法识别出场人物，请使用完整人物名');
  if (policy) {
    const outline_review=reviewOutline(input,scenes,lineScenes,checks);
    return {used,props,seconds,warnings:checks,outline_review};
  }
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
  const keys = validate(script?.characters?.length===0?'creative_script':'script',script);
  const {logline,visual_style,characters,props,locations} = script;
  // 动作协议只消费正文和时长，地点绑定留在母版中。
  const scenes = Object.fromEntries(keys.map(k => {
    const {script:body,estimated_duration_sec} = script[k];
    return [k,{script:body,estimated_duration_sec}];
  }));
  const packets = {
    action_input:{logline,...scenes},
    art_input:{visual_style,characters,props},
    scene_input:{visual_style,locations}
  };
  for (const [name,packet] of Object.entries(packets)) validate(name,packet);
  return Object.fromEntries(Object.entries(packets).map(([k,v])=>[k,structuredClone(v)]));
}

function applyVisibility(input, changes) {
  if (!changes.length) return input;
  const draft = structuredClone(input);
  const items = new Map([...draft.characters,...draft.locations,...draft.props].map(x=>[x.id,x]));
  const seen = new Set();
  for (const {id,visibility} of changes) {
    const item = items.get(id);
    if (!item || seen.has(id)) throw Error('未知或重复的出镜调整 '+id);
    if (visibility==='mentioned_only' && draft.locked_dialogue.some(l=>l.speaker===id))
      throw Error('不能取消原文说话人出镜 '+id);
    seen.add(id);
    item.visibility = visibility;
  }
  return draft;
}

// 仅供旧回放和旧检查点使用。地点有歧义时要求补 ID，不猜测。
export function restoreSceneLocations(master) {
  for (const [key, scene] of Object.entries(master)) {
    if (!/^scene_\d+$/.test(key) || !scene || Object.hasOwn(scene,'location_id')) continue;
    const candidates = master.locations.length === 1 ? master.locations :
      master.locations.filter(loc => scene.script.includes(loc.name));
    if (candidates.length !== 1) throw Error(key+' 旧剧本无法唯一确定地点，请补充 location_id');
    scene.location_id = candidates[0].id;
  }
  return master;
}

function assemblePrepared(input,raw,{legacyReplay=false}={},pendingCastIssues) {
  const creative=isCreativeInput(input);
  const output = typeof raw==='string' ? JSON.parse(raw) : structuredClone(raw);
  if (!creative && legacyReplay) restoreSceneLocations(output);
  const keys = validate(creative?'creative_model_output':'model_output',output);
  const changes = output.visibility_changes ?? [];
  input = applyVisibility(input,changes);
  verifyAssets(input,output);
  const scenes = Object.fromEntries(keys.map(k=>[k,output[k]]));
  if (creative) checkDialogueBreaks(input,scenes);
  const {used,props,seconds,warnings,outline_review} = verifyStory(input,scenes,output);
  const characters = assembleCharacters(input,output.characters,used);
  if (creative) {
    checkRepeatedCues(input,scenes);
    const issues=castIssues(input,scenes);
    // Joint review can submit all fixes in one patch. Direct assembly has
    // no reviewer, so reject the same violations here.
    if (pendingCastIssues) pendingCastIssues.push(...issues);
    else if (issues.length) throw Object.assign(Error(issues.map(i=>i.problem).join(' / ')),{
      scene_ids:[...new Set(issues.flatMap(i=>i.scene_ids))],issues
    });
    for (const scene of Object.values(scenes)) delete scene.beat_id;
  }
  const script = {logline:input.logline,visual_style:structuredClone(input.visual_style),
    characters,props,locations:output.locations,...scenes};
  const visible = new Set([...characters,...props,...output.locations].map(x=>x.id));
  for (const {id,visibility} of changes) {
    if (visible.has(id)!==(visibility==='on_screen')) throw Error('出镜调整与成稿不一致 '+id);
  }
  const result={script,packages:buildPackages(script),seconds,warnings,visibility_changes:changes};
  if (creative) result.outline_review=outline_review;
  return result;
}

// A user edit or targeted repair no longer has the writer's transient fields.
// Reattach the reviewed IDs just for validation. Never change the master or
// reissue the model's fidelity approval for the edited text.
export function checkCreativeEdit(input,master,bindings,visibilityChanges=[]) {
  const effective=applyVisibility(input,visibilityChanges);
  const scenes=Object.fromEntries(bindings.flatMap(({beat_id,scene_ids})=>
    scene_ids.map(id=>[id,{...master[id],beat_id}])));
  checkDialogueBreaks(effective,scenes);
  const {warnings}=verifyStory(effective,scenes,master);
  checkRepeatedCues(effective,scenes);
  return warnings;
}

export function assemble(input,raw,options) {
  return assemblePrepared(prepareScriptInput(input,options),raw,options);
}

// IDs and durations have already passed the schema. Do not interpolate any
// author prose into the instructions or modify the submitted V3 envelope.
export function writerInstructions(input) {
  if (!isCreativeInput(input)) return system;
  const locations=new Set(input.locations.filter(a=>a.visibility==='on_screen').map(a=>a.id));
  const cast=beatCast(input);
  const schedule=input.story_beats.map(b=>({
    beat_id:b.id,seconds:b.duration_sec,required_location_ids:(b.entity_ids??[]).filter(id=>locations.has(id)),
    related_character_ids:[...cast.get(b.id).supported]
  }));
  if (!schedule.some(b=>b.required_location_ids.length>1) && input.characters.length<2) return creativeSystem;
  return creativeSystem+'\n程序核对出的逐段地点表如下。每个列出的地点都须有独立场次，不能仅写在别处剧情中。按剧情顺序分配各场时间。seconds 是整段总秒数。related_character_ids 包含本段已关联、摘要点名或分配台词的可用人物，仅作核对，不强制出镜。\n'+
    JSON.stringify(schedule);
}

export async function runScript(input,model,options) {
  try { input=prepareScriptInput(input,options); }
  catch (cause) { throw annotateError(cause,{nodeCode:'INVALID_INPUT'}); }
  const writerSystem=writerInstructions(input);
  const raw = await model.complete({system:writerSystem,input:structuredClone(input)});
  try {
    const assembleCandidate=(candidate,pending)=>assemblePrepared(input,candidate,options,pending);
    if (isCreativeInput(input) && (options?.fidelity??model.reviewFidelity))
      return await runFidelity(input,raw,model,assembleCandidate,writerSystem);
    return assembleCandidate(raw);
  }
  catch (cause) {
    if (cause?.fidelity_review && cause.nodeCode) throw cause;
    throw annotateError(cause,{nodeCode:'MODEL_OUTPUT_INVALID'});
  }
}

export async function ensureNew(target) {
  try { await lstat(target); }
  catch (error) { if(error.code==='ENOENT') return; throw error; }
  throw new Error('输出目录已存在 '+target);
}

export async function saveScript(script,target,outlineReview,fidelityReview) {
  const packets = buildPackages(script);
  const dir = resolve(target);
  await ensureNew(dir);
  await mkdir(dirname(dir),{recursive:true});
  const temp = await mkdtemp(dir+'.tmp-');
  const write = (path,data)=>writeFile(join(temp,path),JSON.stringify(data,null,2)+'\n',{mode:0o600});
  try {
    await mkdir(join(temp,'delivery_packages'));
    await write('script.json',script);
    if (outlineReview) await write('outline_review.json',outlineReview);
    if (fidelityReview) await write('fidelity_review.json',fidelityReview);
    for (const [key,value] of Object.entries(packets)) await write('delivery_packages/'+key+'.json',value);
    await rename(temp,dir);
  } finally { await rm(temp,{recursive:true,force:true}); }
}
