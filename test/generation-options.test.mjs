import test from "node:test";
import assert from "node:assert/strict";
import { planImageDimensions } from "../server/dimensions.mjs";
import { generationOptions } from "../server/generation-options.mjs";
test('内测GPT模型白名单实际写入请求设置，关闭入口后后端也拒绝覆盖',()=>{
 const dimensions=planImageDimensions({targetWidth:2000,targetHeight:2000});
 const env={GENERATION_PROVIDER:'grsai',ENABLE_IMAGE_MODEL_COMPARISON:'true'};
 for(const model of ['gpt-image-2-vip','gpt-image-2.6-flare','gpt-image-2.6-sunburst'])assert.equal(generationOptions({testModel:model},dimensions,env).model,model);
 assert.throws(()=>generationOptions({testModel:'arbitrary'},dimensions,env),/不支持/);
 assert.throws(()=>generationOptions({testModel:'gpt-image-2.6-flare'},dimensions,{...env,ENABLE_IMAGE_MODEL_COMPARISON:'false'}),/已关闭/);
});
import { buildSlotPrompt } from "../server/prompt.mjs";

test("按目标比例生成横图，质量和画布被保留，高清需要支持通道", () => {
  const aplus = planImageDimensions({ packId: "aplus", targetWidth: 970, targetHeight: 600 });
  const settings = generationOptions({ quality: "medium", imageCount: 1 }, aplus, {});
  assert.ok(settings.width > settings.height);
  assert.equal(settings.quality, "medium");
  assert.equal(settings.model, "gpt-image-2.6-flare");
  const square = generationOptions({}, planImageDimensions({ targetWidth: 1024, targetHeight: 1024 }), {});
  assert.equal(square.model, "gpt-image-2.6-flare");
  assert.equal(square.size, "1024x1024");
  assert.throws(() => generationOptions({ quality: "invalid" }, aplus), /质量/);
});

test("白底主图、七张图位和A+提示词职责不同且跟随真实画布", () => {
  const base = { internalPrompt: "商品资料", targetWidth: 970, targetHeight: 600, apiWidth: 1024, apiHeight: 640 };
  const aplus = buildSlotPrompt({ ...base, packId: "aplus", index: 0, slot: "品牌横幅" });
  assert.match(aplus, /A\+ 品牌横幅/);
  assert.match(aplus, /1024×640/);
  assert.doesNotMatch(aplus, /一张1024×1024正方形/);
  const main = buildSlotPrompt({ ...base, packId: "main1", index: 0, slot: "合规白底主图" });
  assert.match(main, /禁止文字/);
  const seven = Array.from({ length: 7 }, (_, index) => buildSlotPrompt({ ...base, packId: "listing6", index, slot: `图${index + 1}` }));
  assert.equal(new Set(seven).size, 7);
  assert.match(seven[4], /不画尺寸线/);
});
