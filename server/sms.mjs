import tencentcloud from "tencentcloud-sdk-nodejs";
import { clientError } from "./errors.mjs";

let smsClient;

export function smsConfigured() {
  return Boolean(
    process.env.TENCENT_SECRET_ID &&
    process.env.TENCENT_SECRET_KEY &&
    process.env.TENCENT_SMS_SDK_APP_ID &&
    process.env.TENCENT_SMS_SIGN_NAME &&
    process.env.TENCENT_SMS_TEMPLATE_ID
  );
}

function getClient() {
  if (!smsClient) {
    const SmsClient = tencentcloud.sms.v20210111.Client;
    smsClient = new SmsClient({
      credential: {
        secretId: process.env.TENCENT_SECRET_ID,
        secretKey: process.env.TENCENT_SECRET_KEY
      },
      region: process.env.TENCENT_SMS_REGION || "ap-guangzhou",
      profile: {
        httpProfile: { endpoint: "sms.tencentcloudapi.com", reqMethod: "POST", reqTimeout: 10 }
      }
    });
  }
  return smsClient;
}

export async function sendVerificationSms(phone, code) {
  if (!smsConfigured()) {
    if (process.env.NODE_ENV === "production") throw clientError("真实短信尚未配置，请联系管理员", 503);
    return { delivered: false, mode: "development" };
  }
  const response = await getClient().SendSms({
    PhoneNumberSet: [`+86${phone}`],
    SmsSdkAppId: process.env.TENCENT_SMS_SDK_APP_ID,
    SignName: process.env.TENCENT_SMS_SIGN_NAME,
    TemplateId: process.env.TENCENT_SMS_TEMPLATE_ID,
    TemplateParamSet: [String(code), "5"]
  });
  const status = response.SendStatusSet?.[0];
  if (!status || status.Code !== "Ok") {
    throw clientError(`验证码短信发送失败${status?.Message ? `：${status.Message}` : ""}`, 502);
  }
  return { delivered: true, mode: "tencent", serialNo: status.SerialNo || "" };
}
