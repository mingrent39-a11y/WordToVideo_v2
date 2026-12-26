import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFileSync} from 'node:fs';
import {checkImageTools} from './grid.mjs';

const fixture=name=>JSON.parse(readFileSync(new URL('./examples/'+name+'.json',import.meta.url),'utf8'));
export const input=fixture('input');
export const design=fixture('design');

// Four different corners make a wrong crop, axis or mirror unambiguous.
export async function fakeGrid({width=1024,height=576,duplicate=false,codec='png'}={}) {
  await checkImageTools();
  const filter=['color=c=red:s='+width+'x'+height+':d=1',
    ...(!duplicate?['drawbox=x=iw/2:y=0:w=iw/2:h=ih/2:color=green:t=fill',
      'drawbox=x=0:y=ih/2:w=iw/2:h=ih/2:color=blue:t=fill',
      'drawbox=x=iw/2:y=ih/2:w=iw/2:h=ih/2:color=yellow:t=fill']:[])].join(',');
  const {stdout}=await promisify(execFile)('ffmpeg',['-v','error','-nostdin','-f','lavfi','-i',filter,
    '-frames:v','1','-c:v',codec,'-threads','1','-f','image2pipe','pipe:1'],{encoding:'buffer',windowsHide:true});
  return stdout;
}
