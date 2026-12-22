import assert from 'node:assert/strict';
import handler from '../api/screener.js';
let provider=0,quota=0,decision=0;
process.env.FMP_API_KEY='OFFLINE_FIXTURE';
process.env.VERCEL='1';
delete process.env.FUNDAMENT_QUOTA_REST_URL;
delete process.env.FUNDAMENT_QUOTA_REST_TOKEN;
globalThis.fetch=async (url,options)=>{
 if(String(url).includes('.upstash.io')){quota++;assert.equal(options.method,'POST');assert.equal(JSON.parse(options.body)[0],'EVAL');return {ok:true,json:async()=>({result:decision})}}
 provider++;return {ok:true,json:async()=>[{peRatioTTM:10,priceToBookRatioTTM:2,debtEquityRatioTTM:1}]}
};
async function request(tickers){let response;const res={status(n){this.statusCode=n;return this},setHeader(){},json(x){response=x;return this}};await handler({method:'GET',query:{tickers}},res);return res.statusCode;}
assert.equal(await request('AAPL'),503);assert.equal(provider,0);
process.env.FUNDAMENT_QUOTA_REST_URL='https://fixture.upstash.io';
process.env.FUNDAMENT_QUOTA_REST_TOKEN='FIXTURE_ONLY';
assert.equal(await request('AAPL'),429);assert.equal(provider,0);assert.equal(quota,1);
decision=1;assert.equal(await request('AAPL'),200);assert.equal(provider,1);
decision=null;assert.equal(await request('MSFT'),503);assert.equal(provider,1);
process.env.FUNDAMENT_QUOTA_REST_URL='https://untrusted.invalid';assert.equal(await request('MSFT'),503);assert.equal(provider,1);
console.log('PASS shared budget fail-closed/offline allow/deny/invalid endpoint');
