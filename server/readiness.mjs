export function deploymentReadiness(env=process.env) {
  const checks=[];
  const add=(id,ok,label)=>checks.push({id,ok:Boolean(ok),label});
  add('production',env.NODE_ENV==='production','生产运行模式');
  add('auth-secret',env.AUTH_SECRET?.length>=32&&!/请改|change|development|example/i.test(env.AUTH_SECRET),'独立随机 AUTH_SECRET（至少32位）');
  add('admin',/^1[3-9]\d{9}$/.test(env.ADMIN_PHONE||'')&&env.ADMIN_PHONE!=='13800000000','负责人管理员号码');
  add('sms',['TENCENT_SECRET_ID','TENCENT_SECRET_KEY','TENCENT_SMS_SDK_APP_ID','TENCENT_SMS_SIGN_NAME','TENCENT_SMS_TEMPLATE_ID'].every(k=>env[k]),'真实短信五项配置');
  add('dev-code',!env.AUTH_DEV_CODE,'生产环境关闭固定测试验证码');
  add('https',/^https:\/\/[^/]+/.test(env.PUBLIC_ORIGIN||''),'HTTPS 正式站点 PUBLIC_ORIGIN');
  add('database',Boolean(env.DATABASE_URL),'生产 PostgreSQL 数据库');
  add('provider',['openai','grsai'].includes(env.GENERATION_PROVIDER)&&Boolean(env.GENERATION_PROVIDER==='openai'?env.OPENAI_API_KEY:env.GRSAI_API_KEY),'真实生图服务与服务端密钥');
  add('quota',Number(env.GENERATION_DAILY_IMAGE_LIMIT)>0,'每日付费生图调用次数上限');
  return {ready:checks.every(c=>c.ok),checks,externalChecks:['负责人确认域名、备案和部署地区要求','负责人确认模型可用地区及数据处理条款','模型控制台配置预算和用量提醒；网站次数限制不等于供应商金额硬上限','部署HTTPS反向代理、备份数据库及私有素材目录；充值与支付下一阶段实施']};
}
export function assertProductionReady(env=process.env) {
  if(env.NODE_ENV!=='production')return;
  const result=deploymentReadiness(env);
  if(!result.ready)throw new Error('生产配置未就绪：'+result.checks.filter(c=>!c.ok).map(c=>c.label).join('；'));
}
export function dailyImageLimit(env=process.env) {
  const value=Number(env.GENERATION_DAILY_IMAGE_LIMIT||0);
  return Number.isSafeInteger(value)&&value>0?value:0;
}
export async function generationUsage(db) {
  const count=Number((await db.query("SELECT COUNT(*)::int AS n FROM supplier_tasks WHERE submitted_at >= DATE_TRUNC('day',NOW() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'")).rows[0].n);
  const limit=dailyImageLimit();
  return {dayTimeZone:'Asia/Shanghai',submittedImages:count,limit:limit||null,warning:limit>0&&count>=Math.floor(limit*0.8)};
}
