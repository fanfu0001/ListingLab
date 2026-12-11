import test from 'node:test';
import assert from 'node:assert/strict';
import { reuseMaterialAnalysis } from '../server/material-analysis.mjs';
test('复用方案创建独立记录，保留事实图位问题且检查素材归属', async () => {
 const saved=[];
 const db={async query(sql,args){if(sql.startsWith('SELECT'))return{rows:[{id:'u1'}]};saved.push(args);return{rows:[]};}};
 const job={referenceUploadIds:['u1'],confirmedPlan:{uploadIds:['u1'],facts:[{text:'黑色'}],slots:[{type:'main'}],questions:['待确认'],ready:false,notes:'资料'}};
 const a=await reuseMaterialAnalysis(db,{id:'owner'},job);
 const b=await reuseMaterialAnalysis(db,{id:'owner'},job);
 assert.notEqual(a.id,b.id);
 assert.deepEqual(a.facts,job.confirmedPlan.facts);
 assert.deepEqual(a.questions,['待确认']);
 assert.equal(a.ready,false);
 assert.equal(saved[0][1],'owner');
 a.slots[0].type='detail';assert.equal(job.confirmedPlan.slots[0].type,'main');
 await assert.rejects(reuseMaterialAnalysis(db,{id:'owner'},{...job,referenceUploadIds:['other']}),/不一致/);
 await assert.rejects(reuseMaterialAnalysis({async query(){return{rows:[]};}},{id:'other'},job),/不属于/);
 await assert.rejects(reuseMaterialAnalysis(db,{id:'owner'},{confirmedPlan:null}),/没有可复用/);
});
