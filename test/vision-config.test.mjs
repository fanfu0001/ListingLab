import test from 'node:test';
import assert from 'node:assert/strict';
import { visionConfig } from '../server/vision-config.mjs';
test('独立视觉接口不混用生图密钥，兼容带v1地址及旧配置', () => {
  const env = { VISION_BASE_URL:'https://example.com/v1/', VISION_MODEL:'hy4', VISION_API_KEY:'vision-key', GRSAI_API_KEY:'image-key' };
  assert.deepEqual(visionConfig(env), {key:'vision-key',model:'hy4',configured:true,url:'https://example.com/v1/chat/completions'});
  assert.equal(visionConfig({...env,VISION_API_KEY:''}).configured,false);
  assert.equal(visionConfig({...env,VISION_API_KEY:''}).key,'');
  assert.equal(visionConfig({GRSAI_API_KEY:'old',GRSAI_VISION_MODEL:'vision'}).configured,true);
  assert.equal(visionConfig({...env,VISION_BASE_URL:'https://example.com'}).url,'https://example.com/v1/chat/completions');
});
