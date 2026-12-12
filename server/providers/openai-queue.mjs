import {mkdir,writeFile,readFile,rename} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {safeProviderError} from './grsai.mjs';

const root = () => path.resolve(process.env.OPENAI_SPOOL_DIR || 'data/openai-responses');
function location(id) {
  if (!/^oa_[a-f0-9]{40}$/.test(id)) throw new Error('OpenAI本地响应编号无效');
  return path.join(root(),id+'.json');
}
export const openAIClient = {
  async submit(input, request = fetch) {
    if (!process.env.OPENAI_API_KEY) throw Object.assign(new Error('OpenAI密钥未配置'),{definitive:true});
    const id = input.operationId;
    const file = location(id);
    const body = new FormData();
    for (const [key,value] of Object.entries({model:input.model,prompt:input.prompt,size:input.size,quality:input.quality,output_format:'png',n:'1',safety_identifier:createHash('sha256').update(input.userId || id).digest('hex')})) body.set(key,value);
    if (!input.images?.length) throw Object.assign(new Error('官方商品编辑任务至少需要一张参考图'),{definitive:true});
    input.images.forEach((image,index)=>{
      const match=/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(image);
      if (!match) throw Object.assign(new Error('参考图格式无效'),{definitive:true});
      body.append('image[]',new Blob([Buffer.from(match[2],'base64')],{type:match[1]}),`reference-${index}.${match[1].split('/')[1]}`);
    });
    let response;
    try {
      response = await request('https://api.openai.com/v1/images/edits',{method:'POST',headers:{Authorization:`Bearer ${process.env.OPENAI_API_KEY}`,...(process.env.OPENAI_PROJECT_ID ? {'OpenAI-Project':process.env.OPENAI_PROJECT_ID} : {})},body,signal:AbortSignal.timeout(600_000)});
    } catch { throw new Error('OpenAI连接中断，生成状态不明；不会自动重复付费请求'); }
    if (!response.ok) throw Object.assign(new Error(`OpenAI图片编辑失败 HTTP ${response.status}（请求编号 ${response.headers.get('x-request-id') || '未返回'}）`),{definitive:response.status>=400&&response.status<500&&response.status!==408});
    const payload=await response.json();
    if (!payload.data?.[0]?.b64_json) throw new Error('OpenAI未返回图片，生成状态需要人工核对');
    const saved={status:'succeeded',results:[{url:`openai-result:${id}`}],usage:{...payload.usage,providerRequestId:response.headers.get('x-request-id'),model:input.model,requestedSize:input.size,quality:input.quality,referenceCount:input.images.length},image:payload.data[0].b64_json};
    await mkdir(root(),{recursive:true});
    await writeFile(file+'.tmp',JSON.stringify(saved),{mode:0o600});
    await rename(file+'.tmp',file);
    return {id,...saved,image:undefined};
  },
  async query(id) {
    try { const {image,...result}=JSON.parse(await readFile(location(id),'utf8')); return result; }
    catch (error) { throw new Error('本地未找到已保存的OpenAI响应；同步请求无法按任务号重查，不会重新生成：'+safeProviderError(error.message)); }
  },
  async download(url) {
    if (!url?.startsWith('openai-result:')) throw new Error('OpenAI结果地址无效');
    const saved=JSON.parse(await readFile(location(url.slice(14)),'utf8'));
    return Buffer.from(saved.image,'base64');
  },
};
export function openAIOperationId(jobId,index) {
  return 'oa_'+createHash('sha256').update(`${jobId}:${index}`).digest('hex').slice(0,40);
}
