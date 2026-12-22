import { randomUUID } from 'node:crypto';
// Diese Funktion läuft auf dem Server (nicht im Browser des Nutzers).
// Der API-Key bleibt dadurch geheim - niemand kann ihn im Quelltext sehen.

// Eine Startauswahl an Tickern aus verschiedenen Weltregionen.
// Kann beliebig erweitert werden (jeder gültige Ticker eines
// von Financial Modeling Prep unterstützten Börsenplatzes funktioniert).
const DEFAULT_TICKERS = {
  "AAPL": "Apple",
  "MSFT": "Microsoft",
  "GOOGL": "Alphabet",
  "AMZN": "Amazon",
  "NVDA": "NVIDIA",
  "SAP.DE": "SAP",
  "SIE.DE": "Siemens",
  "ALV.DE": "Allianz",
  "BAS.DE": "BASF",
  "BMW.DE": "BMW",
  "MC.PA": "LVMH",
  "OR.PA": "L'Oréal",
  "TTE.PA": "TotalEnergies",
  "NESN.SW": "Nestlé",
  "NOVN.SW": "Novartis",
  "ROG.SW": "Roche",
  "7203.T": "Toyota",
  "6758.T": "Sony",
  "9984.T": "SoftBank Group",
  "0700.HK": "Tencent",
  "9988.HK": "Alibaba",
  "RY.TO": "Royal Bank of Canada",
  "SHOP.TO": "Shopify",
  "BHP.AX": "BHP Group",
  "CBA.AX": "Commonwealth Bank"
};

