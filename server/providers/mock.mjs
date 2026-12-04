export function createMockResults({ jobId, slots, modelIds, productName, internalPrompt, dimensionPlan }) {
  if (!internalPrompt) throw new Error("内部提示词尚未生成");
  return modelIds.flatMap((modelId) =>
    slots.map((slot, slotIndex) => ({
      id: `${jobId}-${modelId}-${slotIndex + 1}`,
      modelId,
      slot,
      url: `/demo/result/${encodeURIComponent(jobId)}/${slotIndex + 1}.svg?model=${encodeURIComponent(modelId)}&product=${encodeURIComponent(productName)}&slot=${encodeURIComponent(slot)}&width=${dimensionPlan.targetWidth}&height=${dimensionPlan.targetHeight}`
    }))
  );
}
