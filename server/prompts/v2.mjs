import { buildSlotPrompt as legacySlot } from "./v1.mjs";
const LAYOUTS=[
 "商品英雄构图：商品占约60%，标题和一句核心信息占其余区域，形成清晰视觉重心。",
 "左右双栏：左侧约60%为商品整体，右侧为标题、2至3项有依据的卖点与对应局部特写。",
 "结构标注：商品主体居中偏左，2至3个可见部位用细引线连接局部说明；标注不得遮挡商品。",
 "场景叙事：使用场景占约70%，其余为轻量信息面板；只有用途明确才展示实际使用，否则改为中性展示与细节卡片。",
 "规格与比例：已确认的尺寸与单位用清楚的规格表和对应标线表达；资料不足时改成整体和细节的双层构图，不标猜测尺寸。",
 "细节编辑版：一张主要特写搭配两张互补局部图，标题在上，短说明紧邻对应细节，避免重复同一视角。",
 "信息收尾：商品主视觉搭配已确认的选项或部件说明，按信息分区；颜色选项不等于套装，未知包装清单不得生成。"
];
export function buildCommerceSlotPrompt(input){
 // Inherit all evidence, identity, source and canvas safeguards from the frozen v1.
 const sections=legacySlot(input).split("\n\n").filter(p=>!p.startsWith("整套视觉规范："));
 const main=input.plannedSlot?input.plannedSlot.type==="main":input.packId==="main1"||String(input.slot).includes("白底");
 if(main)return [...sections,"电商图文 v2 / 主图例外：只做单张纯白无新增文字的真实商品主图；不加入标题、图标、卖点卡片、边框或装饰道具。"].join("\n\n");
 // Legacy per-slot directions remain evidence guards; their old copy ceiling is superseded here.
 const base=sections.join("\n\n").replaceAll("最多两个短注释","适量且有依据的短注释").replaceAll("短英文注释","精简的目标站点语言注释").replaceAll("可加一条简短英文外观描述","可加入有依据的外观文案").replaceAll("简短英文标题区","清晰的标题区");
 return [base,
 "电商图文 v2 / 设计目标：输出可直接上架的单张电商信息设计图，有明确主题、文字层级与版面结构。避免仅做商品居中加一行字，也避免堆满图标、重复徽章和无关文案。局部拼版属于本张设计，不是把整套成品拼成联系表。",
 "整套一致性：以白/浅灰、中性深灰文字和少量暖橙为基础，统一字体、色彩与摄影光；场景图可保留真实环境色。各图职能不同，使用不同构图，不能只更换标题。文字置于边缘内侧至少8%的安全区，小屏可读，主体不被遮挡。",
 "文案策略：先在内部确定本图唯一主题、主标题、可选副标题和2至3条证据充分的短说明，再按版面安排上图。资料充分才增加信息，不要求凑字数；信息不足用局部特写和空间层级补足设计，禁止编造性能、认证、比较优势、销量或参数。只绘制最终文案，不把设计说明、字段名或推理过程印在图上。",
 "语言规则：新增文案使用内部产品资料明确指定的目标站点语言（美国/英国英语、德国德语、法国法语、日本日语等），不得混杂语言；站点未指定时使用简短英语。商品本体真实标识保留。字形准确清晰，杜绝乱码。此规则替代旧图位描述中的固定英文要求。",
 "本图版面建议："+LAYOUTS[((input.index%LAYOUTS.length)+LAYOUTS.length)%LAYOUTS.length],
 input.plannedSlot?"已确认分析方案决定本图主题、事实、来源与重点；本版面建议仅补充信息层次，不得改变主题或套用不相关场景。方案里的未证实推测不得上图。":"按本图职能筛选有依据的商品信息，结构标注仅解释可见部位，规格只用已确认数值。",
 input.packId==="aplus"?"A+ 专项：按实际横幅比例安排横向层级与双栏/三栏模块；延续品牌视觉，未提供品牌不得编造，不加入价格促销、评论星级或无依据竞品比较。":"本图为商品副图：视觉表达和图文一起解释当前主题，不挤占商品展示。"
 ].join("\n\n");
}
