import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSlotPrompt } from '../server/prompt.mjs';
test('确认的细节方案不再混入固定七图第二张整体外观指令', () => {
 const p=buildSlotPrompt({internalPrompt:'行李箱把手',index:1,slot:'端部细节',packId:'listing6',plannedSlot:{type:'detail',direction:'放大银色端部衔接'},targetWidth:1024,targetHeight:1024});
 assert.match(p,/放大银色端部衔接/);
 assert.doesNotMatch(p,/以商品整体为视觉中心/);
 assert.match(p,/不虚构不可见结构/);
});
