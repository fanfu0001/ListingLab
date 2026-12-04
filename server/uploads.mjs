import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { createId, writeAudit } from "./db.mjs";
import { clientError } from "./errors.mjs";

const serverDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.dirname(serverDir);
const allowedMimeTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
const formatToMime = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

function uploadRoot() {
  return path.resolve(process.env.UPLOAD_DIR || path.join(projectRoot, "data", "uploads"));
}

function cleanName(value) {
  return path.basename(String(value || "product-image")).replace(/[\u0000-\u001f]/g, "").slice(0, 180) || "product-image";
}

export async function saveUserUploads(db, user, request) {
  const saved = [];
  let totalBytes = 0;
  const userDir = path.join(uploadRoot(), user.id);
  await mkdir(userDir, { recursive: true });

  try {
    for await (const part of request.files()) {
      if (!allowedMimeTypes.has(part.mimetype)) throw clientError("只支持 JPG、PNG 和 WEBP 图片");
      const buffer = await part.toBuffer();
      totalBytes += buffer.length;
      if (totalBytes > 80 * 1024 * 1024) throw clientError("本次上传图片总大小不能超过80MB");
      const metadata = await sharp(buffer, { limitInputPixels: 100_000_000 }).metadata();
      if (!metadata.width || !metadata.height || !formatToMime[metadata.format]) throw clientError("图片格式无法识别");
      if (metadata.width < 100 || metadata.height < 100) throw clientError("图片尺寸至少需要100×100像素");
      if (metadata.width > 10_000 || metadata.height > 10_000) throw clientError("图片宽高不能超过10000像素");

      const uploadId = createId("upl");
      const extension = metadata.format === "jpeg" ? "jpg" : metadata.format;
      const storedName = `${uploadId}.${extension}`;
      const absolutePath = path.join(userDir, storedName);
      const relativePath = path.join(user.id, storedName);
      await writeFile(absolutePath, buffer, { flag: "wx" });
      const savedItem = {
        id: uploadId,
        name: cleanName(part.filename),
        mimeType: formatToMime[metadata.format],
        size: buffer.length,
        width: metadata.width,
        height: metadata.height,
        absolutePath
      };
      saved.push(savedItem);
      await db.query(
        `INSERT INTO uploads
         (id, user_id, original_name, storage_path, mime_type, size_bytes, width, height)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [uploadId, user.id, cleanName(part.filename), relativePath, formatToMime[metadata.format], buffer.length, metadata.width, metadata.height]
      );
    }
  } catch (error) {
    await Promise.all(saved.map((item) => rm(item.absolutePath, { force: true }).catch(() => {})));
    if (saved.length) {
      const placeholders = saved.map((_, index) => `$${index + 2}`).join(", ");
      await db.query(`DELETE FROM uploads WHERE user_id = $1 AND id IN (${placeholders})`, [user.id, ...saved.map((item) => item.id)]);
    }
    throw error;
  }

  if (!saved.length) throw clientError("请至少上传1张产品图或参考图");
  await writeAudit(db, {
    actorUserId: user.id,
    action: "upload.create",
    targetType: "upload",
    metadata: { count: saved.length, bytes: totalBytes }
  });
  return saved.map(({ absolutePath: _absolutePath, ...item }) => item);
}

export async function validateUserUploads(db, userId, rawIds, { required = false } = {}) {
  const ids = [...new Set((Array.isArray(rawIds) ? rawIds : []).map(String).filter(Boolean))];
  if(ids.length>10)throw clientError("参考素材最多10张，请先移除多余图片");
  if (required && !ids.length) throw clientError("一键生图请至少上传1张产品图或参考图");
  if (!ids.length) return [];
  const placeholders = ids.map((_, index) => `$${index + 2}`).join(", ");
  const result = await db.query(
    `SELECT * FROM uploads WHERE user_id = $1 AND id IN (${placeholders}) ORDER BY created_at`,
    [userId, ...ids]
  );
  if (result.rows.length !== ids.length) throw clientError("部分上传图片不存在或不属于当前账号");
  return result.rows;
}

export async function attachUploadsToProject(db, userId, projectId, uploadIds) {
  if (!uploadIds.length) return;
  const placeholders = uploadIds.map((_, index) => `$${index + 3}`).join(", ");
  await db.query(
    `UPDATE uploads SET project_id = $1 WHERE user_id = $2 AND id IN (${placeholders})`,
    [projectId, userId, ...uploadIds]
  );
}

export function resolveUploadPath(storagePath) {
  const root = uploadRoot();
  const resolved = path.resolve(root, storagePath);
  if (!resolved.startsWith(root + path.sep)) throw clientError("素材路径无效");
  return resolved;
}
