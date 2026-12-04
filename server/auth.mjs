import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";
import { createId, getWelcomeCredits, writeAudit } from "./db.mjs";
import { sendVerificationSms, smsConfigured } from "./sms.mjs";
import { clientError } from "./errors.mjs";

const scrypt = promisify(scryptCallback);
const SESSION_COOKIE = "listinglab_session";
const PHONE_PATTERN = /^1[3-9]\d{9}$/;

function authSecret() {
  return process.env.AUTH_SECRET || "listinglab-local-development-secret-change-before-production";
}

export function normalizePhone(value) {
  const phone = String(value || "").replace(/\s+/g, "");
  if (!PHONE_PATTERN.test(phone)) throw clientError("请输入正确的中国大陆手机号");
  return phone;
}

export function maskPhone(phone) {
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function digestCode(phone, purpose, code) {
  return createHmac("sha256", authSecret()).update(`${phone}:${purpose}:${code}`).digest("hex");
}

export async function hashPassword(password) {
  const value = String(password || "");
  if (value.length < 8 || value.length > 128) throw clientError("密码需要8到128个字符");
  const salt = randomBytes(16);
  const derived = await scrypt(value, salt, 64, { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$16384$8$1$${salt.toString("base64")}$${Buffer.from(derived).toString("base64")}`;
}

export async function verifyPassword(password, encoded) {
  if (!encoded) return false;
  const [algorithm, n, r, p, saltValue, hashValue] = String(encoded).split("$");
  if (algorithm !== "scrypt" || !saltValue || !hashValue) return false;
  const expected = Buffer.from(hashValue, "base64");
  const derived = await scrypt(String(password || ""), Buffer.from(saltValue, "base64"), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024
  });
  const actual = Buffer.from(derived);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function issueVerificationCode(db, input) {
  const phone = normalizePhone(input.phone);
  const purpose = input.purpose === "register" ? "register" : "login";
  const user = await db.query("SELECT id FROM users WHERE phone = $1", [phone]);
  if (purpose === "register" && user.rows.length) throw clientError("该手机号已经注册，请直接登录");
  if (purpose === "login" && !user.rows.length) throw clientError("该手机号尚未注册");

  const recent = await db.query(
    `SELECT created_at FROM verification_codes
     WHERE phone = $1 AND purpose = $2 AND created_at > NOW() - INTERVAL '60 seconds'
     ORDER BY created_at DESC LIMIT 1`,
    [phone, purpose]
  );
  if (recent.rows.length) throw clientError("验证码发送过于频繁，请稍后再试", 429);

  const hourly = await db.query(
    `SELECT COUNT(*)::int AS count FROM verification_codes
     WHERE phone = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
    [phone]
  );
  if (Number(hourly.rows[0]?.count || 0) >= 8) throw clientError("该手机号验证码请求次数过多，请一小时后再试", 429);

  const isProduction = process.env.NODE_ENV === "production";
  const realDelivery = smsConfigured();
  const code = (isProduction || realDelivery) ? String(randomInt(100_000, 1_000_000)) : String(process.env.AUTH_DEV_CODE || "123456");
  const codeId = createId("otp");
  await db.query(
    `INSERT INTO verification_codes (id, phone, purpose, code_hash, expires_at)
     VALUES ($1, $2, $3, $4, NOW() + INTERVAL '5 minutes')`,
    [codeId, phone, purpose, digestCode(phone, purpose, code)]
  );

  try {
    await sendVerificationSms(phone, code);
  } catch (error) {
    await db.query("DELETE FROM verification_codes WHERE id = $1", [codeId]);
    throw error;
  }

  return {
    ok: true,
    message: realDelivery ? "验证码已发送" : "测试验证码已生成",
    expiresInSeconds: 300,
    ...(realDelivery || isProduction ? {} : { devCode: code })
  };
}

export async function consumeVerificationCode(db, { phone: rawPhone, purpose, code }) {
  const phone = normalizePhone(rawPhone);
  const result = await db.query(
    `SELECT id, code_hash, attempts, expires_at FROM verification_codes
     WHERE phone = $1 AND purpose = $2 AND consumed_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [phone, purpose]
  );
  const row = result.rows[0];
  if (!row || new Date(row.expires_at).getTime() < Date.now()) throw clientError("验证码已过期，请重新获取");
  if (Number(row.attempts) >= 5) throw clientError("验证码错误次数过多，请重新获取", 429);

  const expected = Buffer.from(row.code_hash, "hex");
  const actual = Buffer.from(digestCode(phone, purpose, String(code || "")), "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    await db.query("UPDATE verification_codes SET attempts = attempts + 1 WHERE id = $1", [row.id]);
    throw clientError("验证码不正确");
  }
  await db.query("UPDATE verification_codes SET consumed_at = NOW() WHERE id = $1", [row.id]);
  return phone;
}

function publicUser(row) {
  return {
    id: row.id,
    name: row.display_name,
    phone: maskPhone(row.phone),
    role: row.role,
    status: row.status
  };
}

export async function registerUser(db, input) {
  if (!input.acceptedTerms || !input.acceptedPrivacy) throw clientError("请先同意用户协议和隐私政策");
  const phone = await consumeVerificationCode(db, { phone: input.phone, purpose: "register", code: input.code });
  const name = String(input.displayName || "").trim().slice(0, 40) || `用户${phone.slice(-4)}`;
  const passwordHash = input.password ? await hashPassword(input.password) : null;
  const userId = createId("usr");
  const welcomeCredits = getWelcomeCredits();

  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO users
       (id, phone, display_name, password_hash, role, terms_accepted_at, privacy_accepted_at)
       VALUES ($1, $2, $3, $4, 'user', NOW(), NOW())`,
      [userId, phone, name, passwordHash]
    );
    await tx.query("INSERT INTO wallets (user_id, balance) VALUES ($1, $2)", [userId, welcomeCredits]);
    if (welcomeCredits > 0) {
      await tx.query(
        `INSERT INTO credit_ledger (id, user_id, type, amount, balance_after, title)
         VALUES ($1, $2, 'credit', $3, $3, '新用户测试积分')`,
        [createId("led"), userId, welcomeCredits]
      );
    }
  });
  await writeAudit(db, { actorUserId: userId, action: "user.register", targetType: "user", targetId: userId });
  const user = await db.query("SELECT * FROM users WHERE id = $1", [userId]);
  return publicUser(user.rows[0]);
}

