import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installObject, stageClip} from './state/object-files.mjs';

test('无硬链接权限时仍能安装完整对象，复用已有地址，导出独立副本', async t => {
  const root = mkdtempSync(join(tmpdir(),'wtv-object-'));
  t.after(() => rmSync(root, {force:true,recursive:true}));
  const [tmp,path,clip] = ['tmp','object','clip'].map(name => join(root,name));
  const deny = () => { throw Object.assign(Error('links disabled'),{code:'EPERM'}); };
  writeFileSync(tmp,'original');
  installObject(tmp,path,deny);
  assert.equal(existsSync(tmp),false);
  writeFileSync(tmp,'different');
  installObject(tmp,path,deny);
  assert.equal(readFileSync(path,'utf8'),'original');
  await stageClip(path,clip,deny);
  assert.equal(readFileSync(clip,'utf8'),'original');
  writeFileSync(clip,'modified');
  assert.equal(readFileSync(path,'utf8'),'original');
  writeFileSync(tmp,'should not install');
  assert.throws(() => installObject(tmp,path,() => {throw Error('I/O failure');}),/I\/O failure/);
  assert.equal(existsSync(tmp),false);
});
