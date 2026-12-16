import {clientError} from "./errors.mjs";
const listing=[
 ["合规白底主图","展示实际售卖商品的完整外观与数量，颜色选项不得误当套装。","纯白背景、商品完整居中，无新增文案与道具。"],
 ["商品外观展示图","展示商品整体造型、颜色与可见设计特点。","大幅主视觉搭配简短标题和有依据的外观说明，与白底主图区分。"],
 ["商品尺寸与比例图","使用已确认尺寸和单位；缺少数据时仅展示轮廓与相对比例，不画猜测数值。","商品侧视或整体配规格栏；无尺寸时改为整体与局部对照。"],
 ["商品结构细节图","展示参考图可确认的连接、接口、纹理等细节，不虚构隐藏结构。","整体图加2至3处互补特写，以细引线连接短说明。"],
 ["商品使用场景图","依据明确用途展示真实使用关系；用途不明时改为中性展示。","场景主视觉配一块轻量说明区，商品清晰可辨。"],
 ["商品核心卖点图","从已确认卖点中突出一个主题，只用用户资料和可见事实。","主标题、商品主视觉和2至3条有依据的说明分区排列，不凑字数。"],
 ["商品选项与部件总览图","只展示已确认选项或部件；没有实证不做更换前后或优劣对比，不编包装清单。","整体与部件卡片形成信息收尾，选项与实际销售数量清楚区分。"]
];
const aplus=[
 ["品牌横幅","展示商品主题；品牌仅用用户提供内容。","横向英雄构图，一侧商品一侧主题文案。"],
 ["核心价值模块","突出已确认核心卖点。","横向双栏，主视觉与卖点说明。"],
 ["功能细节模块","呈现可确认结构和已证实功能。","横向多栏细节卡片，说明紧邻对应部位。"],
 ["使用场景模块","展示有依据的使用环境与关系。","宽幅场景和轻量文字面板。"],
 ["规格与部件模块","仅列已确认规格，未知项改为可见细节。","规格栏与商品图对应，无依据不比较竞品。"]
];
const clean=(v,n)=>String(v||"").replace(/\s+/g," ").trim().slice(0,n);
export function buildSlotBlueprints(packId,count,edits){
 if(edits!==undefined&&(!Array.isArray(edits)||edits.length!==count))throw clientError("图片规划数量必须与生成张数一致");
 const templates=packId==="aplus"?aplus:packId==="main1"?[listing[0]]:listing;
 return Array.from({length:count},(_,i)=>{
 const defaults=templates[i]||["补充商品展示图 "+(i+1),"展示有依据且不重复的商品信息。","选择与其他图位互补的构图。"];
 const e=edits?.[i]||{};
 return {title:clean(e.title,60)||defaults[0],content:clean(e.content,800)||defaults[1],layout:clean(e.layout,800)||defaults[2],role:(packId==="main1"||packId==="listing6"&&i===0)?"main":"secondary"};
 });
}
export function resultFilename(job,result,index){
 const safe=v=>String(v||"").replace(/[<>:"/\\|?*\x00-\x1f]/g,"-").trim().slice(0,70);
 return [safe(job.productName)||"商品",String((result?.slotIndex??index)+1).padStart(2,"0"),safe(result?.slot)||"商品图"].join("-")+".png";
}
