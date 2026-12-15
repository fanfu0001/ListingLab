process.env.GENERATION_IMAGE_CONCURRENCY="1";
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {unzipSync} from 'fflate';
import sharp from 'sharp';
process.env.DATABASE_DIR=path.join(tmpdir(),'listinglab-openai-'+Date.now());
process.env.OPENAI_SPOOL_DIR=path.join(process.env.DATABASE_DIR,'spool');
process.env.UPLOAD_DIR=path.join(process.env.DATABASE_DIR,'uploads');
process.env.GENERATION_PROVIDER='openai';
process.env.OPENAI_API_KEY='test-only-never-transmitted';
process.env.WELCOME_CREDITS='100000';
process.env.MATERIAL_ANALYSIS_ENABLED='false';
process.env.GENERATION_DAILY_IMAGE_LIMIT='0';
const {getDb}=await import('../server/db.mjs');
const {createProject,getJob}=await import('../server/store.mjs');
const {saveUserUploads}=await import('../server/uploads.mjs');
const {processGeneration,claimGeneration}=await import('../server/generation-worker.mjs');
const {openAIClient,openAIOperationId}=await import('../server/providers/openai-queue.mjs');
const {createSession}=await import('../server/auth.mjs');
const {deploymentReadiness,assertProductionReady}=await import('../server/readiness.mjs');

