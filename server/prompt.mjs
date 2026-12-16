import {buildHeroSlotPrompt} from "./prompts/v4.mjs";
import {buildPlannedSlotPrompt} from "./prompts/v3.mjs";
import { buildInternalPrompt as legacyInternal, buildSlotPrompt as legacySlot } from "./prompts/v1.mjs";
import { buildCommerceSlotPrompt } from "./prompts/v2.mjs";
export const LEGACY_PROMPT_VERSION="commerce-v1";
export const CURRENT_PROMPT_VERSION="commerce-v4";
export const PROMPT_VERSIONS={"commerce-v1":"原版 · 简洁商品展示","commerce-v2":"电商图文 · 逐图版面设计","commerce-v3":"逐图设计稿 · 用途内容排版","commerce-v4":"大幅主视觉 · 商业海报"};
export function resolvePromptVersion(value=process.env.IMAGE_PROMPT_VERSION||CURRENT_PROMPT_VERSION){
 if(!Object.hasOwn(PROMPT_VERSIONS,value))throw new Error("不支持的提示词版本："+value);
 return value;
}
export function buildInternalPrompt(input){return legacyInternal(input);}
export function buildSlotPrompt(input){
 const version=resolvePromptVersion(input.promptVersion||LEGACY_PROMPT_VERSION);
 return version===LEGACY_PROMPT_VERSION?legacySlot(input):version==="commerce-v2"?buildCommerceSlotPrompt(input):version==="commerce-v3"?buildPlannedSlotPrompt(input):buildHeroSlotPrompt(input);
}
