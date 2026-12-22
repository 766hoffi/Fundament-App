import assert from 'node:assert/strict';
import handler from '../api/screener.js';
let calls=0,active=0,peak=0;
globalThis.fetch=async()=>{calls++;active++;peak=Math.max(peak,active); await new Promise(r=>setTimeout(r,5));active--;return {ok:true,json:async()=>[{peRatioTTM:10,priceToBookRatioTTM:2,debtEquityRatioTTM:1}]}};
process.env.FMP_API_KEY='OFFLINE_FIXTURE';
async function req(tickers,method='GET'){let response;const res={status(n){this.statusCode=n;return this},setHeader(){},json(x){response=x;return this}};await handler({method,query:{tickers}},res);return [res.statusCode,response]}
assert.equal((await req(Array.from({length:35},(_,i)=>'TEST'+i).join(',')))[0],400);
assert.equal((await req('../notvalid'))[0],400);
assert.equal((await req('AAPL','POST'))[0],405);
assert.equal(calls,0);
assert.equal((await req('AAPL,AAPL,MSFT,NVDA,AMD,GOOG,TSLA'))[0],200);
assert.equal(calls,6);assert.ok(peak<=4);
await req('AAPL,MSFT');assert.equal(calls,6);
for(let i=0;i<30;i++)await req('AAPL');
assert.equal((await req('AAPL'))[0],429);
console.log('PASS batch length, format, method, deduplication, concurrency, cache, rate limit');