test('官方编辑单图→3张→medium→七图ZIP→大尺寸→30张：模拟端到端、授权隔离、恢复与限额',async()=>{
 const db=await getDb();
 const user=(await db.query("SELECT * FROM users WHERE role='admin'")).rows[0];
 const png=await sharp({create:{width:1024,height:1024,channels:3,background:'white'}}).png().toBuffer();
 const [upload]=await saveUserUploads(db,user,{async *files(){yield {mimetype:'image/png',filename:'test.png',toBuffer:async()=>png};}});
 const create=async(count,quality='low',size=1024)=>createProject(db,user,{productName:'模拟行李箱把手',packId:'listing6',imageCount:count,quality,targetWidth:size,targetHeight:size,referenceUploadIds:[upload.id]});
 const row=async id=>(await db.query('SELECT * FROM jobs WHERE id=$1',[id])).rows[0];
 const prompts=[];
 const mockFetch=async(url,options)=>{
   assert.equal(url,'https://api.openai.com/v1/images/edits');
   assert.equal(options.body.get('n'),'1');
   assert.equal(options.body.get('model'),'gpt-image-2');
   assert.equal(options.body.getAll('image[]').length,1);
   prompts.push(options.body.get('prompt'));
   const [width,height]=options.body.get('size').split('x').map(Number);
   const image=await sharp(png).resize(width,height).png().toBuffer();
   return new Response(JSON.stringify({data:[{b64_json:image.toString('base64')}],usage:{input_tokens:123,output_tokens:456}}),{headers:{'x-request-id':'req-test-'+prompts.length,'Content-Type':'application/json'}});
 };
 const client={...openAIClient,submit:input=>openAIClient.submit(input,mockFetch)};
 await assert.rejects(createProject(db,user,{productName:'无素材',imageCount:1}),/上传/);
 let first,seven;
 for(const [count,quality,size] of [[1,'low',1024],[3,'low',1024],[1,'medium',1024],[7,'low',1024],[1,'low',2000],[30,'low',1024]]) {
   const created=await create(count,quality,size); if(!first)first=created; if(count===7)seven=created;
   assert.equal(created.job.generationSettings.model,'gpt-image-2');
   await processGeneration(db,await row(created.job.id),client);
   const done=await getJob(db,user,created.job.id);
   assert.equal(done.status,'completed'); assert.equal(done.results.length,count);
   assert.equal(done.results[0].sourceWidth,size); assert.equal(done.results[0].quality,quality);
   assert.equal(done.results[0].usage.input_tokens,123);
   assert.equal(done.results[0].referenceCount,1);
 }
 assert.notEqual(prompts[5],prompts[6]);
 assert.equal((await db.query('SELECT frozen FROM wallets WHERE user_id=$1',[user.id])).rows[0].frozen,0);
 const {buildApp}=await import('../server.mjs'); const app=await buildApp();
 const session=await createSession(db,user.id); const cookie='listinglab_session='+session.token;
 await db.query("INSERT INTO users(id,phone,display_name,terms_accepted_at,privacy_accepted_at) VALUES('test-other','13900000001','隔离账号',NOW(),NOW())");
 const other=await createSession(db,'test-other'); const otherCookie='listinglab_session='+other.token;
 for(const url of [`/api/jobs/${first.job.id}`,`/api/jobs/${first.job.id}/images/1`,`/api/jobs/${first.job.id}/archive`,`/api/jobs/${first.job.id}/references/${upload.id}`]) {
   assert.ok([403,404].includes((await app.inject({url,headers:{cookie:otherCookie}})).statusCode));
 }
 assert.equal((await app.inject({url:`/api/jobs/${first.job.id}/references/${upload.id}`,headers:{cookie}})).statusCode,200);
 const downloaded=await app.inject({url:`/api/jobs/${first.job.id}/images/1`,headers:{cookie}});
 assert.equal(downloaded.statusCode,200); assert.equal((await sharp(downloaded.rawPayload).metadata()).format,'png');
 const archive=await app.inject({url:`/api/jobs/${seven.job.id}/archive`,headers:{cookie}});
 assert.equal(archive.statusCode,200); assert.equal(Object.keys(unzipSync(archive.rawPayload)).filter(n=>n.endsWith('.png')).length,7);
 assert.equal((await app.inject({url:'/api/admin/readiness',headers:{cookie:otherCookie}})).statusCode,403);
 // A saved synchronous response can be recovered after a crash without a second POST.
 const crash=await create(1); const crashRow=await row(crash.job.id); const op=openAIOperationId(crash.job.id,0);
 await client.submit({operationId:op,userId:user.id,prompt:'恢复测试',model:'gpt-image-2',quality:'low',size:'1024x1024',images:['data:image/png;base64,'+png.toString('base64')]});
 await db.query("INSERT INTO supplier_tasks(job_id,slot_index,state) VALUES($1,0,'submitting')",[crash.job.id]);
 const posts=prompts.length;
 await processGeneration(db,crashRow,client); assert.equal(prompts.length,posts); assert.equal((await row(crash.job.id)).status,'completed');
 const uncertain=await create(1);
 await processGeneration(db,await row(uncertain.job.id),{...client,submit:async()=>{throw Error('模拟响应丢失');}});
 await processGeneration(db,await row(uncertain.job.id),client); assert.equal(prompts.length,posts);
 assert.equal((await db.query('SELECT state FROM supplier_tasks WHERE job_id=$1',[uncertain.job.id])).rows[0].state,'unknown');
 // Quota gate uses persisted submissions and never sends the next paid request.
 process.env.GENERATION_DAILY_IMAGE_LIMIT='1';
 const capped=await create(1); await processGeneration(db,await row(capped.job.id),client);
 assert.equal(prompts.length,posts); assert.equal((await row(capped.job.id)).status,'failed');
 process.env.GENERATION_DAILY_IMAGE_LIMIT='0';
 const queued=await create(1); const claimed=await claimGeneration(db,'test-worker'); assert.equal(claimed.id,queued.job.id);
 await processGeneration(db,claimed,client);
 await app.close(); await db.close();
});

test('生产配置缺少密钥、短信、HTTPS或预算保护时阻止启动，输出不含密钥',()=>{
 const env={NODE_ENV:'production',AUTH_SECRET:'private-secret',OPENAI_API_KEY:'private-key'};
 assert.throws(()=>assertProductionReady(env),/生产配置未就绪/);
 const json=JSON.stringify(deploymentReadiness(env));assert.ok(!json.includes('private-key'));assert.ok(!json.includes('private-secret'));
});
