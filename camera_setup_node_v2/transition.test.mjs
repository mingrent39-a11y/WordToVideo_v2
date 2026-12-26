import test from 'node:test';
import assert from 'node:assert/strict';
import {compare} from './transition.mjs';

const base={ready:true,source:'scene',location:'room',box:{x:0,y:0,width:1600,height:900}};
const shifted=x=>({...base,box:{...base.box,x}});
const zoom=ratio=>({...base,box:{x:800*(ratio-1),y:450*(ratio-1),width:1600,height:900}});
const pan=(movement,x=180)=>compare({...base,movement},shifted(x));

test('“切到远景后固定”描述入场，明确的下个切点和用户切镜优先',()=>{
  assert.equal(pan('切到远景后全程固定不动',0).transition,'continuous');
  assert.equal(pan('画面切至中景后固定',0).transition,'continuous');
  assert.equal(pan('切到远景后全程固定不动，最后硬切到桌上',0).transition,'cut');
  assert.equal(pan('镜头缓慢推进，随后切至远景',0).transition,'cut');
  assert.equal(pan('没有时间跳跃，不要硬切，不切到其他场景',0).transition,'continuous');
  assert.equal(compare({...base,forceCut:true},base).transition,'cut');
  assert.equal(compare(base,{...base,source:'different'}).transition,'cut');
});
test('不变焦、禁止推近、物体平移均不能放宽固定机位的容差',()=>{
  for(const movement of ['固定机位，不推不摇不移不变焦','固定俯拍，全程不动、不变焦',
    '固定镜头，禁止推近或拉远','机位固定，双手在桌面平移','固定机位，严禁任何变焦'])
    assert.equal(pan(movement).reason,'固定机位构图变化',movement);
  for(const movement of ['前段固定，3秒后沿光轴极缓慢推近','先固定，镜头开始平移','起幅固定，随后开始变焦'])
    assert.equal(pan(movement).transition,'continuous',movement);
});
test('固定机位允许轻微裁剪差异，有意的推拉仍受总倍率约束',()=>{
  assert.equal(pan('固定',48).transition,'continuous');
  assert.equal(pan('固定',49).transition,'cut');
  const big=ratio=>({...base,movement:'固定',box:{...base.box,width:1600*ratio,height:900*ratio}});
  assert.equal(compare(big(1.04),zoom(1.04)).transition,'continuous');
  assert.equal(compare(big(1.05),zoom(1.05)).transition,'cut');
  assert.equal(compare({...big(1.81),movement:'推近'},zoom(1.81)).transition,'cut');
});
