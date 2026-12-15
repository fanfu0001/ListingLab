import {createId} from './db.mjs';
import {clientError} from './errors.mjs';
export const RECHARGE_PACKS=[
 {id:'starter',yuan:19.9,credits:1990},
 {id:'regular',yuan:99,credits:10000},
 {id:'plus',yuan:299,credits:33000},
];
export const simulatedRechargeEnabled=()=>process.env.NODE_ENV!=='production'&&process.env.SIMULATED_RECHARGE!=='false';
export async function simulateRecharge(db,user,input) {
 if(!simulatedRechargeEnabled())throw clientError('当前环境不开放模拟充值',403);
 const pack=RECHARGE_PACKS.find(p=>p.id===input.packId);
 if(!pack)throw clientError('请选择有效充值套餐');
 if(typeof input.requestKey!=='string'||!/^[\w-]{16,100}$/.test(input.requestKey))throw clientError('缺少充值请求编号');
 return db.transaction(async tx=>{
   await tx.query('SELECT user_id FROM wallets WHERE user_id=$1 FOR UPDATE',[user.id]);
   const previous=(await tx.query('SELECT * FROM recharge_orders WHERE user_id=$1 AND request_key=$2',[user.id,input.requestKey])).rows[0];
   if(previous){if(previous.pack_id!==pack.id)throw clientError('重复充值编号对应的套餐不同');return {order:previous,replayed:true};}
   const id=createId('rch');
   const wallet=(await tx.query('UPDATE wallets SET balance=balance+$1,updated_at=NOW() WHERE user_id=$2 RETURNING balance',[pack.credits,user.id])).rows[0];
   if(!wallet)throw clientError('积分账户不存在');
   const order=(await tx.query("INSERT INTO recharge_orders(id,user_id,request_key,pack_id,yuan,credits,mode) VALUES($1,$2,$3,$4,$5,$6,'simulated') RETURNING *",[id,user.id,input.requestKey,pack.id,pack.yuan,pack.credits])).rows[0];
   await tx.query("INSERT INTO credit_ledger(id,user_id,type,amount,balance_after,title) VALUES($1,$2,'credit',$3,$4,$5)",[createId('led'),user.id,pack.credits,wallet.balance,`模拟充值 ¥${pack.yuan} / ${pack.credits}积分（未真实付款）`]);
   return {order,replayed:false};
 });
}
