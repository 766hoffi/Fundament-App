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

// Limits are process-local. A shared, provider-side quota is still required
// for multiple serverless instances.
const MAX_SYMBOLS = 25, MAX_QUERY_LENGTH = 400, MAX_CONCURRENT = 4;
const MAX_CALLS_PER_MINUTE = 30, MAX_CALLS_PER_DAY = 120, MAX_REQUESTS_PER_MINUTE = 20;
const TTL = 60 * 60 * 1000;
const cache = new Map(), pending = new Map();
let calls = [], requests = [], active = 0;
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
  const result=[];
  for(let i=0;i<symbols.length;i+=MAX_CONCURRENT) result.push(...await Promise.all(symbols.slice(i,i+MAX_CONCURRENT).map(s=>quote(s,process.env.FMP_API_KEY))));
  const companies=result.filter(Boolean);
  if(!companies.length) {res.setHeader('Retry-After','60');return res.status(503).json({error:'Keine Daten verfügbar oder Kontingent erreicht'});}
  res.setHeader('Cache-Control',companies.length===symbols.length?'s-maxage=3600':'no-store');
  return res.status(200).json({updatedAt:new Date().toISOString(),companies,partial:companies.length!==symbols.length});
}
