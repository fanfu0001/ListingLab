import test from 'node:test';import assert from 'node:assert/strict';
import {buildSlotBlueprints,resultFilename} from '../server/slot-blueprints.mjs';
import {buildSlotPrompt} from '../server/prompt.mjs';
test('逐图用途内容排版进入v3提示词，改名不能取消主图规范',()=>{
 const plans=buildSlotBlueprints('listing6',2,[{title:'随便命名',content:'展示轮子',layout:'纯白'}, {title:'轮子外观图',content:'已确认轮子外观',layout:'左商品右说明'}]);
 const input={promptVersion:'commerce-v3',packId:'listing6',internalPrompt:'产品：轮子',index:0,slot:'随便命名',blueprint:plans[0]};
 assert.match(buildSlotPrompt(input),/主图例外/);
 const p=buildSlotPrompt({...input,index:1,slot:plans[1].title,blueprint:plans[1]});assert.match(p,/左商品右说明/);assert.match(p,/已确认轮子外观/);
 const analyzed=buildSlotPrompt({...input,plannedSlot:{type:'detail',direction:'只展示表面'}});assert.doesNotMatch(analyzed,/主图例外/);
 assert.throws(()=>buildSlotBlueprints('listing6',2,[]),/数量/);
 assert.equal(resultFilename({productName:'W024'}, {slot:'轮子外观图',slotIndex:1},0),'W024-02-轮子外观图.png');
 assert.equal(resultFilename({productName:'../W024'}, {slot:'图/一',slotIndex:0},0),'..-W024-01-图-一.png');
});