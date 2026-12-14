import {mkdir,writeFile} from 'node:fs/promises';
import {schemas} from './contracts.mjs';
const dir=new URL('./schemas/',import.meta.url);
await mkdir(dir,{recursive:true});
for (const [title,schema] of Object.entries(schemas)) {
  const document={$schema:'https://json-schema.org/draft/2020-12/schema',title,...schema};
  await writeFile(new URL(title+'.schema.json',dir),JSON.stringify(document,null,2)+'\n');
}
