import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {cliProject} from './cli-project.mjs';
import {demoModels,demoOutline} from './demo-fixture.mjs';

test('CLI 增量修复与预览使用同一策略，切换开关不能沿用旧计划',async t=>{
  const runDir=await mkdtemp(join(tmpdir(),'repair-cli-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const input=await demoOutline();
  const first=await cliProject(input,{runDir,models:demoModels().models});
  const changed={...input,scene_atlas:{style:'minimal_soft'}};
  const path=join(runDir,'changed.json');
  await writeFile(path,JSON.stringify(changed));
  const preview=flags=>JSON.parse(execFileSync(process.execPath,
    ['cli.mjs','--from-outline',path,runDir,'--plan',...flags],{
      cwd:import.meta.dirname,encoding:'utf8',env:{...process.env,WORKFLOW_ENABLE_MEDIA:'0'}}));
  const disabled=preview(['--no-auto-repair']);
  const enabled=preview([]);
  assert.notEqual(enabled.plan_id,disabled.plan_id);
  assert.equal(disabled.base_id,first.publication_id);
  const {models}=demoModels();
  let repairs=0;
  const events=[];
  models.scriptModel.complete=({input})=>{
    assert.equal(input.request.scene_id,'scene_001');
    repairs++;
    return {status:'needs_input',reason:'请确认人物的入口位置',edits:[]};
  };
  models.storyboardModel.complete=({kind})=>kind==='profile'?
    {layout:'教室',available:[],unconfirmed:['入口'],unavailable:[]}:
    {status:'needs_input',issues:['底图没有可用通道'],shots:[]};
  const run=(plan_id,autoRepair)=>cliProject(changed,{runDir,plan_id,models,autoRepair,onEvent:e=>events.push(e)});
  await assert.rejects(run(disabled.plan_id,true),/过期/);
  await assert.rejects(run(disabled.plan_id,false),/没有可用通道/);
  assert.equal(repairs,0);
  await assert.rejects(run(enabled.plan_id,true),/请确认人物的入口位置/);
  assert.equal(repairs,1);
  assert.deepEqual(events.filter(e=>e.type==='graph_step' && e.node==='storyboard').map(e=>e.status),
    ['needs_input','needs_input']);
  assert.equal(events.find(e=>e.type==='scene_repair_done')?.stop_code,'SCRIPT_NEEDS_INPUT');
  assert.equal((await cliProject(input,{runDir,preview:true})).base_id,first.publication_id);
});
