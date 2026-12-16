import test from 'node:test';
import assert from 'node:assert/strict';
import {quote} from '../server/store.mjs';
import {RECHARGE_PACKS} from '../server/recharge.mjs';
test('零售报价按实际档位收费，七图与单张重做同价，尺寸质量不重复加价',()=>{
 // Exercise the retained basic tariff explicitly; the site default now uses Flare.
 process.env.GRSAI_IMAGE_MODEL='gpt-image-2';
 const base={packId:'listing6',targetWidth:1024,targetHeight:1024,quality:'low',imageCount:1};
 assert.equal(quote(base).total,30);
 assert.equal(quote({...base,imageCount:7}).total,210);
 assert.equal(quote({...base,targetWidth:2000,targetHeight:2000}).total,80);
 assert.equal(quote({...base,targetWidth:2000,targetHeight:2000,imageCount:7}).total,560);
 assert.equal(quote({...base,quality:'high'}).total,80);
 assert.equal(quote({...base,imageCount:30}).total,900);
 assert.deepEqual(RECHARGE_PACKS.map(p=>[p.yuan,p.credits]),[[19.9,1990],[99,10000],[299,33000]]);
});
