import test from 'node:test';import assert from 'node:assert/strict';import {buildSlotPrompt} from '../server/prompt.mjs';import {generationOptions} from '../server/generation-options.mjs';
const d={apiWidth:2000,apiHeight:2000,targetWidth:2000,targetHeight:2000};
test('v4替换固定配色安全区与碎片布局，保留商品事实和主图规则',()=>{
 const settings=generationOptions({packId:'listing6',imageCount:7},d,{});assert.equal(settings.promptVersion,'commerce-v4');
 const input={internalPrompt:'目标站点：美国站',index:1,slot:settings.slotBlueprints[1].title,packId:'listing6',blueprint:settings.slotBlueprints[1],promptVersion:settings.promptVersion};
 const p=buildSlotPrompt(input);assert.match(p,/65%至80%/);assert.match(p,/5%至8%/);assert.match(p,/从真实商品提取/);assert.match(p,/不模仿参考广告/);assert.doesNotMatch(p,/整套一致性：以白\/浅灰/);assert.doesNotMatch(p,/左侧约60%/);assert.match(p,/原始参考图是商品外观的唯一依据/);
 const main=buildSlotPrompt({...input,index:0,slot:settings.slotBlueprints[0].title,blueprint:settings.slotBlueprints[0]});assert.match(main,/主图例外/);assert.doesNotMatch(main,/大幅主视觉 v4/);
 const custom=generationOptions({imageCount:1,packId:'aplus',slotBlueprints:[{title:'横幅',layout:'用户指定左右对照'}]},d,{});assert.equal(custom.slotBlueprints[0].layout,'用户指定左右对照');
 assert.equal(generationOptions({promptVersion:'commerce-v3',imageCount:7},d,{}).slotBlueprints[1].layout,'大幅主视觉搭配简短标题和有依据的外观说明，与白底主图区分。');
});