export const CREDITS_PER_YUAN = 100;
export function retailPrice(settings, count) {
  const premium = settings.width !== 1024 || settings.height !== 1024 || settings.quality !== 'low' || /vip|sunburst|flare/i.test(settings.model);
  const unitCredits = premium ? 80 : 30;
  const total = unitCredits * count;
  return {unitCredits,total,retailYuan:total/CREDITS_PER_YUAN,priceTier:premium?'高清图':'基础图',pricingVersion:'retail-2026-12-15'};
}
