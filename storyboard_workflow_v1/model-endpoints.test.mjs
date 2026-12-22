import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {createDirectorModel,createWorkflowModels,inspectWorkflowConfig} from './gateway.mjs';
import {validateMediaEndpoints,validateModelChange} from './model-endpoints.mjs';

const env = {
  WORKFLOW_MODEL:'offline', WORKFLOW_API_URL:'https://text.invalid/a', WORKFLOW_API_KEY:'text-secret',
  WORKFLOW_IMAGE_API_URL:'https://image.invalid/b', WORKFLOW_IMAGE_API_KEY:'image-secret',
};
const other='https://other.invalid/v1';

test('模型配置切换服务时要求单独的密钥，同源路径可以复用',()=>{
  for (const [url,key,original] of [['api_url','api_key',env.WORKFLOW_API_URL],
    ['image_api_url','image_api_key',env.WORKFLOW_IMAGE_API_URL]]) {
    assert.throws(()=>createWorkflowModels(env,{[url]:other}),/API Key/);
    assert.doesNotThrow(()=>createWorkflowModels(env,{[url]:original+'/v2'}));
    assert.doesNotThrow(()=>createWorkflowModels(env,{[url]:other,[key]:'new-key'}));
    for (const raw of ['http://text.invalid/','invalid','https://user:pw@text.invalid/','https://text.invalid/?token=x']) {
      assert.throws(()=>createWorkflowModels(env,{[url]:raw,[key]:'new-key'}),/HTTPS/);
    }
    const runtime={[url]:other,[key]:'runtime-key'};
    assert.throws(()=>validateModelChange(env,runtime,{...runtime,[url]:original},{[url]:original}),/API Key/);
    assert.throws(()=>validateModelChange(env,runtime,{[url]:other},{[key]:''}),/API Key/);
    assert.doesNotThrow(()=>validateModelChange(env,runtime,{}, {[key]:'',[url]:''}));
  }
});

test('独立导演和首帧文本配置绑定各自的网关，查询不回显密钥或签名',async()=>{
  assert.throws(()=>createDirectorModel({...env,DIRECTOR_API_URL:other}),/API Key/);
  assert.throws(()=>createWorkflowModels({...env,KEYFRAME_TEXT_API_URL:other}),/API Key/);
  const override={api_key:'new-key',api_url:other};
  const director=createDirectorModel({...env,DIRECTOR_API_KEY:'own-key'},override,async(url,options)=>{
    assert.equal(String(url),env.WORKFLOW_API_URL);
    assert.equal(options.headers.authorization,'Bearer own-key');
    return Response.json({choices:[{message:{content:'{}'}}]});
  });
  assert.equal(await director.complete({system:'offline',input:{}}),'{}');
  const {keyframeConfig}=createWorkflowModels({...env,KEYFRAME_TEXT_API_KEY:'own-key'},override);
  assert.equal(keyframeConfig.textApiUrl,env.WORKFLOW_API_URL);
  assert.equal(keyframeConfig.textApiKey,'own-key');
  const status=inspectWorkflowConfig({...env,WORKFLOW_API_URL:env.WORKFLOW_API_URL+'?token=hidden',
    WORKFLOW_IMAGE_API_URL:'https://user:private@image.invalid/'});
  assert.doesNotMatch(JSON.stringify(status),/secret|token|hidden|private/);
});

test('批量任务旧版首帧参数不可在切换地址时沿用服务端密钥',()=>{
  assert.throws(()=>validateMediaEndpoints({text_api_url:other}),/text_api_key/);
  assert.throws(()=>validateMediaEndpoints({image_api_url:other}),/keyframe_api_key/);
  assert.doesNotThrow(()=>validateMediaEndpoints({image_api_url:other,keyframe_api_key:'provided'}));
});

test('旧配置的节点专用密钥不会被其他服务借用',()=>{
  const dedicated={...env,WORKFLOW_API_KEY:'',OUTLINE_API_KEY:'outline-only',OUTLINE_API_URL:other};
  assert.throws(()=>createDirectorModel(dedicated),/API Key/);
  assert.equal(createDirectorModel({...dedicated,WORKFLOW_API_URL:other}).model,'offline');
  const custom={...env,WORKFLOW_IMAGE_API_KEY:'',KEYFRAME_API_URL:other,KEYFRAME_API_KEY:'frame-only',ARK_API_KEY:'ark-only'};
  const {keyframeConfig,artConfig}=createWorkflowModels(custom);
  assert.equal(keyframeConfig.apiKey,'frame-only');
  assert.equal(keyframeConfig.apiUrl.href,other);
  assert.equal(artConfig.apiUrl.href,env.WORKFLOW_IMAGE_API_URL);
  assert.equal(artConfig.apiKey,'');
});

test('工作台保存失败时保留原配置，成功后清空输入框并且不在下一次请求重发密钥',async()=>{
  const html=await readFile(new URL('./ui/index.html',import.meta.url),'utf8');
  const code=html.slice(html.indexOf('function openConfig()'),html.indexOf('// ---------- 通用节点轮询'));
  const fields={}, $=id=>fields[id]??={value:'',classList:{add(){}}};
  const old={api_url:env.WORKFLOW_API_URL,configured:true,models:{storyboard:'offline'}};
  const state={configStatus:old}, sent=[];
  const {openConfig,saveConfig}=runInNewContext(code+'\n({openConfig,saveConfig})',{
    $,state,refreshConfigBadge(){},async fetch(path,{body}){
      assert.equal(path,'/api/config');
      sent.push(JSON.parse(body));
      return sent.length===1 ? Response.json({error:'请同时填写对应的 API Key'},{status:400}) :
        Response.json({...old,api_url:other});
    },Response,
  });
  openConfig();
  $('cfgApiUrl').value=other;
  await saveConfig();
  assert.match($('configStatusBox').textContent,/API Key/);
  assert.equal(state.configStatus,old);
  $('cfgApiKey').value='text-secret';
  $('cfgImageApiKey').value='image-secret';
  await saveConfig();
  assert.equal(sent[1].api_key,'text-secret');
  assert.equal(sent[1].image_api_key,'image-secret');
  assert.equal(state.configStatus.api_url,other);
  assert.equal($('cfgApiKey').value+$('cfgImageApiKey').value,'');
  await saveConfig();
  assert.doesNotMatch(JSON.stringify([state,sent[2]]),/text-secret|image-secret/);
});
