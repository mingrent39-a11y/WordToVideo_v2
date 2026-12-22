import {validateScriptInput as validateV2} from '../outline_node_v2/contracts.mjs';
import {validateCreativeInput} from './creative-input.mjs';
import {readOutlineDocument} from './outline-import.mjs';

export const isCreativeInput = input => ['schema_version','creative_brief','story_beats','dialogue_policy','timing']
  .some(k=>Object.hasOwn(input??{},k));

// 已标记的新包即使不完整也不能回退到 V2。旧包继续使用原发布端的完整校验。
export function prepareScriptInput(source,options={}) {
  const document=Object.hasOwn(source??{},'outline');
  if (!document && options.style_id!=null) throw Error('--style-id 仅用于独立大纲文件');
  const input=document?readOutlineDocument(source,options):source;
  if (isCreativeInput(input)) validateCreativeInput(input);
  else validateV2(input);
  return structuredClone(input);
}

export function validateScriptInput(source,options) {
  prepareScriptInput(source,options);
}
