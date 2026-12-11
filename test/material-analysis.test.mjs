import test from "node:test";
import assert from "node:assert/strict";
import { validateMaterialPlan } from "../server/material-analysis.mjs";
function sample() {
  return { productName: "拉手", sameProduct: true, images: [{ index: 0, type: "white", usableAppearance: true, description: "清晰外观" }], facts: [{ kind: "appearance", text: "黑色外观", sources: [0] }], questions: [], slots: [{ type: "main", title: "白底主图", direction: "展示完整外观", sources: [0] }] };
}
test("白底素材仅规划有证据的图位，不硬凑七张", () => {
  const raw = sample();
  raw.slots.push({ type: "dimensions", title: "尺寸图", direction: "标尺寸", sources: [0] }, { type: "scene", title: "场景", direction: "安装图", sources: [0] });
  const plan = validateMaterialPlan(raw, 1);
  assert.equal(plan.ready, true);
  assert.deepEqual(plan.slots.map((s) => s.type), ["main"]);
});
test("混杂商品、外观不足和未确认问题阻止生成", () => {
  const raw = sample(); raw.sameProduct = false; raw.images[0].usableAppearance = false;
  raw.questions = ["请确认单位"];
  const plan = validateMaterialPlan(raw, 1);
  assert.equal(plan.ready, false);
  assert.equal(plan.questions.length, 3);
});
test("无效来源和缺失分析结果不接受，用户资料必须真实存在", () => {
  const raw = sample(); raw.facts[0].sources = [5];
  assert.throws(() => validateMaterialPlan(raw, 1), /来源/);
  raw.facts[0].fromUser = true;
  assert.throws(() => validateMaterialPlan(raw, 1), /来源/);
  assert.equal(validateMaterialPlan(raw, 1, "商品外观为黑色").facts[0].fromUser, true);
  assert.throws(() => validateMaterialPlan({}, 1), /不完整/);
});
test("按顾客选择保留七张，普通缺失仅提示，支持多个不同细节图", () => {
  const raw=sample();raw.questions=['没有尺寸资料'];raw.blockingQuestions=[];raw.warnings=['没有尺寸，不生成尺寸图'];
  raw.slots.push({type:'detail',title:'左端细节',direction:'放大左端',sources:[0]},{type:'detail',title:'右端细节',direction:'放大右端',sources:[0]});
  raw.suggestions=[{field:'category',value:'箱包配件',sources:[0]},{field:'dimensions',value:'10cm',sources:[0]},{field:'material',value:'钢',sources:[0]}];
  const plan=validateMaterialPlan(raw,1,'',{targetCount:7,packId:'listing6'});
  assert.equal(plan.slots.length,7);assert.equal(plan.ready,true);
  assert.equal(plan.slots[1].title,'左端细节');assert.equal(plan.slots[2].title,'右端细节');
  assert.deepEqual(plan.suggestions,[{field:'category',value:'箱包配件',sources:[0]}]);
  raw.blockingQuestions=['请选择销售颜色'];
  assert.equal(validateMaterialPlan(raw,1,'',{targetCount:7,packId:'listing6'}).ready,false);
});
