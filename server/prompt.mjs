import { buildInternalPrompt as legacyInternal, buildSlotPrompt as legacySlot } from "./prompts/v1.mjs";
import { buildCommerceSlotPrompt } from "./prompts/v2.mjs";
export const LEGACY_PROMPT_VERSION="commerce-v1";
export const CURRENT_PROMPT_VERSION="commerce-v2";
export const PROMPT_VERSIONS={"commerce-v1":"原版 · 简洁商品展示","commerce-v2":"电商图文 · 逐图版面设计"};
export function resolvePromptVersion(value=process.env.IMAGE_PROMPT_VERSION||CURRENT_PROMPT_VERSION){
 if(!Object.hasOwn(PROMPT_VERSIONS,value))throw new Error("不支持的提示词版本："+value);
 return value;
}
export function buildInternalPrompt(input){return legacyInternal(input);}
export function buildSlotPrompt(input){
 const version=resolvePromptVersion(input.promptVersion||LEGACY_PROMPT_VERSION);
 return version===LEGACY_PROMPT_VERSION?legacySlot(input):buildCommerceSlotPrompt(input);
}
