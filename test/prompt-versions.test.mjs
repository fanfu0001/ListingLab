import test from "node:test";
import assert from "node:assert/strict";
import {buildSlotPrompt,buildInternalPrompt} from "../server/prompt.mjs";
import {buildSlotPrompt as oldSlot,buildInternalPrompt as oldInternal} from "../server/prompts/v1.mjs";
import {generationOptions} from "../server/generation-options.mjs";
const base={internalPrompt:"产品：包带；目标站点：美国站",packId:"listing6",index:2,slot:"可见结构图",targetWidth:2000,targetHeight:2000};
test("无版本旧任务逐字保持原提示词；显式回退一致",()=>{
 assert.equal(buildSlotPrompt(base),oldSlot(base));
 assert.equal(buildSlotPrompt({...base,promptVersion:"commerce-v1"}),oldSlot(base));
 assert.equal(buildInternalPrompt({productName:"包带"}),oldInternal({productName:"包带"}));
});
test("新版副图有独立版面、文案证据与语言要求，白底主图不受信息图规则污染",()=>{
 const p=buildSlotPrompt({...base,promptVersion:"commerce-v2"});
 assert.match(p,/结构标注/);assert.match(p,/2至3条证据充分/);assert.match(p,/禁止编造性能/);assert.doesNotMatch(p,/最多一条简短英文标题和两条短注释/);
 const main=buildSlotPrompt({...base,slot:"合规白底主图",index:0,promptVersion:"commerce-v2"});
 assert.match(main,/主图例外/);assert.doesNotMatch(main,/2至3条证据充分/);
 const plan=buildSlotPrompt({...base,promptVersion:"commerce-v2",plannedSlot:{type:"detail",direction:"只展示金属扣可见细节"}});
 assert.match(plan,/只展示金属扣可见细节/);assert.match(plan,/不得改变主题/);
});
test("新任务默认v2，可回退v1，未知版本拒绝",()=>{
 const d={apiWidth:1024,apiHeight:1024,targetWidth:1024,targetHeight:1024};
 assert.equal(generationOptions({},d,{}).promptVersion,"commerce-v2");
 assert.equal(generationOptions({},d,{IMAGE_PROMPT_VERSION:"commerce-v1"}).promptVersion,"commerce-v1");
 assert.equal(generationOptions({promptVersion:"commerce-v1"},d,{}).promptVersion,"commerce-v1");
 assert.throws(()=>generationOptions({promptVersion:"oops"},d,{}),/不支持/);
});