// Process-local bounds supplement the shared provider-call budget below.
const MAX_SYMBOLS = 25, MAX_QUERY_LENGTH = 400, MAX_CONCURRENT = 4;
const MAX_CALLS_PER_MINUTE = 30, MAX_CALLS_PER_DAY = 120, MAX_REQUESTS_PER_MINUTE = 20;
const TTL = 60 * 60 * 1000;
const cache = new Map(), pending = new Map();
let calls = [], requests = [], active = 0;
// Shared, atomic sliding-window budget for serverless deployments. No
// third-party calls when configuration is absent; fail closed in hosted mode.
const quotaLua = `
local now=tonumber(ARGV[1])
local count=tonumber(ARGV[2])
local nonce=ARGV[3]
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now-86400000)
redis.call('ZREMRANGEBYSCORE',KEYS[2],'-inf',now-60000)
if redis.call('ZCARD',KEYS[1])+count>120 or redis.call('ZCOUNT',KEYS[1],now-60000,'+inf')+count>30 or redis.call('ZCARD',KEYS[2])>=20 then return 0 end
for i=1,count do redis.call('ZADD',KEYS[1],now,nonce..':'..i) end
redis.call('ZADD',KEYS[2],now,nonce)
redis.call('PEXPIRE',KEYS[1],86401000)
redis.call('PEXPIRE',KEYS[2],61000)
return 1
`;
async function reserveSharedBudget(count) {
  const host=process.env.FUNDAMENT_QUOTA_REST_URL, token=process.env.FUNDAMENT_QUOTA_REST_TOKEN;
  const hosted=process.env.VERCEL==='1'||process.env.NODE_ENV==='production';
  if(!host||!token)return hosted||host||token ? 'unavailable':'allowed';
  try {
    const url=new URL(host);
    if(url.protocol!=='https:'||!url.hostname.endsWith('.upstash.io')||url.username||url.password||url.port||url.pathname!=='/'||url.search||url.hash)return 'unavailable';
    const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(2500),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(['EVAL',quotaLua,'2','fundament:quota:v1:calls','fundament:quota:v1:requests',String(Date.now()),String(count),randomUUID()])});
    if(!response.ok)return 'unavailable';
    const data=await response.json();
    return data.result===1?'allowed':data.result===0?'limited':'unavailable';
  }catch{return 'unavailable';}
}
const tickerPattern = /^[A-Z0-9][A-Z0-9.-]{0,14}$/;
function parseTickers(input) {
  if (input === undefined) return Object.keys(DEFAULT_TICKERS);
  if (typeof input !== 'string' || input.length > MAX_QUERY_LENGTH) throw Error('Ungültige Tickerliste');
  const list = input.split(',').map(s => s.trim().toUpperCase());
  if (!list.length || list.length > MAX_SYMBOLS || list.some(s => !tickerPattern.test(s))) throw Error('Ungültige Tickerliste');
  return [...new Set(list)];
}
async function quote(symbol, apiKey) {
  const now=Date.now(), hit=cache.get(symbol);
  if (hit && now-hit.time<TTL) return hit.value;
  if (pending.has(symbol)) return pending.get(symbol);
  if (active >= MAX_CONCURRENT || calls.length >= MAX_CALLS_PER_DAY || calls.filter(ts=>now-ts<60000).length >= MAX_CALLS_PER_MINUTE) return null;
  active++; calls.push(now);
  const task=(async()=>{
    try {
      const url = new URL('https://financialmodelingprep.com/api/v3/ratios-ttm/'+encodeURIComponent(symbol));
      url.searchParams.set('apikey',apiKey);
      const response=await fetch(url,{signal:AbortSignal.timeout(6000),redirect:'error'});
      if (!response.ok) return null;
      const d=(await response.json())?.[0];
      if (!d || ![d.peRatioTTM,d.priceToBookRatioTTM,d.debtEquityRatioTTM].every(Number.isFinite)) return null;
      const value={symbol,name:Object.hasOwn(DEFAULT_TICKERS,symbol)?DEFAULT_TICKERS[symbol]:symbol,pe:d.peRatioTTM,pb:d.priceToBookRatioTTM,de:d.debtEquityRatioTTM};
      cache.set(symbol,{time:Date.now(),value});
      if(cache.size>256) cache.delete(cache.keys().next().value);
      return value;
    } catch { return null; }
    finally { active--; }
  })();
  pending.set(symbol,task);
  try { return await task; } finally { pending.delete(symbol); }
}
export default async function handler(req,res) {
  res.setHeader('X-Content-Type-Options','nosniff');
  if(req.method!=='GET') {res.setHeader('Allow','GET');return res.status(405).json({error:'Nur GET erlaubt'});}
  let symbols;
  try { symbols=parseTickers(req.query?.tickers); }
  catch {return res.status(400).json({error:'Maximal 25 gültige Ticker'});}
  if(!process.env.FMP_API_KEY) return res.status(503).json({error:'Datenanbieter nicht verfügbar'});
  const now=Date.now();
  requests=requests.filter(ts=>now-ts<60000);
  calls=calls.filter(ts=>now-ts<86400000);
  if(requests.length>=MAX_REQUESTS_PER_MINUTE) {res.setHeader('Retry-After','60');return res.status(429).json({error:'Anfragelimit erreicht'});}
  requests.push(now);
  // Reserve the maximum number of potential new provider calls before any
  // outbound request. Races may consume extra quota but cannot exceed it.
  const possible=symbols.length;
  const budget=await reserveSharedBudget(possible);
  if(budget!=='allowed'){res.setHeader('Retry-After','60');return res.status(budget==='limited'?429:503).json({error:budget==='limited'?'Gemeinsames Kontingent erreicht':'Sicherheitskontingent nicht verfügbar'});}
  const result=[];
  for(let i=0;i<symbols.length;i+=MAX_CONCURRENT) result.push(...await Promise.all(symbols.slice(i,i+MAX_CONCURRENT).map(s=>quote(s,process.env.FMP_API_KEY))));
  const companies=result.filter(Boolean);
  if(!companies.length) {res.setHeader('Retry-After','60');return res.status(503).json({error:'Keine Daten verfügbar oder Kontingent erreicht'});}
  res.setHeader('Cache-Control',companies.length===symbols.length?'s-maxage=3600':'no-store');
  return res.status(200).json({updatedAt:new Date().toISOString(),companies,partial:companies.length!==symbols.length});
}