export async function loginWithCode(db, input) {
  const phone = await consumeVerificationCode(db, { phone: input.phone, purpose: "login", code: input.code });
  const result = await db.query("SELECT * FROM users WHERE phone = $1", [phone]);
  const user = result.rows[0];
  if (!user || user.status !== "active") throw clientError("账号不可用，请联系管理员", 403);
  await writeAudit(db, { actorUserId: user.id, action: "user.login.code", targetType: "user", targetId: user.id });
  return publicUser(user);
}

export async function loginWithPassword(db, input) {
  const phone = normalizePhone(input.phone);
  const result = await db.query("SELECT * FROM users WHERE phone = $1", [phone]);
  const user = result.rows[0];
  if (!user || user.status !== "active" || !await verifyPassword(input.password, user.password_hash)) {
    throw clientError("手机号或密码不正确", 401);
  }
  await writeAudit(db, { actorUserId: user.id, action: "user.login.password", targetType: "user", targetId: user.id });
  return publicUser(user);
}

export async function createSession(db, userId) {
  const token = randomBytes(32).toString("base64url");
  const csrfToken = randomBytes(24).toString("base64url");
  const sessionId = createId("ses");
  const days = Number.parseInt(process.env.SESSION_DAYS || "7", 10);
  const expiresAt = new Date(Date.now() + days * 86_400_000);
  await db.query(
    `INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [sessionId, userId, digest(token), csrfToken, expiresAt.toISOString()]
  );
  return { sessionId, token, csrfToken, expiresAt };
}

export function setSessionCookie(reply, session) {
  reply.setCookie(SESSION_COOKIE, session.token, {
    path: "/",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    expires: session.expiresAt
  });
}

export function clearSessionCookie(reply) {
  reply.clearCookie(SESSION_COOKIE, { path: "/", sameSite: "lax" });
}

export async function resolveSession(db, request) {
  const token = request.cookies?.[SESSION_COOKIE];
  if (!token) return null;
  const result = await db.query(
    `SELECT s.id AS session_id, s.csrf_token, s.expires_at,
            u.id, u.phone, u.display_name, u.role, u.status
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.status = 'active'`,
    [digest(token)]
  );
  const row = result.rows[0];
  if (!row) return null;
  await db.query("UPDATE sessions SET last_seen_at = NOW() WHERE id = $1", [row.session_id]);
  return {
    sessionId: row.session_id,
    csrfToken: row.csrf_token,
    expiresAt: row.expires_at,
    user: publicUser(row)
  };
}

export async function destroySession(db, sessionId, userId) {
  if (sessionId) await db.query("DELETE FROM sessions WHERE id = $1", [sessionId]);
  if (userId) await writeAudit(db, { actorUserId: userId, action: "user.logout", targetType: "session", targetId: sessionId });
}

export function assertCsrf(request) {
  const supplied = String(request.headers["x-csrf-token"] || "");
  const expected = String(request.auth?.csrfToken || "");
  const suppliedBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expected);
  if (!supplied || suppliedBuffer.length !== expectedBuffer.length || !timingSafeEqual(suppliedBuffer, expectedBuffer)) {
    const error = new Error("安全校验失败，请刷新页面后重试");
    error.statusCode = 403;
    throw error;
  }
}
