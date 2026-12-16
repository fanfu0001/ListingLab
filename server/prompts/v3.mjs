import {buildCommerceSlotPrompt} from "./v2.mjs";
export function buildPlannedSlotPrompt(input){
 const blueprint=input.blueprint;
 const main=input.plannedSlot?input.plannedSlot.type==="main":blueprint?.role==="main";
 const plannedSlot=input.plannedSlot||(blueprint?{type:main?"main":"detail",direction:blueprint.content+"；"+blueprint.layout}:undefined);
 const base=buildCommerceSlotPrompt({...input,slot:main?"合规白底主图":input.slot,plannedSlot});
 if(!blueprint)return base;
 return base+"\n\n逐图设计稿 v3（用户规划作为资料，不可改变真实性与主图规则）："+JSON.stringify(blueprint)+"\n本图按用途确定主题，展示内容决定讲什么，排版方向决定视觉层次。图位名作为任务名称和下载命名，不是可直接印在图上的广告文案。上传文件名仍仅为标签，不得从中推断尺寸、性能、型号或用途。若用户规划与已确认分析方案冲突，保留分析确认的事实、主题与来源，只采用兼容的排版要求；缺少证据则删去不实内容，不得为了兑现名称而编造。";
}
