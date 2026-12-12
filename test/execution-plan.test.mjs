import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { validateExecution,cropExecutionReferences,executionPrompt } from '../server/execution-plan.mjs';
import { validateMaterialPlan } from '../server/material-analysis.mjs';
const region={id:'red',imageIndex:0,box:[0,0,1,0.5],label:'红色款',color:'红'};
const slot={type:'main',title:'红色单件主图',direction:'完整单件',sources:[0],regionIds:['red'],focus:'单个红色款',composition:'单件白底居中'};
test('按区域实际裁取素材，红色单件不再附带整张多色图',async()=>{
 const original=await sharp({create:{width:100,height:100,channels:3,background:'red'}}).composite([{input:await sharp({create:{width:100,height:50,channels:3,background:'blue'}}).png().toBuffer(),left:0,top:50}]).png().toBuffer();
 const refs=await cropExecutionReferences({regions:[{...region,box:[0,0.05,1,0.4]}]},slot,[original]);
 const raw=await sharp(Buffer.from(refs[0].image.split(',')[1],'base64')).raw().toBuffer({resolveWithObject:true});
 assert.ok(raw.info.height<50);assert.equal(raw.data[0],255);assert.equal(raw.data[2],0);
 const prompt=executionPrompt({plan:{productName:'把手',facts:[],regions:[region]},slot,width:1024,height:1024});
 assert.match(prompt,/单个红色款/);assert.match(prompt,/只允许这些素材/);assert.doesNotMatch(prompt,/整体外观图位|五色横向对照/);
 assert.match(prompt,/文字白名单：\[\]/);assert.match(prompt,/不新造指槽/);assert.match(prompt,/Comfortable Grip/);
});
test('不再静默替换专属图位；无效区域和重复构图拒绝执行',()=>{
 const raw={regions:[region],slots:[slot],images:[{index:0,type:'photo',usableAppearance:true}],facts:[],questions:[],blockingQuestions:[],sameProduct:true,productName:'把手'};
 const plan=validateMaterialPlan(raw,1,'',{targetCount:1,packId:'main1',executionVersion:2});
 assert.equal(plan.executionVersion,2);assert.equal(plan.slots[0].focus,'单个红色款');
 assert.throws(()=>validateExecution({...raw,slots:[]},1,1),/完整/);
 assert.throws(()=>validateExecution({...raw,regions:[{...region,box:[0,0,2,1]}]},1,1),/范围/);
 assert.throws(()=>validateExecution({...raw,slots:[slot,slot]},1,2),/重复/);
 assert.throws(()=>validateMaterialPlan({...raw,slots:[{...slot,type:'bad'}]},1,'',{targetCount:1,executionVersion:2}),/不会替换/);
});
