export async function finalizeImageBuffer(buffer, dimensionPlan, outputFormat = "png") {
  if (!dimensionPlan?.requiresPostProcessing) return buffer;
  const { default: sharp } = await import("sharp");
  const pipeline = sharp(buffer).resize(dimensionPlan.targetWidth, dimensionPlan.targetHeight, {
    fit: "cover",
    position: "centre"
  });
  if (outputFormat === "jpeg") return pipeline.jpeg({ quality: 92 }).toBuffer();
  if (outputFormat === "webp") return pipeline.webp({ quality: 92 }).toBuffer();
  return pipeline.png().toBuffer();
}
