import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WhaleEngine } from '../lib/index.js';
const extension=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const temporary=await mkdtemp(join(tmpdir(),'whale-fictional-example-'));
const engine=new WhaleEngine(join(temporary,'private'));const output=join(extension,'examples');
const subtitles='1\n00:00:01,000 --> 00:00:03,000\n虚构小鲸把台灯放在书边。\n\n2\n00:00:04,000 --> 00:00:06,000\n学习是保存和检索，不是修改模型权重。\n';
try{
 await engine.init();await mkdir(output,{recursive:true});
 const act=a=>engine.act(JSON.stringify(a));
 let view=await engine.chat('虚构示例：我喜欢在雨声里读书。','local');
 await act({type:'memory.remember',text:'虚构偏好：雨声里读书。',sourceIds:[view.chat.messages[0].id]});
 await act({type:'chat.archive',title:'虚构的第一章',summary:'用户导入的虚构偏好是雨声里读书；鲸鱼进行了明确的本地演示回应。'});
 view=await engine.snapshot();const checkpoint=view.chat.checkpoints[0];
 await act({type:'chat.fork',checkpointId:checkpoint.id,name:'虚构检查点续聊',adoptCurrentPreferences:false});
 await act({type:'room.move',id:'lamp-1',x:590,y:286});await act({type:'room.save'});
 await act({type:'learning.import',kind:'srt',title:'虚构小屋字幕',text:subtitles});
 view=await engine.snapshot();const item=view.learning.items.find(i=>!i.favorite);
 await act({type:'learning.favorite',id:item.id,kind:'video-note'});
 view=await engine.snapshot();
 await writeFile(join(output,'room.svg'),view.room.svg);
 await writeFile(join(output,'fictional-subtitles.srt'),subtitles);
 await writeFile(join(output,'fictional-backup.json'),await engine.exportBackup());
 await writeFile(join(output,'replay.json'),JSON.stringify({method:'Local deterministic fictional fixture; no model or network call',nativeRollback:false,personalityVersion:view.personality.current.version,branches:view.chat.branches.length,checkpoints:view.chat.checkpoints.length,sourceMessages:view.chat.total,memories:view.memories.length,learningCards:view.learning.items.filter(i=>i.favorite).length,subtitleMaterial:item.materialType,subtitleTimepoints:item.sourceText,roomSaved:!view.room.dirty,svgReuses:'Phase 1 public SVG document/shapes/codec',paidModelCalls:0},null,2)+'\n');
 console.log('Created fictional room, subtitles, traceable checkpoint and validated private-data backup example; zero model calls.');
}finally{await engine.dispose();await rm(temporary,{recursive:true,force:true});}
