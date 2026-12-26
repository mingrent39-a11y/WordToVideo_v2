import {rename,rm,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

// Readers of the workspace can briefly lock the destination on Windows.
// Never unlink the live file or expose a partially written replacement.
export async function publishFile(tmp,path) {
  try {
    for(let attempt=0;;attempt++){
      try {return await rename(tmp,path);}
      catch(e) {
        if(process.platform!=='win32' || !['EPERM','EBUSY','EACCES'].includes(e.code) || attempt>=7)throw e;
        await delay(5*2**attempt);
      }
    }
  } catch(e) {
    await rm(tmp,{force:true}).catch(()=>{});
    throw e;
  }
}

export async function saveJson(path,value) {
  const tmp=path+'.'+randomUUID()+'.tmp';
  await writeFile(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
  await publishFile(tmp,path);
}
