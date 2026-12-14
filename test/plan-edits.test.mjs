import test from 'node:test';
import assert from 'node:assert/strict';
import {editAnalysisPlan} from '../server/plan-edits.mjs';
test('顾客可修改图位标题和要求，保留素材归属与依据且不改原方案',()=>{
 const plan={ready:true,facts:[{text:'红色'}],slots:[{type:'main',title:'原主图',direction:'原要求',sources:[0]}]};
 const next=editAnalysisPlan(plan,[{title:'新标题',direction:'新构图',sources:[999],type:'scene'}]);
 assert.equal(next.slots[0].title,'新标题');assert.deepEqual(next.slots[0].sources,[0]);assert.equal(next.slots[0].type,'main');assert.equal(plan.slots[0].title,'原主图');
 assert.throws(()=>editAnalysisPlan(plan,[]),/数量/);assert.throws(()=>editAnalysisPlan(plan,[{title:'',direction:'x'}]),/填写/);
});
