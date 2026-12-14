import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
registerHooks({load(url,ctx,next){
 const res=next(url,ctx);
 if(url.endsWith('/script_node_v2/visibility.mjs'))return {...res,source:String(res.source).replace('if (topic.test(left))', 'if (person && /盼着$/.test(left)) return "mention"; if (topic.test(left))')};
 return res;
}});
const {assemble,saveScript}=await import('../../node.mjs');
const input=JSON.parse(readFileSync('01/input.json')),raw=JSON.parse(readFileSync('01/raw.txt'));
const r=assemble(input,raw);
const bad=structuredClone(raw);
bad.scene_001.script+='\nOliver 走进教室。';
assert.throws(()=>assemble(input,bad),/仅提及人物/);
console.log(r.warnings,r.seconds);
await saveScript(r.script,'01/replay');
