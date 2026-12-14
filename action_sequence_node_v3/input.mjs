// 跨节点入口只接收剧本 V2 的全剧交付包。场次顺序由发布端校验器给出。
import {validate} from '../script_node_v2/contracts.mjs';

export function validateActionInput(packet) {
  return validate('action_input',packet);
}

export function prepareActionInput(packet) {
  return validateActionInput(packet).map(sceneKey=>{
    const scene = packet[sceneKey];
    const lines = [];
    const script = scene.script.replace(/^([^:：。！？\r\n]+): ([^\r\n]+)$/gm,(row,speaker,line)=>{
      const id = 'D'+String(lines.length+1).padStart(2,'0');
      lines.push({id,speaker,line});
      return '['+id+'] '+row;
    });
    // 标记只在模型副本内出现。台词索引留给程序组装输出。
    const input = {logline:packet.logline,[sceneKey]:{...scene,script}};
    return {sceneKey,input,lines};
  });
}
