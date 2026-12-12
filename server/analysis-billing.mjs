import { createId } from './db.mjs';
import { clientError } from './errors.mjs';

export function analysisPrice() {
  const value = Number(process.env.MATERIAL_ANALYSIS_CREDITS ?? 10);
  return Number.isSafeInteger(value) && value > 0 ? value : 10;
}

async function refund(tx, row) {
  const wallet = (await tx.query('UPDATE wallets SET balance=balance+$1,updated_at=NOW() WHERE user_id=$2 RETURNING balance', [row.credits, row.user_id])).rows[0];
  await tx.query("UPDATE analysis_requests SET status='refunded' WHERE id=$1", [row.id]);
  await tx.query("INSERT INTO credit_ledger (id,user_id,type,amount,balance_after,title) VALUES ($1,$2,'refund',$3,$4,'素材分析未完成，退回积分')", [createId('led'), row.user_id, row.credits, wallet.balance]);
}

export async function recoverAnalysisCharges(db, userId) {
  await db.transaction(async tx => {
    // Serializes wallet writes with generation reservations and analysis settlement.
    await tx.query('SELECT user_id FROM wallets WHERE user_id=$1 FOR UPDATE', [userId]);
    const rows = (await tx.query("SELECT * FROM analysis_requests WHERE user_id=$1 AND status='running' AND created_at<NOW()-INTERVAL '6 minutes' FOR UPDATE", [userId])).rows;
    for (const row of rows) await refund(tx, row);
  });
}

export async function paidAnalysis(db, user, input, action) {
  const credits = analysisPrice();
  if (input.confirmedCredits !== credits) throw clientError(`素材分析费用为 ${credits} 积分，请确认后再分析`);
  if (typeof input.requestId !== 'string' || !/^[\w-]{16,100}$/.test(input.requestId)) throw clientError('缺少有效分析请求编号');
  await recoverAnalysisCharges(db, user.id);
  const id = `${user.id}:${input.requestId}`;
  const cached = await db.transaction(async tx => {
    const wallet = (await tx.query('SELECT balance,frozen FROM wallets WHERE user_id=$1 FOR UPDATE', [user.id])).rows[0];
    const previous = (await tx.query('SELECT * FROM analysis_requests WHERE id=$1', [id])).rows[0];
    if (previous?.status === 'completed') return previous.result;
    if (previous) throw clientError(previous.status === 'running' ? '该分析仍在处理中，请勿重复提交' : '上次分析已退回积分，请重新发起分析');
    if (!wallet || Number(wallet.balance)-Number(wallet.frozen)<credits) throw clientError('积分不足，无法分析素材');
    await tx.query('UPDATE wallets SET balance=balance-$1,updated_at=NOW() WHERE user_id=$2', [credits,user.id]);
    await tx.query("INSERT INTO analysis_requests (id,user_id,credits,status) VALUES ($1,$2,$3,'running')", [id,user.id,credits]);
    await tx.query("INSERT INTO credit_ledger (id,user_id,type,amount,balance_after,title) VALUES ($1,$2,'debit',$3,$4,'素材分析')", [createId('led'),user.id,-credits,Number(wallet.balance)-credits]);
    return null;
  });
  if (cached) return cached;
  try {
    const result = await action();
    return await db.transaction(async tx => {
      await tx.query('SELECT user_id FROM wallets WHERE user_id=$1 FOR UPDATE', [user.id]);
      const row = (await tx.query('SELECT * FROM analysis_requests WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if (row.status !== 'running') throw clientError('分析已超时并退回积分，请重新分析');
      const billed = {...result, billing: {credits}};
      await tx.query("UPDATE analysis_requests SET status='completed',result=$2::jsonb WHERE id=$1",[id,JSON.stringify(billed)]);
      return billed;
    });
  } catch (error) {
    await db.transaction(async tx => {
      await tx.query('SELECT user_id FROM wallets WHERE user_id=$1 FOR UPDATE',[user.id]);
      const row = (await tx.query('SELECT * FROM analysis_requests WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if (row?.status === 'running') await refund(tx,row);
    });
    throw error;
  }
}
