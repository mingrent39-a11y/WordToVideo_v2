import test from 'node:test';
import assert from 'node:assert/strict';
import {createRecovery,diagnose} from './recovery.mjs';
import {NodeFailure} from './node-issue.mjs';

test('预算在不同阶段间共享，重复策略按镜号集合识别',()=>{
  const recovery=createRecovery({node:'test',maxExtraCalls:2});
  const a=recovery.scope({stage:'a'}),b=recovery.scope({stage:'b'});
  const d=diagnose({status:'invalid_output',message:'无效字段'});
  assert.equal(a.reserve(d,'fix',['1','2']),true);
  assert.equal(a.reserve(d,'fix',['2','1']),false);
  assert.equal(recovery.events.at(-1).reason,'repeated_strategy');
  assert.equal(b.reserve(d,'fix'),true);
  assert.equal(a.reserve(d,'other'),false);
  assert.equal(recovery.events.at(-1).reason,'budget_exhausted');
});
test('禁止重发结果未知的任务及取消任务',()=>{
  const scope=createRecovery().scope({});
  for(const code of ['SUBMISSION_UNKNOWN','CANCELLED','AUTH_FAILED']){
    assert.equal(scope.reserve(diagnose(new NodeFailure(code,'停止')),'retry'),false);
  }
  assert.equal(scope.reserve(diagnose({status:429,message:'限流'}),'retry'),true);
});
