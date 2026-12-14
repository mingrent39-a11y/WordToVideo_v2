import {mkdir,writeFile} from 'node:fs/promises';
import {schemas} from './contracts.mjs';
await mkdir(new URL('./schemas/',import.meta.url),{recursive:true});
for (const [title,schema] of Object.entries(schemas)) {
  const data = {$schema:'https://json-schema.org/draft/2020-12/schema',title,...schema};
  await writeFile(new URL('./schemas/'+title+'.schema.json',import.meta.url),JSON.stringify(data,null,2)+'\n');
}
