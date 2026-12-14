import {writeFile} from 'node:fs/promises';
import {packages} from './contracts.mjs';
for(const [key,schema] of Object.entries(packages)){
  await writeFile(new URL('./schemas/'+key+'.schema.json',import.meta.url),
    JSON.stringify({$schema:'https://json-schema.org/draft/2020-12/schema',title:key,...schema},null,2)+'\n');
}
