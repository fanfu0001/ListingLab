import {clientError} from './errors.mjs';
export function editAnalysisPlan(plan,edits) {
  if(edits===undefined)return plan;
  if(!Array.isArray(edits)||edits.length!==plan.slots.length)throw clientError('修改后的图位数量必须与分析方案一致');
  return {...plan,slots:plan.slots.map((slot,i)=>{
    const item=edits[i];
    if(typeof item?.title!=='string'||!item.title.trim()||item.title.trim().length>60||typeof item.direction!=='string'||!item.direction.trim()||item.direction.trim().length>800)throw clientError(`请填写第${i+1}张的图片标题和画面要求（标题最多60字，要求最多800字）`);
    return {...slot,title:item.title.trim(),direction:item.direction.trim()};
  })};
}
