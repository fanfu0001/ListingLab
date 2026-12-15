import yazl from "yazl";
import path from "node:path";
import { access } from "node:fs/promises";
import { resultRoot } from "./generation-worker.mjs";
import { clientError } from "./errors.mjs";

export async function resultArchive(job, userId) {
  if (!["grsai", "openai"].includes(job.generationProvider) || !["completed", "failed"].includes(job.status) || !job.results.length) throw clientError("任务结束并有可下载图片后，才能打包下载");
  const files = (job.deliveryResults||job.results).map((result, index) => ({
    file: path.join(resultRoot, userId, result.sourceJobId||job.id, `${(result.sourceSlotIndex ?? result.slotIndex ?? index) + 1}.png`),
    name: `${String((result.slotIndex ?? index) + 1).padStart(2, "0")}-${String(result.slot).replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").slice(0, 60)}.png`
  }));
  for (const item of files) { try { await access(item.file); } catch { throw clientError("部分结果文件不存在，暂时无法打包", 404); } }
  const zip = new yazl.ZipFile();
  zip.on("error", (error) => zip.outputStream.destroy(error));
  for (const item of files) zip.addFile(item.file, item.name, { compress: false });
  zip.addBuffer(Buffer.from(JSON.stringify({ provider: job.generationProvider, productName: job.productName, status: job.status, requestedCount: job.imageCount, deliveredCount: job.results.length, settings: job.generationSettings, results: job.deliveryResults||job.results, acceptance: job.acceptance, costNote: "usage记录服务商返回数据，不代表最终账单；缺失费用不可按零计算。网站积分与服务商费用分别记账。" }, null, 2)), "generation-record.json");
  zip.end();
  return zip.outputStream;
}
