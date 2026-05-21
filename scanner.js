#!/usr/bin/env node
'use strict';

const cron = require('node-cron');
const http = require('http');
const fs   = require('fs');

try { require('dotenv').config(); } catch(e) {}

let fetch;
try { fetch = require('node-fetch'); if (fetch.default) fetch = fetch.default; }
catch(e) { fetch = global.fetch; }

// \\u2500\\u2500\\u2500 LOGGING \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
const logLines = [];
function log(type, msg) {
  const time = new Date().toISOString();
  const icons = { ok:'✓', warn:'⚠', err:'✗', info:'·' };
  console.log(`[${time}] ${icons[type]||'·'} ${msg}`);
  logLines.push({ type, msg, time });
  if (logLines.length > 300) logLines.shift();
}

// \\u2500\\u2500\\u2500 ENV HELPER \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
function env(key) {
  return (process.env[key] || '').replace(/^["']|["']$/g, '').trim();
}

// \\u2500\\u2500\\u2500 CONFIG \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
let CONFIG = {
  anthropicKey:   env('ANTHROPIC_API_KEY'),
  pushoverUser:   env('PUSHOVER_USER_KEY'),
  pushoverToken:  env('PUSHOVER_APP_TOKEN'),
  polygonKey:     env('POLYGON_API_KEY'),
  tradierToken:   env('TRADIER_TOKEN') || env('TRADIER_API_TOKEN') || env('TRADIER_KEY'),
  gexAppUrl:      env('GEX_APP_URL') || 'https://gex-scanner-production.up.railway.app',
  alphaVantageKey: env('ALPHA_VANTAGE_KEY') || '6F7J0ED434LQW29R',
  alpacaKey:      env('APCA_API_KEY'),
  alpacaSecret:   env('APCA_API_SECRET'),
  watchlist:      env('WATCHLIST')
    ? env('WATCHLIST').split(',').map(t => t.trim().toUpperCase()).filter(Boolean)
    : ['AAPL','NVDA','TSLA','META','AMD','PLTR','MSTR','SPY'],
  alertThreshold: 80,
  bearAlertThreshold: 80,
  volThreshold:   '2',
  timeframe:      'daily',
  cronSchedule:   '*/20 14-21 * * 1-5',  // Every 20min 8am-3pm MST (market hours)
  marketWideUOA:  true,
  uoaMinScore:    85,
  // Value Entry Watch: { ticker, entryZoneLow, entryZoneHigh, notes }
  // Supports simple comma-separated format: VICR,RMBS,PLTR
  // or full JSON format: [{"ticker":"VICR","entryZoneLow":58,...}]
  entryWatchlist: env('ENTRY_WATCHLIST')
    ? (function() {
        const raw = env('ENTRY_WATCHLIST').trim();
        // JSON array format
        if (raw.startsWith('[')) {
          try { return JSON.parse(raw); } catch(e) {}
        }
        // Supports two formats:
        //   Simple:   AAPL,MSFT,NVDA
        //   Extended: AAPL:150:165:Great margins,MSFT:380:400:AI play
        return raw.split(',').map(function(t) {
          const parts = t.trim().split(':');
          const ticker = parts[0].trim().toUpperCase();
          if (!ticker) return null;
          const low   = parts.length >= 3 ? parseFloat(parts[1]) || 0 : 0;
          const high  = parts.length >= 3 ? parseFloat(parts[2]) || 0 : 0;
          const notes = parts.length >= 4 ? parts.slice(3).join(':').trim() : '';
          return { ticker, entryZoneLow: low, entryZoneHigh: high, notes };
        }).filter(function(e) { return e && e.ticker; });
      })()
    : [],
};

// Persistent volume paths -- survive redeployments
// Falls back to ./ if /data doesn't exist (local dev)
const DATA_DIR        = (function() {
  try { const d = '/data'; require('fs').mkdirSync(d, { recursive: true }); return d; } catch(e) { return '.'; }
})();
const SETTINGS_FILE   = DATA_DIR + '/settings.json';
const ENTRY_FILE      = DATA_DIR + '/entryResults.json';
const RESULTS_FILE    = DATA_DIR + '/lastResults.json';
const MORNING_CAP_LOG = DATA_DIR + '/morningCapLog.json';
try {
  if (fs.existsSync(SETTINGS_FILE)) {
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    CONFIG = {
      ...CONFIG,
      watchlist:      saved.watchlist      || CONFIG.watchlist,
      alertThreshold: saved.alertThreshold || CONFIG.alertThreshold,
      bearAlertThreshold: saved.bearAlertThreshold || CONFIG.bearAlertThreshold,
      volThreshold:   saved.volThreshold   || CONFIG.volThreshold,
      timeframe:      saved.timeframe      || CONFIG.timeframe,
      // Force reset saved cronSchedule if it runs outside market hours (e.g. old 24/7 schedule)
      cronSchedule: (function() {
        const s = saved.cronSchedule || CONFIG.cronSchedule;
        const badSchedules = ['0 * * * *', '*/30 * * * *', '0 13-23 * * 1-5', '*/30 13-23 * * 1-5', '0 15-20 * * 1-5', '*/30 15-20 * * 1-5', '0 14-19 * * 1-5'];
        if (badSchedules.indexOf(s) !== -1) {
          log('warn', 'Resetting stale cronSchedule from ' + s + ' to market hours default');
          return '*/20 14-21 * * 1-5';
        }
        return s;
      })(),
      marketWideUOA:  saved.marketWideUOA  !== undefined ? saved.marketWideUOA : CONFIG.marketWideUOA,
      uoaMinScore:    saved.uoaMinScore    || CONFIG.uoaMinScore,
      entryWatchlist: saved.entryWatchlist || CONFIG.entryWatchlist,
      alphaVantageKey: saved.alphaVantageKey || CONFIG.alphaVantageKey,
      _loadedEntryResults: saved.entryResults || [],
      _loadedScanSummary:  saved.lastScanSummary || null,
    };
  }
} catch(e) { log('warn', 'Could not load settings: ' + e.message); }

// Always override tradierToken from env -- never allow disk/settings to overwrite it
CONFIG.tradierToken = env('TRADIER_TOKEN') || env('TRADIER_API_TOKEN') || env('TRADIER_KEY');
log('info', 'Tradier token forced from env: ' + (CONFIG.tradierToken ? CONFIG.tradierToken.slice(0,8) + '...' : 'MISSING'));

function saveSettings() {
  try {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify({
      watchlist:      CONFIG.watchlist,
      alertThreshold: CONFIG.alertThreshold,
      bearAlertThreshold: CONFIG.bearAlertThreshold,
      volThreshold:   CONFIG.volThreshold,
      timeframe:      CONFIG.timeframe,
      cronSchedule:   CONFIG.cronSchedule,
      marketWideUOA:  CONFIG.marketWideUOA,
      uoaMinScore:    CONFIG.uoaMinScore,
      entryWatchlist: CONFIG.entryWatchlist,
      alphaVantageKey: CONFIG.alphaVantageKey,
      entryResults:   entryResults || [],
      lastScanSummary: lastScanSummary || null,
    }, null, 2));
    // Log current entry watchlist as JSON so it can be copied to Railway env var
    log('info', 'ENTRY_WATCHLIST (copy to Railway): ' + JSON.stringify(CONFIG.entryWatchlist));
  } catch(e) { log('warn', 'Could not save settings: ' + e.message); }
}

function saveEntryResults() {
  try {
    const today = new Date().toISOString().slice(0,10);
    entryLastScanDate = today;
    fs.writeFileSync(ENTRY_FILE, JSON.stringify({ scanDate: today, results: entryResults || [] }, null, 2));
    log('info', 'Entry results saved to disk: ' + (entryResults||[]).length + ' tickers');
  } catch(e) { log('warn', 'Could not save entryResults.json: ' + e.message); }
}

// \\u2500\\u2500\\u2500 STATE \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
let lastScan      = null;
let scanCount     = 0;
let lastResults = (function() {
  try {
    if (fs.existsSync(RESULTS_FILE)) {
      const d = JSON.parse(fs.readFileSync(RESULTS_FILE, 'utf8'));
      if (Array.isArray(d.results)) {
        // Delete and discard if ANY result has an error field
        const hasErrors = d.results.some(function(r) { return r.error; });
        if (hasErrors) {
          log('warn', 'Saved results contain errors -- deleting file, will rescan');
          try { fs.unlinkSync(RESULTS_FILE); } catch(de) {}
          return [];
        }
        log('info', 'Loaded ' + d.results.length + ' saved results from disk (scan: ' + (d.lastScan||'unknown') + ')');
        lastScan = d.lastScan || null;
        return d.results;
      }
    }
  } catch(e) {
    log('warn', 'Could not load saved results: ' + e.message);
    try { fs.unlinkSync(RESULTS_FILE); } catch(de) {}
  }
  return [];
})();
let scanHistory   = []; // rolling history of scan results for score trending
let entryResults      = (function() {
  try {
    if (fs.existsSync(ENTRY_FILE)) {
      const d = JSON.parse(fs.readFileSync(ENTRY_FILE, 'utf8'));
      if (d && d.results) { log('info', 'Loaded ' + d.results.length + ' entry results from disk (scan: ' + (d.scanDate||'?') + ')'); return d.results; }
    }
  } catch(e) { log('warn', 'Could not load entryResults.json: ' + e.message); }
  return CONFIG._loadedEntryResults || [];
})();
let entryLastScanDate = (function() {
  try {
    if (fs.existsSync(ENTRY_FILE)) { const d = JSON.parse(fs.readFileSync(ENTRY_FILE, 'utf8')); return d.scanDate || null; }
  } catch(e) {}
  return null;
})(); // 'YYYY-MM-DD' of last completed scan
let entryWatchRunning   = false;
let marketHealthRunning = false;
let spyBars       = []; // cached SPY bars for relative strength calc
let insiderCache  = {}; // cached insider data per ticker
let scanRunning  = false;
let lastScanSummary = CONFIG._loadedScanSummary || null;  // AI summary of last completed scan
let lastTactical   = null;  // cached tactical fear/greed scan result
let lastMorningCap = null;  // cached morning capitulation check result
let morningCapLog  = (function() {
  try {
    if (fs.existsSync(MORNING_CAP_LOG)) {
      const d = JSON.parse(fs.readFileSync(MORNING_CAP_LOG, 'utf8'));
      if (Array.isArray(d)) { log('info', 'Loaded ' + d.length + ' morning cap log entries'); return d; }
    }
  } catch(e) { log('warn', 'Could not load morning cap log: ' + e.message); }
  return [];
})();
let scheduledJob = null;
let uoaResults   = [];
let uoaJob       = null;
let lastAllStars = [];   // most recent all-stars alerts from last scan
let allStarsHistory = []; // rolling history for backtest display
const uoaAlerted = new Set();
let marketHealth = null;        // cached market health dashboard data
let marketHealthJob = null;     // cron job for market health

// \\u2500\\u2500\\u2500 PUSHOVER \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
async function sendPushover(title, message, priority) {
  priority = priority || 0;
  if (!CONFIG.pushoverToken || !CONFIG.pushoverUser) {
    log('warn', 'Pushover skipped -- missing ' + (!CONFIG.pushoverToken ? 'APP TOKEN' : 'USER KEY'));
    return { status: 0 };
  }
  try {
    const form = new URLSearchParams({
      token:    CONFIG.pushoverToken,
      user:     CONFIG.pushoverUser,
      title:    String(title || '').slice(0, 250),
      message:  String(message || '').slice(0, 1024),
      priority: String(priority),
      sound:    'cashregister',
    });
    log('info', 'Pushover sending: ' + title.slice(0, 60));
    const res = await fetch('https://api.pushover.net/1/messages.json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const data = await res.json();
    if (data.status === 1) log('ok', 'Pushover delivered OK');
    else log('err', 'Pushover failed: ' + JSON.stringify(data.errors || data));
    return data;
  } catch(err) {
    log('err', 'Pushover exception: ' + err.message);
    return { status: 0 };
  }
}

// \\u2500\\u2500\\u2500 SPY RELATIVE STRENGTH \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
async function fetchSpyBars() {
  if (!CONFIG.alpacaKey) return;
  try {
    const headers = {
      'APCA-API-KEY-ID':     CONFIG.alpacaKey,
      'APCA-API-SECRET-KEY': CONFIG.alpacaSecret,
      'Accept': 'application/json',
    };
    const start = getPastDate(90);
    const res  = await fetch('https://data.alpaca.markets/v2/stocks/SPY/bars?timeframe=1Day&start=' + start + '&limit=90&feed=sip&adjustment=split', { headers });
    const data = await res.json().catch(function() { return null; });
    spyBars = (data && data.bars) || [];
    log('info', 'SPY bars cached: ' + spyBars.length);
  } catch(e) {
    log('warn', 'SPY fetch failed: ' + e.message);
  }
}

function calcRelStrength(tickerBars, lookback) {
  lookback = lookback || 20;
  if (!tickerBars || tickerBars.length < 2 || spyBars.length < 2) return null;
  const tBars = tickerBars.slice(-lookback);
  const sBars = spyBars.slice(-lookback);
  if (tBars.length < 2 || sBars.length < 2) return null;
  const tickerChg = (tBars[tBars.length-1].c - tBars[0].c) / tBars[0].c * 100;
  const spyChg    = (sBars[sBars.length-1].c - sBars[0].c) / sBars[0].c * 100;
  return parseFloat((tickerChg - spyChg).toFixed(2)); // positive = outperforming SPY
}

// \\u2500\\u2500\\u2500 GAP DETECTION \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
function detectGap(open, prevClose) {
  if (!open || !prevClose || prevClose === 0) return null;
  const gapPct = ((open - prevClose) / prevClose * 100);
  if (Math.abs(gapPct) < 1.5) return null; // ignore small gaps
  return {
    pct:       parseFloat(gapPct.toFixed(2)),
    direction: gapPct > 0 ? 'GAP UP' : 'GAP DOWN',
    label:     (gapPct > 0 ? '+' : '') + gapPct.toFixed(2) + '%',
  };
}

// \\u2500\\u2500\\u2500 INSIDER BUYING (OpenInsider) \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
async function fetchInsiderData(ticker) {
  if (insiderCache[ticker] && insiderCache[ticker].ts > Date.now() - 3600000) {
    return insiderCache[ticker].data; // cache for 1 hour
  }
  try {
    // OpenInsider CSV export -- free, no key required
    const url = 'http://openinsider.com/screener?s=' + ticker +
      '&o=&pl=&ph=&ll=&lh=&fd=180&fdr=&td=0&tdr=&fdlyl=&fdlyh=&daysago=&vl=&vh=&ocl=&och=&sic1=-1&sicl=100&sich=9999&grp=0&nfl=&nfh=&nil=&nih=&nol=&noh=&v2l=&v2h=&oc2l=&oc2h=&sortcol=0&cnt=10&Action=1&csv=1';
    const res  = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    const text = await res.text();
    const lines = text.split('\n').slice(1).filter(function(l) { return l.trim(); });
    const buys  = lines.map(function(line) {
      const cols = line.split(',').map(function(c) { return c.replace(/"/g,'').trim(); });
      return {
        date:     cols[1]  || '',
        insider:  cols[4]  || '',
        title:    cols[5]  || '',
        type:     cols[6]  || '',
        qty:      parseInt(cols[9])  || 0,
        owned:    parseInt(cols[10]) || 0,
        value:    parseInt(cols[12]) || 0,
      };
    }).filter(function(b) { return b.type && b.type.includes('P -'); }); // purchases only
    insiderCache[ticker] = { ts: Date.now(), data: buys };
    return buys;
  } catch(e) {
    log('warn', 'Insider fetch failed ' + ticker + ': ' + e.message);
    return [];
  }
}

// \\u2500\\u2500\\u2500 PUT/CALL RATIO (CBOE free CSV) \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
// Put/call now uses CBOE free CSV -- no Polygon needed. Cached 30 min.
let _cboePCCache = null;
let _cboePCCacheTime = 0;
let _pcTradierLastKnown = null;  // persists last good Tradier P/C across market-closed refreshes
async function fetchPutCallRatio(ticker) {
  // Cache for 30 min -- also cache null (market closed) to avoid hammering Tradier per ticker
  if (_cboePCCacheTime && (Date.now() - _cboePCCacheTime) < 1800000) return _cboePCCache;
  const result = await fetchCboePutCall();
  _cboePCCache = result;       // cache null too
  _cboePCCacheTime = Date.now();
  return result;
}

// \\u2500\\u2500\\u2500 CBOE PUT/CALL RATIO (free, no API key) \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
// CBOE publishes total equity put/call and index put/call daily CSVs.
// Format: Date,PC Ratio,Call Vol,Put Vol  (last row = most recent day)
async function fetchCboePutCall() {
  // Tradier production API -- real options chain put/call volume
  if (!CONFIG.tradierToken) { log('warn', 'P/C skipped -- no TRADIER_TOKEN'); throw new Error('No Tradier token'); }
  try {
    // Get nearest expiry options chain for SPY
    // Step 1: get expirations
    const expRes = await fetch('https://api.tradier.com/v1/markets/options/expirations?symbol=SPY&includeAllRoots=true', {
      headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' }
    });
    if (!expRes.ok) throw new Error('Tradier expirations HTTP ' + expRes.status);
    const expJson = await expRes.json();
    const expirations = expJson.expirations && expJson.expirations.date;
    if (!expirations || !expirations.length) throw new Error('No expirations returned');
    // Try up to 3 nearest expirations -- skip if zero volume (market closed/pre-market)
    const expList = Array.isArray(expirations) ? expirations.slice(0, 4) : [expirations];
    let callVol = 0, putVol = 0, expiry = null;
    for (const exp of expList) {
      log('info', 'Tradier SPY trying expiry: ' + exp);
      const chainRes = await fetch(
        'https://api.tradier.com/v1/markets/options/chains?symbol=SPY&expiration=' + exp + '&greeks=false', {
        headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' }
      });
      if (!chainRes.ok) continue;
      const chainJson = await chainRes.json();
      const options = chainJson.options && chainJson.options.option;
      if (!options || !options.length) continue;
      let cv = 0, pv = 0;
      options.forEach(function(o) {
        const vol = o.volume || 0;
        if (o.option_type === 'call') cv += vol;
        if (o.option_type === 'put')  pv += vol;
      });
      if (cv + pv > 0) { callVol = cv; putVol = pv; expiry = exp; break; }
      log('info', 'Tradier SPY expiry ' + exp + ' has zero volume -- trying next');
    }
    if (!expiry || callVol + putVol === 0) {
      log('info', 'P/C: no volume in any expiry -- market closed or pre-market, skipping');
      return null; // caller caches this null for 30 min
    }
    const ratio = parseFloat((putVol / callVol).toFixed(2));
    const sentiment = ratio < 0.7 ? 'BULLISH' : ratio > 1.3 ? 'BEARISH' : 'NEUTRAL';
    const date = new Date().toLocaleDateString('en-US');
    log('info', 'Tradier SPY P/C: ' + ratio + ' (calls:' + callVol + ' puts:' + putVol + ' expiry:' + expiry + ')');
    return { ratio, callVol, putVol, sentiment, date, source: 'Tradier-SPY', expiry };
  } catch(e) {
    log('warn', 'Tradier P/C failed: ' + e.message);
    return null;
  }
}

// \\u2500\\u2500\\u2500 SPARKLINE SVG \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
function buildSparkline(bars, currentPrice, width, height) {
  width  = width  || 120;
  height = height || 36;
  if (!bars || bars.length < 2) return '';
  const prices = bars.slice(-20).map(function(b) { return b.c; });
  if (currentPrice) prices.push(Number(currentPrice));
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const range = max - min || 1;
  const pts = prices.map(function(p, i) {
    const x = (i / (prices.length - 1)) * width;
    const y = height - ((p - min) / range) * height;
    return x.toFixed(1) + ',' + y.toFixed(1);
  }).join(' ');
  const isUp   = prices[prices.length-1] >= prices[0];
  const color  = isUp ? '#39ff14' : '#ff2d55';
  return '<svg width="' + width + '" height="' + height + '" style="display:block">' +
    '<polyline points="' + pts + '" fill="none" stroke="' + color + '" stroke-width="1.5"/>' +
    '</svg>';
}

// \\u2500\\u2500\\u2500 LIVE PRICE FETCH (Yahoo Finance -- no key required) \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
// \\u2500\\u2500\\u2500 TECHNICAL INDICATORS \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
function ema(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let val = values.slice(0, period).reduce(function(s, v) { return s + v; }, 0) / period;
  for (let i = period; i < values.length; i++) {
    val = values[i] * k + val * (1 - k);
  }
  return parseFloat(val.toFixed(4));
}

function calcRSI(closes, period) {
  // Wilder's smoothed RSI -- matches TradingView, Thinkorswim, etc.
  // Requires at least 2x period bars for accurate seeding
  if (!closes || closes.length < period * 2) return null;
  // Seed: simple average of first `period` gains/losses
  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) avgGain += diff; else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;
  // Wilder smoothing for remaining bars
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff >= 0 ? diff : 0;
    const loss = diff <  0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return parseFloat((100 - 100 / (1 + rs)).toFixed(1));
}

function calcMACD(closes) {
  if (closes.length < 26) return { macd: null, signal: null, hist: null };
  const ema12  = ema(closes, 12);
  const ema26  = ema(closes, 26);
  if (ema12 === null || ema26 === null) return { macd: null, signal: null, hist: null };
  const macdLine = ema12 - ema26;
  // Signal = 9-period EMA of MACD line (approximate with last 9 MACD values)
  const macdSeries = [];
  for (let i = closes.length - 9; i <= closes.length; i++) {
    if (i < 26) continue;
    const e12 = ema(closes.slice(0, i), 12);
    const e26 = ema(closes.slice(0, i), 26);
    if (e12 && e26) macdSeries.push(e12 - e26);
  }
  const signal = macdSeries.length >= 2 ? ema(macdSeries, Math.min(9, macdSeries.length)) : null;
  const hist   = signal !== null ? parseFloat((macdLine - signal).toFixed(4)) : null;
  return { macd: parseFloat(macdLine.toFixed(4)), signal, hist };
}

function calcBollingerSqueeze(closes, period, multiplier) {
  period     = period     || 20;
  multiplier = multiplier || 2;
  if (closes.length < period) return { squeeze: false, bandwidth: null };
  const slice  = closes.slice(-period);
  const mean   = slice.reduce(function(s, v) { return s + v; }, 0) / period;
  const stddev = Math.sqrt(slice.reduce(function(s, v) { return s + Math.pow(v - mean, 2); }, 0) / period);
  const upper  = mean + multiplier * stddev;
  const lower  = mean - multiplier * stddev;
  const bandwidth = parseFloat(((upper - lower) / mean * 100).toFixed(2));
  // Squeeze = bandwidth in bottom 20% of its 60-day range (bands very tight)
  const squeeze = bandwidth < 5; // < 5% bandwidth = tight squeeze
  return { squeeze, bandwidth, upper: parseFloat(upper.toFixed(4)), lower: parseFloat(lower.toFixed(4)), mean: parseFloat(mean.toFixed(4)) };
}

function calcIndicators(closes, highs, lows, currentPrice) {
  if (!closes || closes.length < 10) return {};

  const ema20    = ema(closes, 20);
  const ema50    = ema(closes, Math.min(50, closes.length));
  const rsi      = calcRSI(closes, 14);
  const macdData = calcMACD(closes);
  const bb       = calcBollingerSqueeze(closes, 20, 2);

  // EMA trend signals
  const priceAboveEma20 = ema20 && currentPrice > ema20;
  const priceAboveEma50 = ema50 && currentPrice > ema50;
  const ema20AboveEma50 = ema20 && ema50 && ema20 > ema50;

  // Higher highs / higher lows over last 10 bars
  let higherHighs = false, higherLows = false;
  if (highs.length >= 10 && lows.length >= 10) {
    const recentHighs = highs.slice(-10);
    const recentLows  = lows.slice(-10);
    higherHighs = recentHighs[recentHighs.length-1] > recentHighs[0];
    higherLows  = recentLows[recentLows.length-1]   > recentLows[0];
  }

  // 52-week high proximity (using available bars)
  const periodHigh    = highs.length > 0 ? Math.max(...highs) : null;
  const pctFrom52wHigh = periodHigh && currentPrice
    ? parseFloat(((currentPrice - periodHigh) / periodHigh * 100).toFixed(1))
    : null;

  return {
    ema20:         ema20 ? ema20.toFixed(2) : null,
    ema50:         ema50 ? ema50.toFixed(2) : null,
    rsi:           rsi,
    macd:          macdData.macd,
    macdSignal:    macdData.signal,
    macdHist:      macdData.hist,
    bbSqueeze:     bb.squeeze,
    bbBandwidth:   bb.bandwidth,
    bbUpper:       bb.upper ? bb.upper.toFixed(2) : null,
    bbLower:       bb.lower ? bb.lower.toFixed(2) : null,
    priceAboveEma20,
    priceAboveEma50,
    ema20AboveEma50,
    higherHighs,
    higherLows,
    pctFrom52wHigh,
  };
}

async function fetchLivePrice(ticker) {
  try {
    // \\u2500\\u2500 Alpaca real-time quote (IEX feed, free tier) \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    if (CONFIG.alpacaKey && CONFIG.alpacaSecret) {
      return await fetchAlpacaPrice(ticker);
    }
    // \\u2500\\u2500 Fallback: Polygon 15-min delayed bars \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    if (CONFIG.polygonKey) {
      return await fetchPolygonPrice(ticker);
    }
    log('warn', ticker + ' no price source configured (add APCA_API_KEY or POLYGON_API_KEY)');
    return null;
  } catch(e) {
    log('err', 'fetchLivePrice ' + ticker + ': ' + e.message);
    return null;
  }
}

// Lightweight snapshot -- price + change only, no 90-day bars (used by market health)
async function fetchSnapshotOnly(ticker) {
  if (!CONFIG.alpacaKey || !CONFIG.alpacaSecret) return null;
  const headers = {
    'APCA-API-KEY-ID':     CONFIG.alpacaKey,
    'APCA-API-SECRET-KEY': CONFIG.alpacaSecret,
    'Accept': 'application/json',
  };
  try {
    const res  = await fetch('https://data.alpaca.markets/v2/stocks/' + ticker + '/snapshot?feed=iex', { headers });
    const snap = await res.json();
    if (!snap || snap.code) { log('warn', ticker + ' snapshot error: ' + (snap.message||snap.code)); return null; }
    const trade    = snap.latestTrade   || {};
    const daily    = snap.dailyBar      || {};
    const prev     = snap.prevDailyBar  || {};
    const price    = trade.p || daily.c || null;
    const prevClose= prev.c || null;
    const change   = (price && prevClose && prevClose > 0)
      ? ((price - prevClose) / prevClose * 100).toFixed(2) : null;
    if (!price) return null;
    return { price: Number(price).toFixed(2), change, prevClose };
  } catch(e) {
    log('warn', ticker + ' snapshot failed: ' + e.message);
    return null;
  }
}

async function fetchAlpacaPrice(ticker) {
  const headers = {
    'APCA-API-KEY-ID':     CONFIG.alpacaKey,
    'APCA-API-SECRET-KEY': CONFIG.alpacaSecret,
    'Accept': 'application/json',
  };

  const startDate = getPastDate(90);

  // 1. Snapshot  -- real-time price, today open/high/low from IEX
  // 2. Hist bars -- 90 days SIP bars for avg volume + indicators
  const [snapRes, histRes] = await Promise.all([
    fetch('https://data.alpaca.markets/v2/stocks/' + ticker + '/snapshot?feed=iex', { headers }),
    fetch('https://data.alpaca.markets/v2/stocks/' + ticker + '/bars?timeframe=1Day&start=' + startDate + '&limit=90&feed=sip&adjustment=split', { headers }),
  ]);

  const snapText = await snapRes.text();
  const histText = await histRes.text();

  let snapData = null;
  let histData = null;
  try { snapData = JSON.parse(snapText); } catch(e) {}
  try { histData = JSON.parse(histText); } catch(e) {}

  if (!snapData) { log('warn', ticker + ' Alpaca snapshot parse failed: ' + snapText.slice(0,100)); return null; }

  // \\u2500\\u2500 Price from snapshot (IEX real-time) \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
  const latestTrade  = snapData.latestTrade  || {};
  const latestQuote  = snapData.latestQuote  || {};
  const dailyBar     = snapData.dailyBar     || {};
  const prevDailyBar = snapData.prevDailyBar || {};

  const price     = latestTrade.p || dailyBar.c || null;
  const open      = dailyBar.o   || null;
  const high      = dailyBar.h   || null;
  const low       = dailyBar.l   || null;
  const prevClose = prevDailyBar.c || null;
  const change    = (price && prevClose && prevClose > 0)
    ? ((price - prevClose) / prevClose * 100).toFixed(2)
    : (price && open && open > 0 ? ((price - open) / open * 100).toFixed(2) : null);

  if (!price) { log('warn', ticker + ' Alpaca no trade price'); return null; }

  // \\u2500\\u2500 Volume from SIP hist bars (full market, all exchanges) \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
  const histBars = (histData && histData.bars) || [];
  log('info', ticker + ' histBars:' + histBars.length + (histData && histData.message ? ' ' + histData.message : ''));

  // Find today's bar in histBars (last bar whose date matches today)
  const nowEt     = new Date(Date.now() - 5 * 3600000); // approx ET
  const todayStr  = nowEt.toISOString().slice(0, 10);
  const todayBar  = histBars.filter(function(b) {
    return b.t && b.t.slice(0, 10) === todayStr;
  }).pop() || null;

  // Fall back to last bar if date filter finds nothing (e.g. late night)
  const lastBar   = histBars[histBars.length - 1] || null;
  const todayVol  = (todayBar && todayBar.v) || (lastBar && lastBar.v) || null;

  // Avg from all bars except today
  const pastBars  = histBars.filter(function(b) { return !b.t || b.t.slice(0, 10) !== todayStr; });
  const avgVol    = pastBars.length > 0
    ? Math.round(pastBars.reduce(function(s, b) { return s + b.v; }, 0) / pastBars.length)
    : null;
  // ── Projected volume: scale today's volume by fraction of trading day elapsed ──
  // Market hours: 9:30am-4:00pm ET = 390 minutes total
  // Avoids penalizing mid-day scans where raw volume looks low vs full-day average
  const projectedVol = (function() {
    if (!todayVol) return null;
    try {
      // Railway runs UTC -- use Intl to get accurate ET time
      const now = new Date();
      const etStr = now.toLocaleString('en-US', { timeZone: 'America/New_York' });
      const etNow = new Date(etStr);
      const etHour = etNow.getHours();
      const etMin  = etNow.getMinutes();
      const minsSinceOpen = (etHour * 60 + etMin) - (9 * 60 + 30);
      if (minsSinceOpen <= 0) return null;        // pre-market -- suppress ratio
      if (minsSinceOpen >= 390) return todayVol;  // after close -- use raw
      if (minsSinceOpen < 15) return null;         // first 15min -- too noisy
      const dayFraction = minsSinceOpen / 390;
      return Math.round(todayVol / dayFraction);
    } catch(e) { return todayVol; }
  })();

  const volRatio  = (projectedVol && avgVol && avgVol > 0)
    ? (projectedVol / avgVol).toFixed(2)
    : (todayVol && avgVol && avgVol > 0) ? (todayVol / avgVol).toFixed(2) : null;

  // \\u2500\\u2500 Technical indicators \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
  const closes     = histBars.map(function(b) { return b.c; });
  const highs      = histBars.map(function(b) { return b.h; });
  const lows       = histBars.map(function(b) { return b.l; });
  const indicators = calcIndicators(closes, highs, lows, Number(price));

  log('info', ticker +
    ' price:$' + price +
    ' open:$' + (open || '?') +
    ' chg:' + (change ? (parseFloat(change) >= 0 ? '+' : '') + change + '%' : '?') +
    ' todayVol:' + (todayVol ? (todayVol/1e6).toFixed(1)+'M' : '?') +
    (projectedVol && projectedVol !== todayVol ? ' projVol:' + (projectedVol/1e6).toFixed(1)+'M' : '') +
    ' avgVol:' + (avgVol ? (avgVol/1e6).toFixed(1)+'M' : '?') +
    ' ratio:' + (volRatio ? volRatio+'x' : '?') +
    ' RSI:' + (indicators.rsi || '?') +
    ' EMA20/50:' + (indicators.ema20 || '?') + '/' + (indicators.ema50 || '?')
  );

  return { price: Number(price).toFixed(2), open, high, low, prevClose, change,
           todayVol, projectedVol, avgVol, volRatio, indicators, source: 'alpaca' };
}

async function fetchPolygonPrice(ticker) {
  const key = CONFIG.polygonKey;
  const now = new Date();
  const etHour = now.getUTCHours() - 5;
  const etDate = new Date(now);
  if (etHour < 0) etDate.setUTCDate(etDate.getUTCDate() - 1);
  const today = etDate.toISOString().slice(0, 10);
  const past60 = getPastDate(60);

  const [intradayRes, histRes] = await Promise.all([
    fetch('https://api.polygon.io/v2/aggs/ticker/' + ticker + '/range/1/minute/' + today + '/' + today + '?adjusted=true&sort=asc&limit=500&apiKey=' + key),
    fetch('https://api.polygon.io/v2/aggs/ticker/' + ticker + '/range/1/day/' + past60 + '/' + today + '?adjusted=true&sort=asc&limit=60&apiKey=' + key),
  ]);

  const [intradayData, histData] = await Promise.all([
    intradayRes.json().catch(function() { return null; }),
    histRes.json().catch(function() { return null; }),
  ]);

  const bars = (intradayData && intradayData.results) || [];
  if (!bars.length) {
    log('warn', ticker + ' Polygon (15min delay) no bars for ' + today);
    return null;
  }

  const firstBar = bars[0];
  const lastBar  = bars[bars.length - 1];
  const open     = firstBar.o;
  const price    = lastBar.c;
  const high     = Math.max(...bars.map(function(b) { return b.h; }));
  const low      = Math.min(...bars.map(function(b) { return b.l; }));
  const todayVol = bars.reduce(function(sum, b) { return sum + (b.v || 0); }, 0);
  const change   = (price && prevClose && prevClose > 0) ? ((price - prevClose) / prevClose * 100).toFixed(2) : (price && open && open > 0 ? ((price - open) / open * 100).toFixed(2) : null);

  const histBars = (histData && histData.results) || [];
  const pastBars = histBars.filter(function(b) { return new Date(b.t).toISOString().slice(0,10) !== today; });
  const avgVol   = pastBars.length > 0 ? Math.round(pastBars.reduce(function(s,b) { return s+b.v; }, 0) / pastBars.length) : null;
  const volRatio = (todayVol && avgVol && avgVol > 0) ? (todayVol / avgVol).toFixed(2) : null;

  log('info', ticker + ' [Polygon-15min] price:$' + price + ' chg:' + (change||(change>=0?'+':'')+change+'%'));
  return { price, open, high, low, prevClose: null, change, todayVol, avgVol, volRatio, source: 'polygon-delayed' };
}

function getPastDate(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

// ─── PER-TICKER OPTIONS FLOW (real data, not AI guess) ────────────────────────
async function fetchOptionsFlow(ticker) {
  if (!CONFIG.tradierToken) return null;
  const flowTimeout = new Promise(function(res) { setTimeout(function() { res(null); }, 12000); });
  return await Promise.race([flowTimeout, _fetchOptionsFlowInner(ticker)]);
}
async function _fetchOptionsFlowInner(ticker) {
  try {
    // Get nearest 2 expirations with volume
    const expRes = await fetch(
      'https://api.tradier.com/v1/markets/options/expirations?symbol=' + ticker + '&includeAllRoots=true',
      { headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' } }
    );
    if (!expRes.ok) return null;
    const expJson = await expRes.json();
    const expirations = expJson.expirations && expJson.expirations.date;
    if (!expirations || !expirations.length) return null;
    const expList = Array.isArray(expirations) ? expirations.slice(0, 3) : [expirations];

    let totalCallVol = 0, totalPutVol = 0;
    let totalCallOI = 0, totalPutOI = 0;
    let totalCallPremium = 0, totalPutPremium = 0;
    let unusualCallStrikes = [], unusualPutStrikes = [];
    let allOpts = [];

    for (const exp of expList) {
      const chainRes = await fetch(
        'https://api.tradier.com/v1/markets/options/chains?symbol=' + ticker + '&expiration=' + exp + '&greeks=false',
        { headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' } }
      );
      if (!chainRes.ok) continue;
      const chainJson = await chainRes.json();
      const opts = chainJson.options && chainJson.options.option;
      if (!opts || !opts.length) continue;

      opts.forEach(function(o) {
        const vol  = o.volume        || 0;
        const oi   = o.open_interest || 0;
        const ask  = o.ask           || 0;
        const mult = 100; // standard contract multiplier
        const premium = vol * ask * mult;

        if (o.option_type === 'call') {
          totalCallVol     += vol;
          totalCallOI      += oi;
          totalCallPremium += premium;
          // Flag unusual: volume > 3x OI and vol > 50 (size filter)
          if (oi > 0 && vol > oi * 3 && vol > 50) {
            unusualCallStrikes.push({ strike: o.strike, vol, oi, ratio: parseFloat((vol/Math.max(oi,1)).toFixed(1)), exp, premium: Math.round(premium) });
          }
        } else {
          totalPutVol     += vol;
          totalPutOI      += oi;
          totalPutPremium += premium;
          if (oi > 0 && vol > oi * 3 && vol > 50) {
            unusualPutStrikes.push({ strike: o.strike, vol, oi, ratio: parseFloat((vol/Math.max(oi,1)).toFixed(1)), exp, premium: Math.round(premium) });
          }
        }
      });
    }

    if (totalCallVol + totalPutVol === 0) return null;

    const pcVolRatio   = totalPutVol > 0 ? parseFloat((totalCallVol / totalPutVol).toFixed(2)) : 99;
    const pcOIRatio    = totalPutOI  > 0 ? parseFloat((totalCallOI  / totalPutOI ).toFixed(2)) : 99;
    const premiumBias  = totalCallPremium + totalPutPremium > 0
      ? parseFloat(((totalCallPremium / (totalCallPremium + totalPutPremium)) * 100).toFixed(1))
      : 50; // % of total premium that is calls

    // Sort unusual by vol desc, take top 3 each
    unusualCallStrikes.sort(function(a,b){return b.vol-a.vol;}).splice(3);
    unusualPutStrikes.sort(function(a,b){return b.vol-a.vol;}).splice(3);

    // Score: 0-100 bullish
    // pcVolRatio >1 = more calls than puts by volume (bullish)
    // pcOIRatio  >1 = more call OI than put OI (longer-term bullish positioning)
    // premiumBias >50 = more $ flowing into calls
    // unusualCalls with high vol/OI ratio = aggressive institutional call buying
    let flowScore = 50;
    if (pcVolRatio > 1.5)       flowScore += 15;
    else if (pcVolRatio > 1.0)  flowScore += 8;
    else if (pcVolRatio < 0.6)  flowScore -= 15;
    else if (pcVolRatio < 0.9)  flowScore -= 8;

    if (pcOIRatio > 1.3)        flowScore += 10;
    else if (pcOIRatio < 0.7)   flowScore -= 10;

    if (premiumBias > 65)       flowScore += 15;
    else if (premiumBias > 55)  flowScore += 8;
    else if (premiumBias < 35)  flowScore -= 15;
    else if (premiumBias < 45)  flowScore -= 8;

    if (unusualCallStrikes.length >= 2) flowScore += 12;
    else if (unusualCallStrikes.length === 1) flowScore += 6;
    if (unusualPutStrikes.length >= 2)  flowScore -= 10;

    flowScore = Math.max(0, Math.min(100, Math.round(flowScore)));

    const sentiment = flowScore >= 65 ? 'BULLISH'
      : flowScore <= 35 ? 'BEARISH'
      : flowScore >= 55 ? 'SLIGHTLY BULLISH'
      : flowScore <= 45 ? 'SLIGHTLY BEARISH'
      : 'NEUTRAL';

    log('info', ticker + ' options flow: score=' + flowScore + ' C/P vol=' + pcVolRatio + ' C/P OI=' + pcOIRatio + ' premBias=' + premiumBias + '% unusualCalls=' + unusualCallStrikes.length);

    return {
      flowScore, sentiment, pcVolRatio, pcOIRatio, premiumBias,
      totalCallVol, totalPutVol, totalCallOI, totalPutOI,
      totalCallPremium: Math.round(totalCallPremium),
      totalPutPremium:  Math.round(totalPutPremium),
      unusualCallStrikes, unusualPutStrikes,
    };
  } catch(e) {
    log('warn', ticker + ' fetchOptionsFlow: ' + e.message);
    return null;
  }
}

// \\u2500\\u2500\\u2500 ANTHROPIC SCAN \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
// ═══════════════════════════════════════════════════════════════════════════════
// SHORT INTEREST FETCH -- Yahoo Finance quoteSummary (free, no key needed)
// Returns short % of float, days to cover, short ratio
// ═══════════════════════════════════════════════════════════════════════════════
async function fetchShortInterest(ticker) {
  try {
    // Finviz -- free, no auth, reliable short interest data
    const ctrl = new AbortController();
    setTimeout(function() { ctrl.abort(); }, 8000);
    const res = await fetch('https://finviz.com/quote.ashx?t=' + ticker, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      signal: ctrl.signal
    });
    if (!res.ok) { log('warn', ticker + ' short HTTP ' + res.status); return null; }
    const html = await res.text();
    // Log snippet around "Short" to see exact HTML format
    const shortIdx = html.indexOf('Short Float');
    log('info', ticker + ' short HTML snippet: ' + (shortIdx >= 0 ? html.slice(shortIdx, shortIdx+150).replace(/\n/g,' ') : 'SHORT FLOAT NOT FOUND in ' + html.length + ' chars'));

    // Parse short float % from Finviz table -- try multiple patterns
    let shortPctFloat = null, shortRatio = null;

    // Finviz format: Short Float</a></td><td ...><a ...><b>0.85%</b></a></td>
    const sfMatch = html.match(/Short Float[^<]*<\/a><\/td><td[^>]*>[^<]*<[^>]*>[^<]*<b>([0-9.]+)%<\/b>/i)
      || html.match(/Short Float.{0,200}?<b>([0-9.]+)%<\/b>/i);
    if (sfMatch) shortPctFloat = parseFloat(sfMatch[1]);

    const srMatch = html.match(/Short Ratio[^<]*<\/a><\/td><td[^>]*>[^<]*<b>([0-9.]+)<\/b>/i)
      || html.match(/Short Ratio.{0,200}?<b>([0-9.]+)<\/b>/i);
    if (srMatch) shortRatio = parseFloat(srMatch[1]);

    log('info', ticker + ' short parsed: float=' + shortPctFloat + ' ratio=' + shortRatio);

    if (shortPctFloat === null && shortRatio === null) {
      log('info', ticker + ' short: no data on Finviz');
      return null;
    }

    // Squeeze score
    let squeezeScore = 0;
    if (shortPctFloat !== null) {
      if      (shortPctFloat >= 30) squeezeScore += 50;
      else if (shortPctFloat >= 20) squeezeScore += 35;
      else if (shortPctFloat >= 15) squeezeScore += 20;
      else if (shortPctFloat >= 10) squeezeScore += 10;
    }
    if (shortRatio !== null) {
      if      (shortRatio >= 10) squeezeScore += 50;
      else if (shortRatio >= 7)  squeezeScore += 35;
      else if (shortRatio >= 5)  squeezeScore += 20;
      else if (shortRatio >= 3)  squeezeScore += 10;
    }
    squeezeScore = Math.min(squeezeScore, 100);
    const squeezeLabel = squeezeScore >= 75 ? 'EXTREME' : squeezeScore >= 50 ? 'HIGH' : squeezeScore >= 25 ? 'MODERATE' : 'LOW';

    log('info', ticker + ' short: ' + (shortPctFloat || '?') + '% float | ' + (shortRatio || '?') + 'd cover | squeeze: ' + squeezeLabel + ' (' + squeezeScore + ')');
    return { shortPctFloat, shortRatio, sharesShort: null, shortDate: null, squeezeScore, squeezeLabel };

  } catch(e) {
    log('warn', ticker + ' fetchShortInterest: ' + e.message);
    return null;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// EARNINGS FETCH -- Tradier calendar + implied move from ATM straddle
// ═══════════════════════════════════════════════════════════════════════════════
// Tickers worth fetching earnings for -- skip micro/small caps to save API calls
const EARNINGS_TICKERS = ['AAPL','NVDA','TSLA','META','AMD','PLTR','MSTR','SPY','QQQ','MSFT',
  'AMZN','GOOGL','GOOG','NFLX','MU','MRVL','ARM','AVGO','QCOM','INTC','CRM','ORCL',
  'VICR','RMBS','GFS','AAOI','RDW','EOSE','NB','ATOM','SPX','IWM','TLT'];

async function fetchEarnings(ticker) {
  // Skip tickers not in the earnings list -- return stub with no data
  if (EARNINGS_TICKERS.indexOf(ticker.toUpperCase()) === -1) {
    log('info', ticker + ' earnings: skipped (not in earnings list)');
    return null;
  }
  if (!CONFIG.tradierToken) return null;
  try {
    log('info', ticker + ' fetchEarnings starting...');
    const r = await fetch(
      'https://api.tradier.com/beta/markets/fundamentals/calendars?symbols=' + ticker,
      { headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' } }
    );
    log('info', ticker + ' earnings HTTP ' + r.status);
    if (!r.ok) return null;
    const rawText = await r.text();
    log('info', ticker + ' earnings response length: ' + rawText.length);
    const data = JSON.parse(rawText);
    const today = new Date().toISOString().slice(0, 10);

    // Flatten all corporate_calendars from all result rows
    let allEvents = [];
    (Array.isArray(data) ? data : []).forEach(function(req) {
      (req.results || []).forEach(function(row) {
        const cals = (row.tables && row.tables.corporate_calendars) || [];
        if (Array.isArray(cals)) allEvents = allEvents.concat(cals);
      });
    });

    // Filter: future dates only, earnings event types (7=Q1,8=Q2,9=Q3,10=Q4,15=conf call)
    const earningsTypes = [7, 8, 9, 10];
    const upcoming = allEvents
      .filter(function(e) {
        return earningsTypes.indexOf(e.event_type) !== -1 &&
               e.begin_date_time >= today;
      })
      .sort(function(a, b) { return a.begin_date_time.localeCompare(b.begin_date_time); });

    if (!upcoming.length) return null;

    const next = upcoming[0];
    const earningsDate = next.begin_date_time.slice(0, 10);
    const earningsStatus = next.event_status || null; // Confirmed / Estimated
    const earningsLabel = next.event || null;

    // Compute DTE
    const eDate = new Date(earningsDate + 'T00:00:00');
    const todayDate = new Date(); todayDate.setHours(0, 0, 0, 0);
    const dte = Math.round((eDate - todayDate) / (1000 * 60 * 60 * 24));
    if (dte < 0 || dte > 90) return null;

    // Implied move from ATM straddle on nearest post-earnings expiry
    let impliedMove = null, straddleExp = null;
    try {
      const expRes = await fetch(
        'https://api.tradier.com/v1/markets/options/expirations?symbol=' + ticker + '&includeAllRoots=true',
        { headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' } }
      );
      if (expRes.ok) {
        const expData = await expRes.json();
        const exps = (expData.expirations && expData.expirations.date) || [];
        const postExp = exps.find(function(e) { return e >= earningsDate; });
        if (postExp) {
          straddleExp = postExp;
          const quoteRes = await fetch(
            'https://api.tradier.com/v1/markets/quotes?symbols=' + ticker,
            { headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' } }
          );
          if (quoteRes.ok) {
            const qData = await quoteRes.json();
            const currentPrice = parseFloat((qData.quotes && qData.quotes.quote && qData.quotes.quote.last) || 0);
            if (currentPrice > 0) {
              const chainRes = await fetch(
                'https://api.tradier.com/v1/markets/options/chains?symbol=' + ticker + '&expiration=' + postExp,
                { headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' } }
              );
              if (chainRes.ok) {
                const chain = await chainRes.json();
                const opts = (chain.options && chain.options.option) || [];
                const calls = opts.filter(function(o) { return o.option_type === 'call'; });
                const puts  = opts.filter(function(o) { return o.option_type === 'put'; });
                const atmCall = calls.reduce(function(best, o) {
                  return (!best || Math.abs(o.strike - currentPrice) < Math.abs(best.strike - currentPrice)) ? o : best;
                }, null);
                const atmPut = atmCall && puts.find(function(o) { return o.strike === atmCall.strike; });
                if (atmCall && atmPut) {
                  const callMid = ((atmCall.bid || 0) + (atmCall.ask || 0)) / 2;
                  const putMid  = ((atmPut.bid  || 0) + (atmPut.ask  || 0)) / 2;
                  const cost = callMid + putMid;
                  if (cost > 0) impliedMove = parseFloat((cost / currentPrice * 100).toFixed(1));
                }
              }
            }
          }
        }
      }
    } catch(se) { log('warn', ticker + ' straddle: ' + se.message); }

    log('info', ticker + ' earnings: ' + earningsDate + ' (' + dte + 'd) status:' + earningsStatus + ' impliedMove:' + (impliedMove ? '±' + impliedMove + '%' : 'n/a'));
    return { date: earningsDate, dte, status: earningsStatus, label: earningsLabel, impliedMove, straddleExp };

  } catch(e) {
    log('warn', ticker + ' fetchEarnings: ' + e.message);
    return null;
  }
}

async function analyzeTicker(ticker) {
  // Fetch live price and options flow in parallel -- earnings/short fetched separately
  const [livePrice, optionsFlow] = await Promise.all([
    fetchLivePrice(ticker),
    fetchOptionsFlow(ticker),
  ]);
  // Fetch earnings separately so any failure cannot crash the main scan
  let earnings = null;
  try { earnings = await fetchEarnings(ticker); } catch(ee) { log('warn', ticker + ' earnings err: ' + ee.message); }
  // Fetch short interest separately
  let shortInterest = null;
  try { shortInterest = await fetchShortInterest(ticker); log('info', ticker + ' short result: ' + (shortInterest ? shortInterest.shortPctFloat + '%' : 'null')); } catch(se) { log('warn', ticker + ' short err: ' + se.message); }
  const ind = (livePrice && livePrice.indicators) || {};
  const techContext = (livePrice && livePrice.indicators) ? [
    'TECHNICAL INDICATORS (calculated from real price data -- use these in your analysis):',
    '  EMA 20:           $' + (ind.ema20 || 'N/A') + (ind.priceAboveEma20 ? '  ← price ABOVE (bullish)' : '  ← price BELOW (bearish)'),
    '  EMA 50:           $' + (ind.ema50 || 'N/A') + (ind.priceAboveEma50 ? '  ← price ABOVE (bullish)' : '  ← price BELOW (bearish)'),
    '  EMA 20 vs 50:     ' + (ind.ema20AboveEma50 ? 'EMA20 ABOVE EMA50 -- uptrend aligned' : 'EMA20 BELOW EMA50 -- downtrend or recovery'),
    '  RSI (14):         ' + (ind.rsi !== null ? ind.rsi + (ind.rsi > 70 ? '  ← overbought' : ind.rsi < 30 ? '  ← oversold' : ind.rsi > 50 ? '  ← bullish momentum' : '  ← bearish momentum') : 'N/A'),
    '  MACD Histogram:   ' + (ind.macdHist !== null ? ind.macdHist + (ind.macdHist > 0 ? '  ← positive (bullish)' : '  ← negative (bearish)') : 'N/A'),
    '  MACD Line:        ' + (ind.macd !== null ? ind.macd : 'N/A'),
    '  MACD Signal:      ' + (ind.macdSignal !== null ? ind.macdSignal : 'N/A'),
    '  Bollinger Bands:  ' + (ind.bbSqueeze ? 'SQUEEZE ACTIVE -- bands tight, breakout may be imminent' : 'Normal -- bandwidth ' + (ind.bbBandwidth || '?') + '%'),
    '  BB Upper/Lower:   $' + (ind.bbUpper || 'N/A') + ' / $' + (ind.bbLower || 'N/A'),
    '  Higher Highs:     ' + (ind.higherHighs ? 'YES -- uptrend structure confirmed' : 'NO'),
    '  Higher Lows:      ' + (ind.higherLows  ? 'YES -- uptrend structure confirmed' : 'NO'),
    '  From Period High: ' + (ind.pctFrom52wHigh !== null ? ind.pctFrom52wHigh + '%' + (ind.pctFrom52wHigh > -5 ? '  ← near highs, potential breakout zone' : '') : 'N/A'),
    '',
  ].join('\n') : '';

  const priceContext = livePrice ? [
    'LIVE MARKET DATA (use these exact figures in your response -- do NOT use your own estimates):',
    '  Current Price:    $' + livePrice.price,
    '  Day Change:       ' + (livePrice.change ? (parseFloat(livePrice.change) >= 0 ? '+' : '') + livePrice.change + '% (vs prev close)' : 'N/A'),
    '  Day Open:         ' + (livePrice.open      ? '$' + livePrice.open      : 'N/A'),
    '  Day High:         ' + (livePrice.high      ? '$' + livePrice.high      : 'N/A'),
    '  Day Low:          ' + (livePrice.low       ? '$' + livePrice.low       : 'N/A'),
    '  Prev Close:       ' + (livePrice.prevClose ? '$' + livePrice.prevClose : 'N/A'),
    '  Todays Volume:    ' + (livePrice.todayVol  ? Number(livePrice.todayVol).toLocaleString() + ' shares (raw intraday)' + (livePrice.projectedVol && livePrice.projectedVol !== livePrice.todayVol ? ' -- projected full-day: ' + Number(livePrice.projectedVol).toLocaleString() : '') : 'N/A'),
    '  Avg Daily Volume: ' + (livePrice.avgVol    ? Number(livePrice.avgVol).toLocaleString()   + ' shares (3-month avg)' : 'N/A'),
    '  Volume Ratio:     ' + (livePrice.volRatio  ? livePrice.volRatio + 'x average' : 'N/A'),
    '',
    'Use the Volume Ratio above as the volumeAnalysis value. Score it 0-100 based on how bullish the volume is. Do not invent your own volume figures.',
    '',
  ].join('\n') : '';

  // Build real options context from fetched data
  const optionsContext = optionsFlow ? [
    'REAL OPTIONS FLOW DATA (calculated from live Tradier options chain -- use this to score optionsFlow):',
    '  Call/Put Volume Ratio: ' + optionsFlow.pcVolRatio + 'x  (>1.0 = more calls traded = bullish)',
    '  Call/Put OI Ratio:     ' + optionsFlow.pcOIRatio  + 'x  (>1.0 = more call OI = bullish positioning)',
    '  Call Premium %:        ' + optionsFlow.premiumBias + '%  (% of total $ premium flowing into calls -- >50% bullish)',
    '  Call Vol:              ' + optionsFlow.totalCallVol.toLocaleString() + '  contracts',
    '  Put Vol:               ' + optionsFlow.totalPutVol.toLocaleString()  + '  contracts',
    '  Call OI:               ' + optionsFlow.totalCallOI.toLocaleString()  + '  contracts',
    '  Put OI:                ' + optionsFlow.totalPutOI.toLocaleString()   + '  contracts',
    '  Unusual Call Strikes:  ' + (optionsFlow.unusualCallStrikes.length
      ? optionsFlow.unusualCallStrikes.map(function(s){ return '$'+s.strike+' vol='+s.vol+' OI='+s.oi+' ratio='+s.ratio+'x exp='+s.exp; }).join(' | ')
      : 'none'),
    '  Unusual Put Strikes:   ' + (optionsFlow.unusualPutStrikes.length
      ? optionsFlow.unusualPutStrikes.map(function(s){ return '$'+s.strike+' vol='+s.vol+' OI='+s.oi+' ratio='+s.ratio+'x exp='+s.exp; }).join(' | ')
      : 'none'),
    '  Pre-calculated Flow Score: ' + optionsFlow.flowScore + '/100 (' + optionsFlow.sentiment + ')',
    '',
    'For optionsFlow.value use the sentiment above. For optionsFlow.score use the pre-calculated score above.',
    'Unusual call strikes with high vol/OI ratio indicate aggressive institutional call buying -- weight this HEAVILY as bullish.',
    '',
  ].join('\n') : 'OPTIONS DATA: unavailable (market closed or no Tradier token)\n';

  // ── Bearish trigger: only request full bearishSetup when signals warrant it ──
  // Conditions: overbought RSI, below both EMAs (downtrend), heavy put flow,
  //             near 52w high (distribution zone), or negative MACD
  const rsi = ind.rsi !== null ? parseFloat(ind.rsi) : 50;
  const pctFromHigh = ind.pctFrom52wHigh !== null ? parseFloat(ind.pctFrom52wHigh) : -20;
  const putFlowHeavy = optionsFlow && (optionsFlow.pcVolRatio < 0.8 || optionsFlow.flowScore < 40);
  const bearishTriggered =
    rsi > 65 ||                                    // overbought
    (!ind.priceAboveEma20 && !ind.priceAboveEma50) || // below both EMAs = downtrend
    (ind.macdHist !== null && ind.macdHist < 0 && !ind.priceAboveEma50) || // MACD neg + below 50
    pctFromHigh > -8 ||                            // within 8% of 52w high = distribution zone
    putFlowHeavy;                                  // heavy put flow = smart money bearish

  // ── Short interest context ───────────────────────────────────────────────────
  const shortContext = shortInterest ? [
    'SHORT INTEREST DATA:',
    '  Short % of Float:  ' + (shortInterest.shortPctFloat !== null ? shortInterest.shortPctFloat + '%' : 'N/A') +
      (shortInterest.shortPctFloat >= 20 ? '  ← HIGH -- significant squeeze potential' :
       shortInterest.shortPctFloat >= 10 ? '  ← elevated' : ''),
    '  Days to Cover:     ' + (shortInterest.shortRatio !== null ? shortInterest.shortRatio + ' days' : 'N/A') +
      (shortInterest.shortRatio >= 7 ? '  ← DANGEROUS for shorts' :
       shortInterest.shortRatio >= 5 ? '  ← elevated' : ''),
    '  Squeeze Score:     ' + shortInterest.squeezeScore + '/100 (' + shortInterest.squeezeLabel + ')',
    '  Data as of:        ' + (shortInterest.shortDate || 'recent'),
    '',
    (shortInterest.squeezeScore >= 50 ?
      'HIGH SQUEEZE POTENTIAL: Heavy short interest combined with bullish signals could produce explosive upside move.' :
      'Short interest is not a primary factor for this ticker.'),
    '',
  ].join('\n') : '';

  // ── Earnings context ─────────────────────────────────────────────────────────
  const earningsContext = (function() {
    if (!earnings) return '';
    const lines = [
      '⚠ EARNINGS IN ' + earnings.dte + ' DAYS (' + earnings.date + (earnings.time ? ' ' + earnings.time : '') + '):',
      '  This is a CRITICAL factor that overrides normal technical analysis.',
      '  Options flow and price targets must account for earnings risk.',
    ];
    if (earnings.impliedMove !== null) {
      lines.push('  IMPLIED MOVE (ATM straddle on ' + earnings.straddleExp + '): ±' + earnings.impliedMove + '%');
      lines.push('  This means the options market expects the stock to move ' + earnings.impliedMove + '% in either direction after earnings.');
    }
    if (earnings.dte <= 7) {
      lines.push('  WARNING: Earnings within 7 days -- options premiums are elevated, IV crush risk after report.');
      lines.push('  DO NOT set price targets beyond earnings date without acknowledging binary risk.');
    }
    return lines.join('\n');
  })();

  // ── Dominant expiry from unusual options flow ──────────────────────────────
  // Finds the expiry with the most unusual activity and computes DTE
  // Used to anchor price target timeframe instead of generic "2-4 weeks"
  const expiryContext = (function() {
    if (!optionsFlow) return '';
    const allStrikes = (optionsFlow.unusualCallStrikes || []).concat(optionsFlow.unusualPutStrikes || []);
    if (!allStrikes.length) return '';
    // Tally volume by expiry
    const byExp = {};
    allStrikes.forEach(function(s) {
      if (!s.exp) return;
      byExp[s.exp] = (byExp[s.exp] || 0) + (s.vol || 0);
    });
    const exps = Object.keys(byExp).sort(function(a,b) { return byExp[b]-byExp[a]; });
    if (!exps.length) return '';
    const dominantExp = exps[0];
    const today = new Date(); today.setHours(0,0,0,0);
    const expDate = new Date(dominantExp + 'T00:00:00');
    const dte = Math.round((expDate - today) / (1000 * 60 * 60 * 24));
    if (dte < 0) return '';
    return 'DOMINANT OPTIONS EXPIRY: ' + dominantExp + ' (' + dte + ' days out) -- use this to anchor your price target timeframe, not a generic range.';
  })();

  const bearishSchema = bearishTriggered ? [
    '  "bearishScore": 0-100,',
    '  "bearishSetup": {',
    '    "analysis": "2-3 sentences: why this is a put candidate right now.",',
    '    "putTarget": "$XXX.XX",',
    '    "putTargetBasis": "1 sentence: key support or measured move down.",',
    '    "putStop": "$XXX.XX",',
    '    "putRiskReward": "X.X:1"',
    '  },',
  ] : [
    '  "bearishScore": 0,',
  ];

  const prompt = [
    'You are a quantitative stock analyst. Analyze ticker "' + ticker + '" for momentum signals.',
    'Timeframe: ' + CONFIG.timeframe + '. Volume threshold: ' + CONFIG.volThreshold + 'x average.',
    priceContext,
    techContext,
    optionsContext,
    shortContext,
    earningsContext,
    'Respond ONLY with raw valid JSON. No markdown, no asterisks, no bold, no backticks, no explanation. Just the JSON object:',
    '{',
    '  "companyName": "Full company name",',
    '  "overallScore": 0-100,',
    '  "overallStatus": "bullish|warning|neutral",',
    ...bearishSchema,
    '  "price": "$XXX.XX",',
    '  "change": "+X.X%",',
    '  "signals": {',
    '    "volumeAnalysis": { "value": "e.g. 2.3x avg", "score": 0-100, "status": "bullish|warning|neutral" },',
    '    "trendStrength":  { "value": "0-100",          "score": 0-100, "status": "bullish|warning|neutral" },',
    '    "optionsFlow":    { "value": "BULLISH|MIXED|BEARISH|NEUTRAL", "score": 0-100, "status": "bullish|warning|neutral" }',
    '  },',
    '  "analysis": "2-3 sentence narrative using the live price data above.",',
    '  "priceTarget": "$XXX.XX",',
    '  "priceTargetTimeframe": "e.g. 2-4 weeks, 1-3 months",',
    '  "priceTargetBasis": "1-2 sentences on the technical basis for the target.",',
    '  "stopLoss": "$XXX.XX",',
    '  "riskReward": "X.X:1",',
    ...(earnings ? [
      '  "earningsAnalysis": {',
      '    "daysToEarnings": ' + earnings.dte + ',',
      '    "impliedMove": "±' + (earnings.impliedMove || '?') + '%",',
      '    "optionsSetup": "2 sentences: what the options flow and IV suggest about direction into earnings. Is the street positioned for upside or downside surprise?",',
      '    "earningsRisk": "1 sentence: key risk if earnings disappoint -- what breaks down technically?",',
      '    "tradeApproach": "1 sentence: how to position -- buy before, sell before, straddle, or avoid? Be specific."',
      '  },',
    ] : []),
    '}',
    '',
    'SCORING: overallScore = bullish conviction. bearishScore = bearish conviction (high when: RSI>70 overbought, below EMAs, heavy put flow, near 52w high resistance, MACD negative).',
    (expiryContext ? expiryContext : ''),
  ].join('\n');

  log('info', ticker + ' bearish trigger: ' + (bearishTriggered ?
    'YES (rsi=' + rsi.toFixed(1) + ' pctFromHigh=' + pctFromHigh + ' putFlow=' + putFlowHeavy + ')' :
    'NO -- skipping bearishSetup'));

  const analyzeCtrl = new AbortController();
  const analyzeTid  = setTimeout(function() { analyzeCtrl.abort(); }, 22000);
  let res, data;
  const maxRetries = 3;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': CONFIG.anthropicKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-haiku-4-5-20251001',
          max_tokens: 1400,
          messages: [{ role: 'user', content: prompt }],
        }),
        signal: analyzeCtrl.signal,
      });
    } finally { if (attempt === maxRetries - 1) clearTimeout(analyzeTid); }
    data = await res.json();
    if (res.status === 529 || (data.error && data.error.type === 'overloaded_error')) {
      const wait = (attempt + 1) * 8000; // 8s, 16s, 24s
      log('warn', ticker + ' API overloaded (attempt ' + (attempt+1) + ') -- retrying in ' + (wait/1000) + 's');
      if (attempt < maxRetries - 1) await new Promise(function(r) { setTimeout(r, wait); });
      else throw new Error('API overloaded after ' + maxRetries + ' attempts');
      continue;
    }
    break; // success
  }
  clearTimeout(analyzeTid);
  if (data.error) throw new Error(data.error.message);
  const raw = data.content.map(function(i) { return i.text || ''; }).join('');
  const result = JSON.parse(raw.replace(/```json|```/g, '').replace(/\*\*/g, '').replace(/\*/g, '').replace(/#/g, '').trim());
  // Return both result and livePrice so runScan can use the live price
  return { result, livePrice, optionsFlow, earnings, shortInterest };
}

// \\u2500\\u2500\\u2500 SINGLE TICKER LOOKUP \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
let lastLookupResult = { status: 'idle' };

async function lookupTicker(ticker) {
  lastLookupResult = { status: 'running', ticker };
  log('info', 'Lookup started: ' + ticker);
  try {
    const { result, livePrice } = await analyzeTicker(ticker);
    const liveOverrides = {};
    if (livePrice && livePrice.price) {
      liveOverrides.price  = '$' + Number(livePrice.price).toFixed(2);
      liveOverrides.change = livePrice.change !== null
        ? (parseFloat(livePrice.change) >= 0 ? '+' : '') + parseFloat(livePrice.change).toFixed(2) + '%'
        : '?';
    }
    const score = result.overallScore || 0;
    log('ok', 'Lookup done: ' + ticker + ' score=' + score + ' price=' + (liveOverrides.price||'?') + ' change=' + (liveOverrides.change||'?'));
    const liveVol = (livePrice && livePrice.volRatio)
      ? livePrice.volRatio + 'x avg (' + (livePrice.todayVol ? (livePrice.todayVol/1e6).toFixed(1)+'M' : '?') + ')'
      : null;
    lastLookupResult = { status: 'done', ticker, score, result: { ...result, ...liveOverrides, ...(liveVol ? { vol: liveVol } : {}) }, livePrice, time: new Date().toLocaleTimeString() };
  } catch(err) {
    log('err', 'Lookup failed: ' + ticker + ' -- ' + err.message);
    lastLookupResult = { status: 'error', ticker, error: err.message };
  }
}

let summarizing = false;

// ── ALL STARS ALIGNED checker ────────────────────────────────────────────────
async function checkAllStars() {
  try {
    const mh  = marketHealth;

    // ── Fix 5: Time-of-day filter -- only fire 8am-1pm MT (14:00-19:00 UTC) ──
    const nowUTC = new Date();
    const hourUTC = nowUTC.getUTCHours();
    const minUTC  = nowUTC.getUTCMinutes();
    const totalMins = hourUTC * 60 + minUTC;
    const marketOpenMins  = 14 * 60 + 5;   // 8:05am MT (skip first 5 min noise)
    const marketCloseMins = 19 * 60 + 55;  // 1:55pm MT (skip last 5 min)
    const isGoodTime = nowUTC.getUTCDay() >= 1 && nowUTC.getUTCDay() <= 5 &&
                       totalMins >= marketOpenMins && totalMins <= marketCloseMins;
    if (!isGoodTime) {
      log('info', 'checkAllStars: outside trading window, skipping');
      return [];
    }

    const gexCtx = await fetchGEXContext();
    const gex = gexCtx.gex;
    const cta = gexCtx.cta;

    // Market-level conditions
    const regimeOk  = mh && mh.regimeScore >= 55;
    const vixOk     = mh && mh.indicators && mh.indicators.vix && parseFloat(mh.indicators.vix.price) < 20;
    const gexTrend  = gex && gex.netGEXBillions < -2;
    const aboveFlip = gex && gex.flipPoint && gex.spotPrice > gex.flipPoint;
    // ── Fix 4: CTA threshold -- +10 for STRONG, +25 for ALL STARS ────────────
    const ctaLong10 = cta && cta.composite >= 10;   // STRONG SIGNAL threshold
    const ctaLong25 = cta && cta.composite >= 25;   // ALL STARS threshold
    const dblConf   = gex && gex.conviction && gex.conviction.doubleConfirmed;

    const alerts = [];

    // ── Fix 6: collect ticker GEX in parallel, not sequentially ──────────────
    // Pre-filter to candidates first, then fetch GEX in parallel
    const candidates = lastResults.filter(function(r) {
      if (r.error || !r.score) return false;
      if (r.score < 80) return false;
      // ── Fix 3: robust volume parsing ──────────────────────────────────────
      const volNum = r.volRatio || parseFloat(String(r.vol || '').match(/[\d.]+/) && String(r.vol || '').match(/[\d.]+/)[0]) || 0;
      if (volNum < 1.5) return false;
      if (!r.trend || r.trend < 80) return false;
      return true;
    });

    // Fetch all ticker GEX in parallel (Fix 6)
    const tickerGEXMap = {};
    await Promise.all(candidates.map(async function(r) {
      try {
        const tgRes = await Promise.race([
          fetch(CONFIG.gexAppUrl + '/api/ticker/' + r.ticker, { method: 'POST', headers: { 'Accept': 'application/json' } }),
          new Promise(function(resolve) { setTimeout(function() { resolve(null); }, 10000); }),
        ]);
        if (tgRes && tgRes.ok) {
          const tgJson = await tgRes.json().catch(function() { return null; });
          if (tgJson && !tgJson.error) tickerGEXMap[r.ticker] = tgJson;
        }
      } catch(e) { log('warn', 'AllStars ticker GEX ' + r.ticker + ': ' + e.message); }
    }));

    // Now evaluate each candidate
    for (const r of candidates) {
      const tickerGEX = tickerGEXMap[r.ticker] || null;

      // ── Fix 3: robust volume parsing ──────────────────────────────────────
      const volNum = r.volRatio || parseFloat((String(r.vol || '').match(/[\d.]+/) || ['0'])[0]) || 0;
      const volOk  = volNum >= 1.5;

      // ── Fix 2: RSI -- null = neutral (pass), out of range = fail ──────────
      const rsiVal = r.rsi ? parseFloat(r.rsi) : null;
      const rsiOk  = rsiVal === null || (rsiVal >= 45 && rsiVal <= 72);
      const rsiDisplay = rsiVal !== null ? rsiVal : 'N/A (neutral)';

      const scoreOk    = r.score >= 80;
      const trendOk    = r.trend >= 80;
      const optionsOk  = r.opts && (r.opts.includes('BULL') || r.opts.includes('CALL'));
      const noEarnings = !r.earnings || !r.earnings.earningsSoon;

      // ── Fix 4: use ctaLong10 for STRONG, ctaLong25 for ALL STARS ──────────
      const conditions = [
        { name: 'Score 80+',       met: scoreOk,    value: r.score + '/100' },
        { name: 'Volume 1.5x+',    met: volOk,      value: volNum.toFixed(2) + 'x' },
        { name: 'Trend 80+',       met: trendOk,    value: (r.trend || '--') + '/100' },
        { name: 'Options Bullish', met: optionsOk,  value: r.opts || '--' },
        { name: 'RSI 45-72',       met: rsiOk,      value: rsiDisplay },
        { name: 'No Earnings',     met: noEarnings, value: noEarnings ? 'Clear' : 'RISKY' },
        { name: 'GEX Trending',    met: gexTrend,   value: gex ? gex.netGEXBillions + 'B' : 'N/A' },
        { name: 'Above Flip',      met: aboveFlip,  value: gex ? (gex.spotPrice + ' > ' + gex.flipPoint) : 'N/A' },
        { name: 'CTA Long 10+',    met: ctaLong10,  value: cta ? cta.composite + '' : 'N/A' },
        { name: 'Regime 55+',      met: regimeOk,   value: mh ? mh.regimeScore + '/100' : 'N/A' },
        { name: 'VIX < 20',        met: vixOk,      value: mh && mh.indicators && mh.indicators.vix ? mh.indicators.vix.price : 'N/A' },
      ];

      const metCount  = conditions.filter(function(x) { return x.met; }).length;

      // ALL STARS = all 11 conditions including CTA 10+
      // For true ALL STARS also require CTA 25+
      const fullAlert   = metCount === 11 && ctaLong25;
      // STRONG = 9-10 conditions, core five must be met
      const strongAlert = !fullAlert && metCount >= 9 && scoreOk && volOk && trendOk && gexTrend && aboveFlip;

      if (fullAlert || strongAlert) {
        const level = fullAlert ? 'ALL STARS' : 'STRONG SIGNAL';
        const color = fullAlert ? '#39ff14' : '#ffd166';
        // tickerGEX already fetched in parallel above
        let trade = '';
        const tickerGEX = tickerGEXMap[r.ticker] || null;

        const entryPrice = parseFloat(r.livePrice || r.price || 0).toFixed(2);
        if (tickerGEX && tickerGEX.regime) {
          const nearResist = tickerGEX.topResistance && tickerGEX.topResistance[0];
          const flip = tickerGEX.flipPoint;
          const target = nearResist ? '$' + nearResist.strike : 'next GEX resistance';
          const stop = flip ? '$' + flip + ' (GEX flip)' : '$' + (parseFloat(entryPrice) * 0.98).toFixed(2);
          const entryNum = parseFloat(entryPrice) || 0;
          const rrNum = nearResist && flip && entryNum > flip ?
            ((nearResist.strike - entryNum) / (entryNum - flip)).toFixed(1) : null;
          const rr = rrNum ? rrNum + ':1 R/R' : '';
          // Override STAND ASIDE -- if ticker is in scan it has bullish score, suggest debit spread
          let tradeType = 'BUY CALLS';
          let conv = '';
          if (tickerGEX.conviction) {
            conv = tickerGEX.conviction.conviction + '%';
            // Don't blindly use STAND ASIDE -- ticker passed momentum check so still bullish
            tradeType = (tickerGEX.conviction.tradeType && tickerGEX.conviction.tradeType !== 'STAND ASIDE')
              ? tickerGEX.conviction.tradeType
              : (tickerGEX.regime === 'TRENDING' || tickerGEX.regime === 'MILD TREND' ? 'BUY CALLS (debit spread)' : 'BUY CALLS — caution: ' + tickerGEX.regime + ' regime');
          }
          trade = tradeType + ' | Entry: $' + entryPrice +
            ' | Target: ' + target +
            ' | Stop: ' + stop +
            (rr ? ' | ' + rr : '') +
            (conv ? ' | Conviction: ' + conv : '') +
            ' | ' + tickerGEX.regime + ' (' + (tickerGEX.netGEXBillions >= 0 ? '+' : '') + tickerGEX.netGEXBillions + 'B)';
        } else {
          trade = 'BUY CALLS | Entry: $' + entryPrice + ' | Stop: -2% | (ticker GEX unavailable)';
        }
        alerts.push({
          ticker:     r.ticker,
          level,
          color,
          score:      r.score,
          bearScore:  r.bearishScore || 0,
          price:      parseFloat(r.livePrice || r.price || 0).toFixed(2),
          change:     r.change || '',
          vol:        r.vol || '--',
          trend:      r.trend || '--',
          opts:       r.opts || '--',
          rsi:        r.rsi || '--',
          metCount,
          conditions,
          trade,
          gexRegime:  tickerGEX ? tickerGEX.regime : (gex ? gex.regime : 'N/A'),
          gexNet:     tickerGEX ? tickerGEX.netGEXBillions : (gex ? gex.netGEXBillions : null),
          flipPoint:  tickerGEX ? tickerGEX.flipPoint : (gex ? gex.flipPoint : null),
          tickerResistance: tickerGEX && tickerGEX.topResistance ? tickerGEX.topResistance.slice(0,3) : [],
          tickerSupport:    tickerGEX && tickerGEX.topSupport    ? tickerGEX.topSupport.slice(0,3)    : [],
          callScore:  tickerGEX ? tickerGEX.callScore  : null,
          buyScore:   tickerGEX ? tickerGEX.buyScore   : null,
          ctaScore:   cta ? cta.composite : null,
          ctaState:   cta ? cta.compositeState : null,
          dblConf:    dblConf || false,
          ts:         new Date().toLocaleString('en-US', { timeZone: 'America/Denver', hour12: true }),
          scanDate:   new Date().toISOString().slice(0,10),
        });
        log('ok', level + ' ALIGNED: ' + r.ticker + ' (' + metCount + '/11 conditions) -- ' + trade.slice(0,60));
      }
    }

    lastAllStars = alerts;

    // Add to rolling history (keep last 50 alerts for backtest display)
    if (alerts.length) {
      allStarsHistory = allStarsHistory.concat(alerts).slice(-50);
    }

    return alerts;
  } catch(e) {
    log('warn', 'checkAllStars: ' + e.message);
    return [];
  }
}

// ── Fetch GEX + CTA context from gex-app for scan summary ──────────────────
async function fetchGEXContext() {
  if (!CONFIG.gexAppUrl) return { gex: null, cta: null };
  try {
    const timeout = new Promise(function(res) { setTimeout(function() { res(null); }, 8000); });
    const [gexRes, ctaRes] = await Promise.all([
      Promise.race([
        fetch(CONFIG.gexAppUrl + '/api/gex', { headers: { 'Accept': 'application/json' } }),
        timeout,
      ]),
      Promise.race([
        fetch(CONFIG.gexAppUrl + '/api/cta', { headers: { 'Accept': 'application/json' } }),
        timeout,
      ]),
    ]);
    const gex = (gexRes && gexRes.ok) ? await gexRes.json().catch(function() { return null; }) : null;
    const cta = (ctaRes && ctaRes.ok) ? await ctaRes.json().catch(function() { return null; }) : null;
    if (gex && !gex.loading) log('info', 'GEX context fetched: ' + gex.regime + ' flip:' + gex.flipPoint + ' net:' + gex.netGEXBillions + 'B');
    if (cta && !cta.loading) log('info', 'CTA context fetched: ' + cta.composite + ' (' + cta.compositeState + ')');
    return { gex: (gex && !gex.loading) ? gex : null, cta: (cta && !cta.loading) ? cta : null };
  } catch(e) {
    log('warn', 'fetchGEXContext: ' + e.message);
    return { gex: null, cta: null };
  }
}

async function generateScanSummary() {
  if (!CONFIG.anthropicKey) return;
  if (summarizing) { log('info', 'Summary already running, skipping'); return; }
  summarizing = true;
  try {
    const top = [...lastResults].sort(function(a,b){return (b.score||0)-(a.score||0);}).slice(0,8);
    const entryTop = [...entryResults].sort(function(a,b){return (b.score||0)-(a.score||0);}).slice(0,5);
    const mh  = marketHealth;
    // Fetch GEX + CTA context from gex-app
    const gexCtx = await fetchGEXContext();
    const gexData = gexCtx.gex;
    const ctaData = gexCtx.cta;

    const lines = [
      'You are a sharp, concise market analyst. Write a scan summary in 4 sections using this exact format:',
      '',
      '**Market Regime & Trader Implications:**',
      'Write 2-3 sentences on overall market conditions, what the regime means for position sizing, and key macro risks right now.',
      '',
      '**Top Momentum Plays:**',
      'Write 2-3 sentences covering the highest-scoring momentum tickers. Call out standouts by name with specific data (% move, volume ratio, trend score). Note any laggards.',
      '',
      '**Options & Signals:**',
      'Write 2 sentences on put/call ratio, SKEW, and what institutional positioning implies.',
      '',
      '**Fear/Greed & Tactical Setup:**',
      'Write 1-2 sentences on the current fear/greed composite score, what it implies for the session, and whether a bounce or selloff setup is forming. Only mention if tactical signal is active.',
      '',
      '**Actionable Takeaway:**',
      gexData && gexData.conviction && gexData.conviction.setup !== 'MIXED SIGNALS' ?
        'One clear options trade instruction. MUST integrate GEX conviction signal (' + gexData.conviction.setup + ', ' + gexData.conviction.conviction + '% conviction) with the top momentum ticker. Name entry, target, stop, and structure. Be specific with price levels. If GEX says STAND ASIDE, say so clearly.' :
        'One clear action sentence. Name tickers. If GEX shows MIXED SIGNALS or no data, note that confidence is low and specify what you are waiting for before entering.',
      '',
      'Rules: Use **bold** for section headers exactly as shown. Bold key ticker names inline. No bullet points. No fluff. Plain English paragraphs only. Skip Fear/Greed section if no tactical data available.',
      gexData ? 'CRITICAL: The Actionable Takeaway MUST reference the GEX regime (' + gexData.regime + ') and flip point (' + (gexData.flipPoint || 'N/A') + '). A trade against the GEX regime should only be taken with strong momentum confirmation.' : '',
      ctaData ? 'CRITICAL: CTA composite is ' + ctaData.composite + ' (' + ctaData.compositeState + '). If CTAs are crowded long and GEX is trending, that is the highest conviction long setup. If CTAs are short and GEX is trending, highest conviction short.' : '',
      '',
      '=== MARKET HEALTH ===',
      mh ? ('Regime: ' + mh.regimeLabel + ' (' + mh.regimeScore + '/100)') : 'Market health: unavailable',
    ];
    if (mh && mh.indicators) {
      const ind = mh.indicators;
      if (ind.vix)    lines.push('VIX: ' + (ind.vix.price||'?') + ' -- ' + (ind.vix.signal||''));
      if (ind.spy)    lines.push('SPY: $' + (ind.spy.price||'?') + ' ' + (ind.spy.signal||''));
      if (ind.rsi)    lines.push('SPY RSI: ' + (ind.rsi.value||'?') + ' -- ' + (ind.rsi.signal||''));
      if (ind.hyg)    lines.push('Credit: ' + (ind.hyg.signal||''));
      if (ind.pcLive) lines.push('P/C Ratio: ' + (ind.pcLive.ratio||'?') + ' -- ' + (ind.pcLive.signal||''));
      if (ind.pcLive) lines.push('Live P/C: ' + (ind.pcLive.ratio||'?') + ' -- ' + (ind.pcLive.signal||''));
      if (ind.skew)   lines.push('SKEW: ' + (ind.skew.value||'?') + ' -- ' + (ind.skew.signal||''));
      if (mh.bottomAlert) lines.push('ALERT: ' + mh.bottomAlert);
      if (mh.regimeFactors && mh.regimeFactors.length) lines.push('Factors: ' + mh.regimeFactors.join(', '));
    }
    // Momentum watchlist
    lines.push('');
    lines.push('=== MOMENTUM WATCHLIST (' + CONFIG.watchlist.length + ' tickers) ===');
    lines.push('Configured: ' + CONFIG.watchlist.join(', '));
    if (top.length) {
      lines.push('-- Latest scan results (top 8 by score) --');
      top.forEach(function(r) {
        if (r.error) return;
        lines.push(r.ticker + ': ' + (r.score||0) + '/100 -- $' + (r.price||'?') + ' ' + (r.change||'') +
          ' | Vol: ' + (r.vol||'?') + ' | Trend: ' + (r.trend||'?') + '/100 | Options: ' + (r.opts||'?'));
        if (r.analysis) lines.push('  ' + r.analysis.slice(0, 140));
      });
    } else {
      lines.push('(No scan results yet -- run a momentum scan for ticker analysis)');
    }

    // Entry watchlist
    lines.push('');
    lines.push('=== VALUE ENTRY WATCH (' + (CONFIG.entryWatchlist||[]).length + ' tickers) ===');
    if ((CONFIG.entryWatchlist||[]).length) {
      (CONFIG.entryWatchlist||[]).forEach(function(e) {
        var zone = (e.entryZoneLow && e.entryZoneHigh) ? ' | Zone: $' + e.entryZoneLow + '-$' + e.entryZoneHigh : '';
        var notes = e.notes ? ' | ' + e.notes.slice(0, 60) : '';
        lines.push(e.ticker + zone + notes);
      });
    }
    if (entryTop.length) {
      lines.push('-- Latest scan results (top 5 by score) --');
      entryTop.forEach(function(r) {
        if (r.error) return;
        lines.push(r.ticker + ': ' + (r.score||0) + '/100 -- $' + (r.price||'?') +
          ' | Zone: $' + (r.low||'?') + '-$' + (r.high||'?') + ' | Status: ' + (r.status||'?'));
        if (r.summary) lines.push('  ' + r.summary.slice(0, 120));
      });
    } else {
      lines.push('(No entry scan results yet -- run Value Entry Watch scan for analysis)');
    }
    if (uoaResults.length) {
      lines.push('');
      lines.push('=== UNUSUAL OPTIONS ACTIVITY ===');
      uoaResults.slice(0, 5).forEach(function(u) {
        lines.push(u.ticker + ' ' + u.type + ' $' + u.strike + ' exp:' + u.expiry +
          ' | Score:' + u.score + ' | Vol:' + u.vol + ' | Ratio:' + u.ratioStr + 'x | Premium:$' + u.premiumK + 'K | ' + u.sentiment);
      });
    }

    // ── GEX + CTA Context ─────────────────────────────────────────────────────
    if (gexData) {
      lines.push('');
      lines.push('=== GEX (GAMMA EXPOSURE) — SPX + SPY COMBINED ===');
      lines.push('Regime: ' + gexData.regime + ' — ' + gexData.regimeDesc);
      lines.push('Net GEX: ' + (gexData.netGEXBillions >= 0 ? '+' : '') + gexData.netGEXBillions + 'B');
      lines.push('SPX Spot: ' + gexData.spotPrice);
      lines.push('GEX Flip Point: ' + (gexData.flipPoint || 'N/A') + (gexData.flipPoint ? ' (' + (gexData.flipPoint > gexData.spotPrice ? '+' : '') + (gexData.flipPoint - gexData.spotPrice).toFixed(0) + ' pts from spot)' : ''));
      if (gexData.topResistance && gexData.topResistance.length) {
        lines.push('Key Resistance: ' + gexData.topResistance.slice(0,3).map(function(s) { return s.strike + ' (+$' + Math.round(s.netGEX/1e6) + 'M)'; }).join(', '));
      }
      if (gexData.topSupport && gexData.topSupport.length) {
        lines.push('Key Support: ' + gexData.topSupport.slice(0,3).map(function(s) { return s.strike + ' ($' + Math.round(s.netGEX/1e6) + 'M)'; }).join(', '));
      }
      if (gexData.marketContext) {
        const mc = gexData.marketContext;
        if (mc.expectedMoves && mc.expectedMoves[0]) {
          const em = mc.expectedMoves[0];
          lines.push('0DTE Expected Move: +/-' + em.emPoints + ' pts | Range: ' + em.loTarget + ' to ' + em.hiTarget);
        }
        if (mc.fomcToday) lines.push('HIGH IMPACT: FOMC DAY — no naked positions, debit spreads only');
      }
      if (gexData.conviction) {
        const cv = gexData.conviction;
        lines.push('GEX Conviction Signal: ' + cv.setup + ' (' + cv.conviction + '%) — ' + cv.tradeType);
        lines.push('Entry: ' + cv.entry);
        lines.push('Target: ' + cv.target);
        lines.push('Stop: ' + cv.stop);
        lines.push('Structure: ' + cv.structure);
        if (cv.doubleConfirmed) lines.push('DOUBLE CONFIRMED: GEX level aligns with CTA trigger — highest conviction');
      }
    }
    if (ctaData) {
      lines.push('');
      lines.push('=== CTA (TREND-FOLLOWER) POSITIONING ===');
      lines.push('Composite Score: ' + (ctaData.composite > 0 ? '+' : '') + ctaData.composite + ' (' + ctaData.compositeState + ')');
      lines.push('Interpretation: ' + ctaData.interpretation);
      if (ctaData.triggers && ctaData.triggers.length) {
        lines.push('Nearest SPY MA Triggers:');
        ctaData.triggers.slice(0, 3).forEach(function(t) {
          lines.push('  ' + t.lookback + 'd MA at $' + t.level + ' (' + (t.distancePct >= 0 ? '+' : '') + t.distancePct + '% away) — break = ~$' + t.estimatedFlowB + 'B ' + (t.direction === 'sell_trigger' ? 'SELLING' : 'BUYING'));
        });
      }
    }

    // ── Fear/Greed Tactical Scanner ──────────────────────────────────────────
    if (lastTactical && !lastTactical.loading) {
      lines.push('');
      lines.push('=== FEAR/GREED TACTICAL SCANNER ===');
      lines.push('Composite Score: ' + lastTactical.compositeScore + '/100 -- ' + lastTactical.compositeLabel);
      if (lastTactical.tacticalSignal) lines.push('SIGNAL: ' + lastTactical.tacticalSignal);
      if (lastTactical.components && lastTactical.components.length) {
        const topFear  = lastTactical.components.filter(function(x){return x.score<=25;}).map(function(x){return x.name+': '+x.score+' ('+x.label+')';});
        const topGreed = lastTactical.components.filter(function(x){return x.score>=75;}).map(function(x){return x.name+': '+x.score+' ('+x.label+')';});
        if (topFear.length)  lines.push('Fear signals: ' + topFear.join(' | '));
        if (topGreed.length) lines.push('Greed signals: ' + topGreed.join(' | '));
      }
      if (lastTactical.aiSummary) lines.push('Tactical AI: ' + lastTactical.aiSummary.slice(0, 200));
      lines.push('As of: ' + (lastTactical.ts || 'unknown'));
    }

    const ctrl = new AbortController();
    const tid  = setTimeout(function() { ctrl.abort(); }, 20000);
    try {
      const sRes = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': CONFIG.anthropicKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 900,
          messages: [{ role: 'user', content: lines.join('\n') }] }),
        signal: ctrl.signal,
      });
      clearTimeout(tid);
      const sData = await sRes.json();
      const summary = (sData.content && sData.content[0] && sData.content[0].text || '').trim();
      if (summary) {
        lastScanSummary = { text: summary, ts: new Date().toLocaleString('en-US', { timeZone: 'America/Denver' }) };
        log('ok', 'Scan summary generated');
        saveSettings();
        if (CONFIG.pushoverToken && CONFIG.pushoverUser) {
          await sendPushover('SIGNAL Scan Summary -- ' + lastScanSummary.ts, summary, 0);
        }
      }
    } finally { clearTimeout(tid); }
  } catch(e) {
    log('warn', 'generateScanSummary failed: ' + e.message);
  } finally {
    summarizing = false;
  }
}

async function runScan() {
  if (!CONFIG.anthropicKey) CONFIG.anthropicKey = env('ANTHROPIC_API_KEY');
  if (!CONFIG.pushoverUser)  CONFIG.pushoverUser  = env('PUSHOVER_USER_KEY');
  if (!CONFIG.pushoverToken) CONFIG.pushoverToken = env('PUSHOVER_APP_TOKEN');
  if (!CONFIG.polygonKey)    CONFIG.polygonKey    = env('POLYGON_API_KEY');

  if (!CONFIG.anthropicKey) { log('err', 'ANTHROPIC_API_KEY not set -- scan aborted'); return; }
  if (scanRunning) { log('warn', 'Scan already running'); return; }

  scanRunning = true;
  const timestamp = new Date().toLocaleString('en-US', { timeZone: 'America/Denver', hour12: true }) + ' MDT';
  lastScan = timestamp;
  scanCount++;
  lastResults = [];
  log('info', '== Scan ' + scanCount + ' started -- ' + CONFIG.watchlist.length + ' tickers ==');

  let alertsSent = 0;

  // Pre-fetch P/C ONCE for entire scan -- caches result (incl. null) for 30 min
  // Prevents 4 Tradier calls × N tickers = massive slowdown when market is closed
  try { await fetchPutCallRatio('SPY'); log('info', 'P/C prefetch done: ' + (_cboePCCache ? _cboePCCache.ratio : 'unavailable')); }
  catch(e) { log('info', 'P/C prefetch skipped: ' + e.message); }

  try {
  for (const ticker of CONFIG.watchlist) {
    log('info', 'Analyzing ' + ticker + '...');
    try {
      const tickerTimeout = new Promise(function(_, rej) {
        setTimeout(function() { rej(new Error('ticker timeout after 25s')); }, 25000);
      });
      const { result, livePrice, optionsFlow: tickerFlow, earnings: tickerEarnings, shortInterest } = await Promise.race([
        analyzeTicker(ticker),
        tickerTimeout,
      ]);
      const score = result.overallScore || 0;
      const vol   = (livePrice && livePrice.volRatio)
        ? livePrice.volRatio + 'x avg (' + (livePrice.todayVol ? (livePrice.todayVol/1e6).toFixed(1)+'M' : '?') + ')'
        : (result.signals && result.signals.volumeAnalysis ? result.signals.volumeAnalysis.value : '?');
      const trend = result.signals && result.signals.trendStrength  ? result.signals.trendStrength.score  : '?';
      const opts  = result.signals && result.signals.optionsFlow    ? result.signals.optionsFlow.value    : '?';

      const bearishScore = result.bearishScore || 0;
      log(score >= CONFIG.alertThreshold || bearishScore >= CONFIG.bearAlertThreshold ? 'ok' : 'info',
        ticker.padEnd(6) + ' Bull: ' + String(score).padStart(3) +
        ' Bear: ' + String(bearishScore).padStart(3) +
        ' | Vol: ' + String(vol).padEnd(6) +
        ' | Trend: ' + String(trend).padEnd(3) + '/100' +
        ' | Options: ' + opts);

      // Always override with live price -- spread result first, then live values on top
      const liveOverrides = {};
      if (livePrice && livePrice.price) {
        liveOverrides.price  = '$' + Number(livePrice.price).toFixed(2);
        liveOverrides.change = livePrice.change !== null
          ? (parseFloat(livePrice.change) >= 0 ? '+' : '') + parseFloat(livePrice.change).toFixed(2) + '%'
          : '?';
        log('info', ticker + ' live override -- price:' + liveOverrides.price + ' change:' + liveOverrides.change);
      }
      // P/C ratio already fetched once before this loop -- use cached value
      const pcRatio = _cboePCCache || null;

      lastResults.push({ ticker, score, bearishScore: result.bearishScore||0, livePrice, ...result, ...liveOverrides, vol, trend, opts, pcRatio, optionsFlow: tickerFlow || null, earnings: tickerEarnings || null, shortInterest: shortInterest || null });

      // Save incrementally so browser can show results as each ticker completes
      try { fs.writeFileSync(RESULTS_FILE, JSON.stringify({ lastScan, results: lastResults, scanRunning: true }, null, 2)); } catch(e) {}

      // Rate-limit guard: 2s between tickers to avoid Anthropic 529 overloaded
      await new Promise(function(r) { setTimeout(r, 2000); });

      if (score >= CONFIG.alertThreshold && CONFIG.pushoverToken && CONFIG.pushoverUser) {
        const pcRatio = lastResults[lastResults.length - 1] && lastResults[lastResults.length - 1].pcRatio;
        // Derive volume score/status from real live ratio instead of Claude's response
        const liveRatio   = livePrice && livePrice.volRatio ? parseFloat(livePrice.volRatio) : null;
        const volScore    = liveRatio ? Math.min(100, Math.round(50 + (liveRatio - 1) * 20)) : (result.signals && result.signals.volumeAnalysis ? result.signals.volumeAnalysis.score  : '?');
        const volStatus   = liveRatio ? (liveRatio >= 2 ? 'bullish' : liveRatio >= 1 ? 'neutral' : 'bearish') : (result.signals && result.signals.volumeAnalysis ? result.signals.volumeAnalysis.status : '?');
        const trendScore  = result.signals && result.signals.trendStrength  ? result.signals.trendStrength.score   : '?';
        const trendStatus = result.signals && result.signals.trendStrength  ? result.signals.trendStrength.status  : '?';
        const optsScore   = result.signals && result.signals.optionsFlow    ? result.signals.optionsFlow.score     : '?';
        const optsStatus  = result.signals && result.signals.optionsFlow    ? result.signals.optionsFlow.status    : '?';

        const title = 'SIGNAL ' + ticker + ' \\u2014 ' + score + '/100';
        const bodyLines = [
          result.companyName || ticker,
          'Price: ' + (result.price || '?') + '   Change: ' + (result.change || '?'),
          'Status: ' + (result.overallStatus || '?').toUpperCase(),
          '',
          'SCORE: ' + score + '/100',
          '\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500',
          'Volume:  ' + vol + ' (score: ' + volScore + '/100, ' + volStatus + ')',
          'Trend:   ' + trend + '/100 (score: ' + trendScore + '/100, ' + trendStatus + ')',
          'Options: ' + opts + ' (score: ' + optsScore + '/100, ' + optsStatus + ')',
        ];

        if (result.priceTarget) {
          bodyLines.push('');
          bodyLines.push('Target:   ' + result.priceTarget + (result.priceTargetTimeframe ? '  (' + result.priceTargetTimeframe + ')' : ''));
          if (result.stopLoss)         bodyLines.push('Stop:     ' + result.stopLoss);
          if (result.riskReward)       bodyLines.push('R/R:      ' + result.riskReward);
          if (result.priceTargetBasis) { bodyLines.push(''); bodyLines.push(result.priceTargetBasis); }
        }

        bodyLines.push('');
        bodyLines.push(result.analysis || '');

        const pr = await sendPushover(title, bodyLines.join('\n'), score >= 90 ? 1 : 0);
        if (pr.status === 1) { alertsSent++; }
      }
      // Bearish Pushover alert
      const bearishScore2 = result.bearishScore || 0;
      if (bearishScore2 >= CONFIG.bearAlertThreshold && CONFIG.pushoverToken && CONFIG.pushoverUser) {
        const bs = result.bearishSetup || {};
        const bearTitle = 'BEAR SIGNAL ' + ticker + ' \u2014 ' + bearishScore2 + '/100';
        const bearLines = [
          (result.companyName || ticker) + ' -- PUT OPPORTUNITY',
          'Price: ' + (result.price || '?') + '   Change: ' + (result.change || '?'),
          'Bearish Score: ' + bearishScore2 + '/100',
          '',
          bs.analysis || result.analysis || '',
          '',
          bs.putTarget ? 'Put Target: ' + bs.putTarget : '',
          bs.putStop   ? 'Stop:       ' + bs.putStop   : '',
          bs.putRiskReward ? 'R/R:    ' + bs.putRiskReward : '',
          bs.putTargetBasis ? '' : '',
          bs.putTargetBasis || '',
        ].filter(function(l){ return l !== undefined; });
        const pr2 = await sendPushover(bearTitle, bearLines.join('\n'), bearishScore2 >= 90 ? 1 : 0);
        if (pr2.status === 1) { alertsSent++; }
      }
      await new Promise(function(r) { setTimeout(r, 600); });
    } catch(err) {
      log('err', ticker + ' -- ' + err.message);
      lastResults.push({ ticker, score: 0, error: err.message });
      try { fs.writeFileSync(RESULTS_FILE, JSON.stringify({ lastScan, results: lastResults, scanRunning: true }, null, 2)); } catch(e) {}
    }
  }
  log('ok', '== Scan done -- ' + alertsSent + ' alerts sent ==');
  try {
    fs.writeFileSync(RESULTS_FILE, JSON.stringify({ lastScan, results: lastResults, scanRunning: false }, null, 2));
    log('info', 'Results saved to disk (' + lastResults.length + ' tickers)');
  } catch(e) { log('warn', 'Could not save results: ' + e.message); }

  await checkAllStars();
  await generateScanSummary();

  } catch(scanErr) {
    log('err', 'Scan outer error: ' + scanErr.message);
  } finally {
    scanRunning = false;
  }
}

// \\u2500\\u2500\\u2500 MARKET HEALTH DASHBOARD \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
async function fetchMarketHealth() {
  if (marketHealthRunning) { log('warn', 'MH already running -- skipping duplicate call'); return; }
  marketHealthRunning = true;
  log('info', '== Market Health fetch ==');
  const MH_TIMEOUT = 14000; // 14s per-fetch timeout -- FRED can be slow
  const data = {};

  // \\u2500\\u2500 Helper: fetch with timeout \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
  async function mhFetch(url, opts) {
    const ctrl = new AbortController();
    const tid  = setTimeout(function() { ctrl.abort(); }, MH_TIMEOUT);
    try {
      const res = await fetch(url, Object.assign({}, opts || {}, { signal: ctrl.signal }));
      clearTimeout(tid);
      return res;
    } catch(e) { clearTimeout(tid); throw e; }
  }

  // \\u2500\\u2500 Phase 1: Run ALL independent fetches in parallel \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
  // Each returns a key+value or null on failure -- nothing blocks anything else
  const tasks = {

    // Equity snapshots
    SPY_snap:  (async function() { try { const r = await fetchSnapshotOnly('SPY');  return r && r.price ? { key:'SPY_snap',  val: r } : null; } catch(e) { return null; } })(),
    QQQ:       (async function() { try { const r = await fetchSnapshotOnly('QQQ');  return r && r.price ? { key:'QQQ',  val: r } : null; } catch(e) { return null; } })(),
    HYG:       (async function() { try { const r = await fetchSnapshotOnly('HYG');  return r && r.price ? { key:'HYG',  val: r } : null; } catch(e) { return null; } })(),
    JNK:       (async function() { try { const r = await fetchSnapshotOnly('JNK');  return r && r.price ? { key:'JNK',  val: r } : null; } catch(e) { return null; } })(),
    IWM:       (async function() { try { const r = await fetchSnapshotOnly('IWM');  return r && r.price ? { key:'IWM',  val: r } : null; } catch(e) { return null; } })(),
    TLT:       (async function() { try { const r = await fetchSnapshotOnly('TLT');  return r && r.price ? { key:'TLT',  val: r } : null; } catch(e) { return null; } })(),
    LQD:       (async function() { try { const r = await fetchSnapshotOnly('LQD');  if (r && r.price) { log('info', 'MH LQD: ' + r.price + ' chg:' + r.change + '%'); return { key:'LQD', val: r }; } return null; } catch(e) { log('warn','LQD fetch: '+e.message); return null; } })(),
    IEF:       (async function() { try { const r = await fetchSnapshotOnly('IEF');  if (r && r.price) { log('info', 'MH IEF: ' + r.price + ' chg:' + r.change + '%'); return { key:'IEF', val: r }; } return null; } catch(e) { log('warn','IEF fetch: '+e.message); return null; } })(),
    IEI:       (async function() { try { const r = await fetchSnapshotOnly('IEI');  if (r && r.price) { log('info', 'MH IEI: ' + r.price + ' chg:' + r.change + '%'); return { key:'IEI', val: r }; } return null; } catch(e) { log('warn','IEI fetch: '+e.message); return null; } })(),
    VIXY:      (async function() {
      // Alpaca primary (real-time IEX), Tradier fallback
      try {
        const r = await fetchSnapshotOnly('VIXY');
        if (r && r.price) { log('info', 'MH VIXY (Alpaca): ' + r.price); return { key: 'VIXY', val: { price: r.price, change: r.change } }; }
      } catch(e) { log('warn', 'VIXY Alpaca: ' + e.message); }
      if (CONFIG.tradierToken) {
        try {
          const r = await mhFetch('https://api.tradier.com/v1/markets/quotes?symbols=VIXY', { headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' } });
          if (r.ok) { const j = await r.json(); const q = j.quotes && j.quotes.quote; if (q && q.last) { log('info', 'MH VIXY (Tradier fallback): ' + q.last); return { key: 'VIXY', val: { price: parseFloat(q.last).toFixed(2), change: q.prevclose > 0 ? ((q.last - q.prevclose) / q.prevclose * 100).toFixed(2) : null } }; } }
        } catch(e) { log('warn', 'VIXY Tradier: ' + e.message); }
      }
      return null;
    })(),
    VIXM:      (async function() {
      // Alpaca primary (real-time IEX), Tradier fallback
      try {
        const r = await fetchSnapshotOnly('VIXM');
        if (r && r.price) { log('info', 'MH VIXM (Alpaca): ' + r.price); return { key: 'VIXM', val: { price: r.price, change: r.change } }; }
      } catch(e) { log('warn', 'VIXM Alpaca: ' + e.message); }
      if (CONFIG.tradierToken) {
        try {
          const r = await mhFetch('https://api.tradier.com/v1/markets/quotes?symbols=VIXM', { headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' } });
          if (r.ok) { const j = await r.json(); const q = j.quotes && j.quotes.quote; if (q && q.last) { log('info', 'MH VIXM (Tradier fallback): ' + q.last); return { key: 'VIXM', val: { price: parseFloat(q.last).toFixed(2), change: q.prevclose > 0 ? ((q.last - q.prevclose) / q.prevclose * 100).toFixed(2) : null } }; } }
        } catch(e) { log('warn', 'VIXM Tradier: ' + e.message); }
      }
      return null;
    })(),
    MOVE:      (async function() {
      // MOVE index (ICE BofA bond vol) -- try Stooq free feed first
      try {
        const res = await mhFetch('https://stooq.com/q/d/l/?s=move&i=d', { headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (res.ok) {
          const txt = await res.text();
          const valid = txt.trim().split('\n').filter(function(l) {
            if (!/^\d{4}-\d{2}-\d{2}/.test(l)) return false;
            const cols = l.split(',');
            return cols[4] && cols[4].trim() !== '' && !isNaN(parseFloat(cols[4]));
          });
          if (valid.length >= 2) {
            const last = valid[valid.length-1].split(',');
            const prev = valid[valid.length-2].split(',');
            const mv = parseFloat(last[4]), mvp = parseFloat(prev[4]);
            const mc = mvp > 0 ? ((mv - mvp) / mvp * 100).toFixed(2) : null;
            log('info', 'MH MOVE (Stooq): ' + mv);
            return { key: 'MOVE', val: { price: mv.toFixed(1), change: mc, source: 'Stooq', date: last[0] } };
          }
        }
      } catch(e) { log('warn', 'MOVE Stooq: ' + e.message); }
      // Fallback: Tradier $MOVE
      if (CONFIG.tradierToken) {
        try {
          const res = await mhFetch('https://api.tradier.com/v1/markets/quotes?symbols=$MOVE', {
            headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' }
          });
          if (res.ok) {
            const j = await res.json();
            const q = j.quotes && j.quotes.quote;
            if (q && q.last && parseFloat(q.last) > 0) {
              const mp = parseFloat(q.last), mpr = parseFloat(q.prevclose || q.last);
              const mc = mpr > 0 ? ((mp - mpr) / mpr * 100).toFixed(2) : null;
              log('info', 'MH MOVE (Tradier): ' + mp);
              return { key: 'MOVE', val: { price: mp.toFixed(1), change: mc, source: 'Tradier' } };
            }
          }
        } catch(e) { log('warn', 'MOVE Tradier: ' + e.message); }
      }
      return null;
    })(),

    // SPY full (RSI/EMA for scoring)
    SPY_full:  (async function() { try { const r = await fetchLivePrice('SPY'); return r && r.price ? { key:'SPY_full', val: r } : null; } catch(e) { return null; } })(),

    // VIX -- Tradier primary
    VIX: (async function() {
      if (CONFIG.tradierToken) {
        try {
          const res = await mhFetch('https://api.tradier.com/v1/markets/quotes?symbols=VIX', { headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' } });
          if (res.ok) {
            const j = await res.json();
            const q = j.quotes && j.quotes.quote;
            if (q && q.last) {
              const vp = parseFloat(q.last), vpr = parseFloat(q.prevclose || q.last);
              const chg = vpr > 0 ? ((vp - vpr) / vpr * 100).toFixed(2) : null;
              log('info', 'MH VIX (Tradier): ' + vp + ' chg:' + chg + '%');
              return { key: 'VIX', val: { price: vp.toFixed(2), change: chg, source: 'Tradier-spot' } };
            }
          }
        } catch(e) { log('warn', 'MH VIX Tradier: ' + e.message); }
      }
      // AV fallback
      if (CONFIG.alphaVantageKey) {
        try {
          const res = await mhFetch('https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=VIX&apikey=' + CONFIG.alphaVantageKey);
          if (res.ok) {
            const j = await res.json();
            const gq = j['Global Quote'];
            if (gq && gq['05. price']) {
              const vp = parseFloat(gq['05. price']);
              const chg = parseFloat((gq['10. change percent']||'0').replace('%',''));
              log('info', 'MH VIX (AV): ' + vp);
              return { key: 'VIX', val: { price: vp.toFixed(2), change: chg.toFixed(2), source: 'AV' } };
            }
          }
        } catch(e) { log('warn', 'MH VIX AV: ' + e.message); }
      }
      // Polygon fallback for VIX (I:VIX)
      if (CONFIG.polygonKey) {
        try {
          const res = await mhFetch('https://api.polygon.io/v2/aggs/ticker/I%3AVIX/prev?adjusted=true&apiKey=' + CONFIG.polygonKey);
          if (res.ok) {
            const j = await res.json();
            const r = j.results && j.results[0];
            if (r && r.c) {
              log('info', 'MH VIX (Polygon prev close): ' + r.c);
              return { key: 'VIX', val: { price: parseFloat(r.c).toFixed(2), change: null, source: 'Polygon-prev' } };
            }
          }
        } catch(e) { log('warn', 'MH VIX Polygon: ' + e.message); }
      }
      // Last resort: VIXY as directional proxy only -- clearly labeled
      try {
        const r = await fetchSnapshotOnly('VIXY');
        if (r && r.price) {
          log('info', 'MH VIX (VIXY directional only): ' + r.price);
          return { key: 'VIX', val: { price: null, change: r.change, source: 'VIXY-directional', vixyPrice: parseFloat(r.price) } };
        }
      } catch(e) { log('warn', 'MH VIX VIXY: ' + e.message); }
      return null;
    })(),

    // DXY -- Tradier EUR/USD (real-time) → AV → FRED daily
    DXY: (async function() {
      // Source 1: Tradier forex quote (real-time, uses existing token)
      if (CONFIG.tradierToken) {
        try {
          const res = await mhFetch('https://api.tradier.com/v1/markets/quotes?symbols=EUR/USD', {
            headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' }
          });
          if (res.ok) {
            const j = await res.json();
            const q = j.quotes && j.quotes.quote;
            if (q && q.last) {
              const eurUsd = parseFloat(q.last);
              const dxy = parseFloat((110.01 / Math.pow(eurUsd, 0.576)).toFixed(2));
              const prevEur = parseFloat(q.prevclose || q.last);
              const prevDxy = parseFloat((110.01 / Math.pow(prevEur, 0.576)).toFixed(2));
              const chg = parseFloat((dxy - prevDxy).toFixed(2));
              log('info', 'MH DXY (Tradier EUR/USD=' + eurUsd.toFixed(4) + '): ~' + dxy);
              return { key: 'DXY', val: { price: dxy.toFixed(2), change: chg.toFixed(2), source: 'Tradier-realtime' } };
            }
          }
        } catch(e) { log('warn', 'MH DXY Tradier: ' + e.message); }
      }
      // Source 2: AV EUR/USD
      if (CONFIG.alphaVantageKey) {
        try {
          const res = await mhFetch('https://www.alphavantage.co/query?function=CURRENCY_EXCHANGE_RATE&from_currency=EUR&to_currency=USD&apikey=' + CONFIG.alphaVantageKey);
          if (res.ok) {
            const j = await res.json();
            const rate = j['Realtime Currency Exchange Rate'];
            if (rate && rate['5. Exchange Rate']) {
              const eurUsd = parseFloat(rate['5. Exchange Rate']);
              const dxy = parseFloat((110.01 / Math.pow(eurUsd, 0.576)).toFixed(2));
              log('info', 'MH DXY (AV EUR/USD=' + eurUsd.toFixed(4) + '): ~' + dxy);
              return { key: 'DXY', val: { price: dxy.toFixed(2), change: null, source: 'AV-realtime', date: (rate['6. Last Refreshed']||'').slice(0,10) } };
            }
          }
        } catch(e) { log('warn', 'MH DXY AV: ' + e.message); }
      }
      try {
        const res = await mhFetch('https://fred.stlouisfed.org/graph/fredgraph.csv?id=DTWEXBGS', { headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (res.ok) {
          const txt = await res.text();
          const valid = txt.trim().split('\n').filter(function(l) { if (!/^\d{4}-\d{2}-\d{2}/.test(l)) return false; const v = l.split(',')[1]; return v && v.trim() !== '.' && !isNaN(parseFloat(v)); });
          if (valid.length >= 2) {
            const last = valid[valid.length-1].split(','), prev = valid[valid.length-2].split(',');
            const p = parseFloat(last[1]), pv = parseFloat(prev[1]);
            const chg = parseFloat((((p-pv)/pv)*100).toFixed(2));
            log('info', 'MH DXY (FRED): ' + p);
            return { key: 'DXY', val: { price: p.toFixed(2), change: chg.toFixed(2), date: last[0], source: 'FRED-daily' } };
          }
        }
      } catch(e) { log('warn', 'MH DXY FRED: ' + e.message); }
      return null;
    })(),

    // Put/Call -- use Tradier SPY cache (prefetched before scan loop)
    // CBOE equity P/C (CPCE) is not available via Polygon free/AV/Tradier quotes
    PC: (async function() {
      // _cboePCCache is populated by the prefetch at startup and by PC_TRADIER task
      // Use it here so both rows show something consistent
      // After market hours use _pcTradierLastKnown
      const r = _pcTradierLastKnown || _cboePCCache;
      if (r && r.ratio) {
        const ratio = parseFloat(r.ratio.toFixed(2));
        const sentiment = ratio > 1.2 ? 'BEARISH' : ratio < 0.65 ? 'BULLISH' : 'NEUTRAL';
        const date = r.date || r.expiry || new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York' });
        return { key: 'PC', val: { ratio, prevRatio: ratio, change: 0, date, sentiment, source: 'Tradier-SPY' } };
      }
      return null;
    })(),

    // Put/Call -- Tradier live SPY options chain (intraday)
    PC_TRADIER: (async function() {
      try {
        const r = await fetchPutCallRatio('SPY');
        if (r && r.ratio) {
          _pcTradierLastKnown = r;  // store for after-hours use
          log('info', 'MH Tradier P/C: ' + r.ratio);
          return { key: 'PC_TRADIER', val: r };
        }
      } catch(e) { log('warn', 'MH Tradier P/C: ' + e.message); }
      // Market closed -- use last known, or fall back to _cboePCCache from prefetch
      const fallback = _pcTradierLastKnown || _cboePCCache;
      if (fallback) {
        log('info', 'MH Tradier P/C: using last known ' + fallback.ratio + ' (market closed)');
        return { key: 'PC_TRADIER', val: Object.assign({}, fallback, { stale: true }) };
      }
      return null;
    })(),

    // HY OAS -- FRED primary (OAS data), ETF proxy used in analysis
    FRED_OAS: (async function() {
      try {
        const res = await mhFetch('https://fred.stlouisfed.org/graph/fredgraph.csv?id=BAMLH0A0HYM2', { headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (res.ok) {
          const txt = await res.text();
          const lines = txt.trim().split('\n').filter(function(l) { return /^\d{4}-\d{2}-\d{2}/.test(l); });
          if (lines.length >= 2) {
            const last = lines[lines.length-1].split(','), prev = lines[lines.length-2].split(',');
            const spread = parseFloat((parseFloat(last[1])*100).toFixed(1));
            const prevSp = parseFloat((parseFloat(prev[1])*100).toFixed(1));
            if (!isNaN(spread) && spread > 0) {
              log('info', 'FRED HY OAS: ' + spread + 'bps date:' + last[0]);
              return { key: 'FRED_OAS', val: { spread, prevSpread: prevSp, change: parseFloat((spread-prevSp).toFixed(1)), date: last[0], source: 'FRED' } };
            }
          }
        }
      } catch(e) { log('warn', 'FRED OAS: ' + e.message); }
      return null;
    })(),

    // SKEW
    SKEW: (async function() {
      try {
        const res = await mhFetch('https://cdn.cboe.com/api/global/us_indices/daily_prices/SKEW_History.csv', { headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (res.ok) {
          const txt = await res.text();
          const lines = txt.trim().split('\n').filter(function(l) { return /^\d{2}\/\d{2}\/\d{4}/.test(l) || /^\d{4}-\d{2}-\d{2}/.test(l); });
          if (lines.length >= 2) {
            const last = lines[lines.length-1].split(','), prev = lines[lines.length-2].split(',');
            const s = parseFloat(last[1]), sp = parseFloat(prev[1]);
            if (!isNaN(s) && s > 50) {
              log('info', 'SKEW: ' + s);
              return { key: 'SKEW', val: { value: s, prev: sp, change: parseFloat((s-sp).toFixed(1)), date: last[0].trim() } };
            }
          }
        }
      } catch(e) { log('warn', 'SKEW: ' + e.message); }
      return null;
    })(),

    // Yield Curve 10Y-2Y -- FRED CSV → FRED API → AV
    // NOTE: FRED publishes '.' for today until after market close -- always use last valid row(s)
    YIELD_CURVE: (async function() {
      // Hard 12s budget for entire YC task
      const ycTimeout = new Promise(function(res) { setTimeout(function() { res(null); }, 20000); });
      return await Promise.race([ycTimeout, (async function() {
      // Source 0: Stooq (most reliable, same source as NYAD)
      try {
        const r0 = await mhFetch('https://stooq.com/q/d/l/?s=10y2yus.b&i=d', { headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (r0.ok) {
          const txt = await r0.text();
          const valid = txt.trim().split('\n').filter(function(l) {
            if (!/^\d{4}-\d{2}-\d{2}/.test(l)) return false;
            const v = l.split(',')[4]; // close price
            return v && v.trim() !== '' && !isNaN(parseFloat(v));
          });
          if (valid.length >= 1) {
            const last = valid[valid.length-1].split(',');
            const yc = parseFloat(last[4]);
            const change = valid.length >= 2 ? parseFloat((yc - parseFloat(valid[valid.length-2].split(',')[4])).toFixed(3)) : null;
            log('info', 'Yield Curve (Stooq): ' + yc + ' date:' + last[0]);
            return { key: 'YIELD_CURVE', val: { spread: yc, change, date: last[0] } };
          }
        }
      } catch(e) { log('warn', 'YC Stooq: ' + e.message); }
      // Source 1: FRED CSV (T10Y2Y = pre-computed spread)
      try {
        const res = await mhFetch('https://fred.stlouisfed.org/graph/fredgraph.csv?id=T10Y2Y', { headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (res.ok) {
          const txt = await res.text();
          const valid = txt.trim().split('\n').filter(function(l) {
            if (!/^\d{4}-\d{2}-\d{2}/.test(l)) return false;
            const v = l.split(',')[1];
            return v && v.trim() !== '.' && !isNaN(parseFloat(v));
          });
          if (valid.length >= 1) {  // only need 1 valid row -- change is a bonus
            const last = valid[valid.length-1].split(',');
            const yc   = parseFloat(last[1]);
            const change = valid.length >= 2
              ? parseFloat((yc - parseFloat(valid[valid.length-2].split(',')[1])).toFixed(3))
              : null;
            log('info', 'Yield Curve (FRED CSV): ' + yc + ' date:' + last[0]);
            return { key: 'YIELD_CURVE', val: { spread: yc, change, date: last[0] } };
          }
        }
      } catch(e) { log('warn', 'YC FRED CSV: ' + e.message); }
      // Source 2: FRED API (DGS10 - DGS2, daily, skip dots)
      try {
        const fredKey = process.env.FRED_API_KEY || 'b72b6a9da1f044b7bda4d6ab6ef16c77';
        const [r10, r2] = await Promise.all([
          mhFetch('https://api.stlouisfed.org/fred/series/observations?series_id=DGS10&api_key=' + fredKey + '&sort_order=desc&limit=10&file_type=json'),
          mhFetch('https://api.stlouisfed.org/fred/series/observations?series_id=DGS2&api_key='  + fredKey + '&sort_order=desc&limit=10&file_type=json'),
        ]);
        if (r10.ok && r2.ok) {
          const j10 = await r10.json(), j2 = await r2.json();
          const o10 = (j10.observations||[]).filter(function(o){return o.value!=='.';}),
                o2  = (j2.observations||[]).filter(function(o){return o.value!=='.';});
          if (o10.length >= 1 && o2.length >= 1) {
            const y10 = parseFloat(o10[0].value), y2 = parseFloat(o2[0].value);
            const spread = parseFloat((y10-y2).toFixed(3));
            const change = (o10.length >= 2 && o2.length >= 2)
              ? parseFloat((spread - (parseFloat(o10[1].value) - parseFloat(o2[1].value))).toFixed(3))
              : null;
            log('info', 'Yield Curve (FRED API): ' + spread);
            return { key: 'YIELD_CURVE', val: { spread, change, date: o10[0].date } };
          }
        }
      } catch(e) { log('warn', 'YC FRED API: ' + e.message); }
      // Source 3: AV
      if (CONFIG.alphaVantageKey) {
        try {
          const [r10, r2] = await Promise.all([
            mhFetch('https://www.alphavantage.co/query?function=TREASURY_YIELD&interval=daily&maturity=10year&apikey=' + CONFIG.alphaVantageKey),
            mhFetch('https://www.alphavantage.co/query?function=TREASURY_YIELD&interval=daily&maturity=2year&apikey='  + CONFIG.alphaVantageKey),
          ]);
          if (r10.ok && r2.ok) {
            const j10 = await r10.json(), j2 = await r2.json();
            const d10 = j10.data, d2 = j2.data;
            if (d10 && d10.length >= 2 && d2 && d2.length >= 2) {
              const y10 = parseFloat(d10[0].value), y2 = parseFloat(d2[0].value);
              const y10p = parseFloat(d10[1].value), y2p = parseFloat(d2[1].value);
              const spread = parseFloat((y10-y2).toFixed(3));
              log('info', 'Yield Curve (AV): ' + spread);
              return { key: 'YIELD_CURVE', val: { spread, prev: parseFloat((y10p-y2p).toFixed(3)), change: parseFloat((spread-(y10p-y2p)).toFixed(3)), date: d10[0].date } };
            }
          }
        } catch(e) { log('warn', 'YC AV: ' + e.message); }
      }
      log('warn', 'Yield Curve -- all sources failed');
      return null;
      })()]);
    })(),

    // NYSE A/D Line
    NYAD: (async function() {
      try {
        const res = await mhFetch('https://stooq.com/q/d/l/?s=%5Enyad&i=d', { headers: { 'User-Agent': 'Mozilla/5.0' } });
        if (res.ok) {
          const txt = await res.text();
          const valid = txt.trim().split('\n').filter(function(l) { if (!/^\d{4}-\d{2}-\d{2}/.test(l)) return false; const c = l.split(','); return c[4] && c[4].trim() !== '' && !isNaN(parseFloat(c[4])); });
          if (valid.length >= 2) {
            const last = valid[valid.length-1].split(','), prev = valid[valid.length-2].split(',');
            const v = parseFloat(last[4]), vp = parseFloat(prev[4]);
            log('info', 'NYAD: ' + v);
            return { key: 'NYAD', val: { value: v, prev: vp, change: parseFloat((v-vp).toFixed(0)), date: last[0] } };
          }
        }
      } catch(e) { log('warn', 'NYAD: ' + e.message); }
      return null;
    })(),
  };

  // \\u2500\\u2500 Wait for ALL parallel tasks (14s timeout each via mhFetch abort) \\u2500
  try {
    const results = await Promise.allSettled(Object.values(tasks));
    results.forEach(function(r) {
      if (r.status === 'fulfilled' && r.value && r.value.key) {
        data[r.value.key] = r.value.val;
      }
    });
  } catch(e) { log('warn', 'Promise.allSettled error: ' + e.message); }

  // SPY full overrides snapshot
  if (data['SPY_full']) { data['SPY'] = data['SPY_full']; delete data['SPY_full']; }
  else if (data['SPY_snap']) { data['SPY'] = data['SPY_snap']; delete data['SPY_snap']; }

  // ETF proxy OAS (always computed from HYG/JNK -- overridden by FRED if FRED succeeded)
  if (data['HYG'] && data['JNK'] && !data['FRED_OAS']) {
    const hc = parseFloat(data['HYG'].change||0), jc = parseFloat(data['JNK'].change||0);
    const avg = (hc + jc) / 2;
    const proxy = 300 + Math.round(avg * -15);
    data['FRED_OAS'] = { spread: proxy, prevSpread: 300, change: proxy-300, date: 'est.', source: 'ETF-proxy' };
    log('info', 'HY OAS (ETF proxy): ~' + proxy + 'bps');
  }

  log('info', 'MH data collected: ' + Object.keys(data).join(', '));

  // \\u2500\\u2500 Phase 2: Analysis \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
  try {
    log('info', 'MH Phase 2 analysis starting...');

    // \\u2500\\u2500 Unpack data keys to local variables \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    const spy      = data['SPY']       || null;
    const qqq      = data['QQQ']       || null;
    const vix      = data['VIX']       || null;
    const hyg      = data['HYG']       || null;
    const jnk      = data['JNK']       || null;
    const iwm      = data['IWM']       || null;
    const dxy      = data['DXY']       || null;
    const tlt      = data['TLT']       || null;
    const fredOas  = data['FRED_OAS']  || null;
    const skewData = data['SKEW']      || null;
    const ycData   = data['YIELD_CURVE'] || null;
    const nyadData = data['NYAD']      || null;
    const lqd      = data['LQD']       || null;
    const ief      = data['IEF']       || null;
    const iei      = data['IEI']       || null;
    const vixy     = data['VIXY']      || null;
    const vixm     = data['VIXM']      || null;
    const moveData = data['MOVE']      || null;
    const pc        = data['PC']         || null;   // CBOE EOD
    const pcTradier = data['PC_TRADIER'] || null;   // Tradier live SPY

    // \\u2500\\u2500 SPY vs 200-day MA \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    const spyPrice = spy ? parseFloat(spy.price) : null;
    const spyEma200 = spy && spy.indicators ? parseFloat(spy.indicators.ema200 || spy.indicators.ema50 * 1.05) : null;
    // Use EMA50 as proxy if 200 not available, compute from bars
    let spyMaSignal, spyMaStatus, spyPctFrom200;
    if (spyPrice && spy && spy.indicators) {
      const ema50  = parseFloat(spy.indicators.ema50  || 0);
      const ema20  = parseFloat(spy.indicators.ema20  || 0);
      spyPctFrom200 = ema50 > 0 ? (((spyPrice - ema50) / ema50) * 100).toFixed(1) : null;
      const aboveEma50  = spy.indicators.priceAboveEma50;
      const aboveEma20  = spy.indicators.priceAboveEma20;
      if (!aboveEma50)                                { spyMaSignal = 'BELOW 50-DAY -- BEARISH REGIME';   spyMaStatus = 'danger';  }
      else if (aboveEma50 && !aboveEma20)             { spyMaSignal = 'ABOVE 50-DAY, BELOW 20-DAY';       spyMaStatus = 'caution'; }
      else if (aboveEma50 && aboveEma20)              { spyMaSignal = 'ABOVE 50 & 20-DAY -- BULLISH';      spyMaStatus = 'good';    }
      else                                            { spyMaSignal = 'MIXED';                             spyMaStatus = 'neutral'; }
    }

    // \\u2500\\u2500 Breadth: SPY vs IWM (large vs small cap divergence) \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    let breadthSignal, breadthStatus;
    if (spy && iwm) {
      const spyChg = parseFloat(spy.change || 0);
      const iwmChg = parseFloat(iwm.change || 0);
      const diff   = spyChg - iwmChg;
      // Direction of IWM matters -- broad participation in a DOWN market is not "good"
      const iwmUp = iwmChg >= 0;
      if (diff > 1.5) {
        // Large caps outperforming small caps
        breadthSignal = iwmUp
          ? 'LARGE CAP ONLY (' + diff.toFixed(1) + '% divergence) -- narrow rally, small caps lagging'
          : 'LARGE CAPS HOLDING BETTER (' + diff.toFixed(1) + '% divergence) -- small caps hit harder';
        breadthStatus = 'caution';
      } else if (diff < -1.5) {
        // Small caps outperforming large caps
        breadthSignal = iwmUp
          ? 'SMALL CAPS LEADING (' + Math.abs(diff).toFixed(1) + '%) -- broad strength, risk-on'
          : 'SMALL CAPS LAGGING (' + Math.abs(diff).toFixed(1) + '%) -- small caps hit hardest, risk-off';
        breadthStatus = iwmUp ? 'good' : 'danger';
      } else {
        // Moving together
        breadthSignal = iwmUp
          ? 'BROAD PARTICIPATION -- healthy, rally has broad support'
          : 'BROAD SELLOFF (' + iwmChg.toFixed(2) + '%) -- market-wide risk-off, no safe corner';
        breadthStatus = iwmUp ? 'good' : 'danger';
      }
    }

    // \\u2500\\u2500 Credit Spreads: HYG + JNK average + FRED OAS actual spread \\u2500\\u2500\\u2500\\u2500\\u2500
    let creditSignal, creditStatus;
    const hygChg = hyg ? parseFloat(hyg.change || 0) : null;
    const jnkChg = jnk ? parseFloat(jnk.change || 0) : null;

    // Average HYG + JNK when both available -- more robust than either alone
    const etfChg = (hygChg !== null && jnkChg !== null)
      ? parseFloat(((hygChg + jnkChg) / 2).toFixed(2))
      : hygChg !== null ? hygChg : jnkChg;

    // FRED OAS: actual spread in bps. Normal <400, caution 400-500, danger >500, stress >600
    const oasSpread = fredOas ? fredOas.spread : null;
    const oasChg    = fredOas ? fredOas.change : null;

    // Combine ETF signal + FRED OAS for final credit status
    let etfStatus = 'neutral';
    if (etfChg !== null) {
      if      (etfChg < -1.5)  etfStatus = 'danger';
      else if (etfChg < -0.5)  etfStatus = 'caution';
      else if (etfChg >= 0)    etfStatus = 'good';
    }
    let oasStatus = 'neutral';
    if (oasSpread !== null) {
      if      (oasSpread > 600) oasStatus = 'danger';
      else if (oasSpread > 500) oasStatus = 'caution';
      else if (oasSpread > 400) oasStatus = 'neutral';
      else                      oasStatus = 'good';
    }
    // Worst of ETF + OAS wins
    const statusRank = { good: 0, neutral: 1, caution: 2, danger: 3 };
    creditStatus = statusRank[etfStatus] >= statusRank[oasStatus] ? etfStatus : oasStatus;

    const etfPart  = etfChg !== null  ? ('HYG/JNK avg ' + (etfChg >= 0 ? '+' : '') + etfChg.toFixed(2) + '%') : '';
    const oasPart  = oasSpread !== null
      ? ('OAS ' + oasSpread.toFixed(0) + 'bps' + (oasChg !== null ? (oasChg >= 0 ? ' +' : ' ') + oasChg.toFixed(1) + 'bps' : ''))
      : '';
    const creditParts = [etfPart, oasPart].filter(Boolean).join(' | ');

    if      (creditStatus === 'danger')  creditSignal = creditParts + ' -- CREDIT STRESS';
    else if (creditStatus === 'caution') creditSignal = creditParts + ' -- SPREADS WIDENING';
    else if (creditStatus === 'good')    creditSignal = creditParts + ' -- CREDIT HEALTHY';
    else                                 creditSignal = creditParts + ' -- CREDIT NEUTRAL';

    // ── LQD/IEF Spread: IG credit proxy (CDS substitute) ────────────────────
    // LQD = IG corporate bond ETF, IEF = 7-10yr Treasury ETF
    // When LQD underperforms IEF, credit spreads are widening = stress signal
    let lqdSpreadSignal, lqdSpreadStatus, lqdIefDiff = null;
    if (lqd && ief) {
      const lqdChg = parseFloat(lqd.change || 0);
      const iefChg = parseFloat(ief.change || 0);
      lqdIefDiff = parseFloat((lqdChg - iefChg).toFixed(2)); // negative = spreads widening
      if      (lqdIefDiff < -0.5)  { lqdSpreadSignal = 'LQD vs IEF ' + lqdIefDiff + '% -- IG SPREADS WIDENING, credit stress';   lqdSpreadStatus = 'danger';  }
      else if (lqdIefDiff < -0.2)  { lqdSpreadSignal = 'LQD vs IEF ' + lqdIefDiff + '% -- spreads edging wider, caution';         lqdSpreadStatus = 'caution'; }
      else if (lqdIefDiff >  0.2)  { lqdSpreadSignal = 'LQD vs IEF +' + lqdIefDiff + '% -- IG spreads tightening, credit healthy'; lqdSpreadStatus = 'good';    }
      else                          { lqdSpreadSignal = 'LQD vs IEF ' + (lqdIefDiff >= 0 ? '+' : '') + lqdIefDiff + '% -- spreads neutral'; lqdSpreadStatus = 'neutral'; }
      log('info', 'MH LQD/IEF spread: ' + lqdIefDiff + '% (' + lqdSpreadStatus + ')');
    } else {
      lqdSpreadSignal = 'unavailable'; lqdSpreadStatus = 'neutral';
      log('warn', 'MH LQD/IEF: lqd=' + (lqd?lqd.price:'null') + ' ief=' + (ief?ief.price:'null') + ' -- skipping spread calc');
    }

    // ── HYG/IEI: high yield vs intermediate treasuries (real-time HY stress) ──
    // Complements HY OAS (daily FRED) with intraday credit stress signal
    let hygIeiSignal, hygIeiStatus, hygIeiDiff = null;
    if (hyg && iei) {
      const hygChg2 = parseFloat(hyg.change || 0);
      const ieiChg  = parseFloat(iei.change || 0);
      hygIeiDiff = parseFloat((hygChg2 - ieiChg).toFixed(2)); // negative = HY underperforming = stress
      if      (hygIeiDiff < -0.5) { hygIeiSignal = 'HYG vs IEI ' + hygIeiDiff + '% -- HY SPREADS WIDENING, credit stress';    hygIeiStatus = 'danger';  }
      else if (hygIeiDiff < -0.2) { hygIeiSignal = 'HYG vs IEI ' + hygIeiDiff + '% -- HY spreads edging wider, caution';       hygIeiStatus = 'caution'; }
      else if (hygIeiDiff >  0.2) { hygIeiSignal = 'HYG vs IEI +' + hygIeiDiff + '% -- HY spreads tightening, risk-on';        hygIeiStatus = 'good';    }
      else                        { hygIeiSignal = 'HYG vs IEI ' + (hygIeiDiff >= 0 ? '+' : '') + hygIeiDiff + '% -- HY spreads neutral'; hygIeiStatus = 'neutral'; }
      log('info', 'MH HYG/IEI spread: ' + hygIeiDiff + '% (' + hygIeiStatus + ')');
    } else {
      hygIeiSignal = 'unavailable'; hygIeiStatus = 'neutral';
    }

    // ── VIX Term Structure: VIXY (1-month) vs VIXM (5-month) ──────────────────
    // Backwardation (VIXY > VIXM) = fear exhaustion, bounce signal
    // Contango (VIXY < VIXM) = orderly, normal
    let vixTermSignal, vixTermStatus, vixTermSpread = null;
    if (vixy && vixm && vixy.price && vixm.price) {
      const vixyP = parseFloat(vixy.price);
      const vixmP = parseFloat(vixm.price);
      vixTermSpread = parseFloat((vixyP - vixmP).toFixed(2));
      log('info', 'MH VIX term: VIXY=' + vixyP + ' VIXM=' + vixmP + ' spread=' + vixTermSpread);
      // Sanity check: if VIX spot is below 22, extreme backwardation is stale ETF pricing -- ignore it
      const vixSpotForCheck = vix ? parseFloat(vix.price) : null;
      const backwardationValid = vixTermSpread <= 5 || (vixSpotForCheck === null || vixSpotForCheck >= 22);
      if (!backwardationValid) {
        log('warn', 'MH VIX term: backwardation ' + vixTermSpread + ' ignored -- VIX spot ' + vixSpotForCheck + ' too low (stale ETF data)');
        vixTermSignal = 'CONTANGO (adjusted) -- VIX spot ' + vixSpotForCheck + ' inconsistent with backwardation reading';
        vixTermStatus = 'good';
      } else if (vixTermSpread > 10)  { vixTermSignal = 'EXTREME BACKWARDATION +' + vixTermSpread + ' -- panic exhaustion, strong bounce signal';  vixTermStatus = 'bottom'; }
      else if (vixTermSpread > 5)   { vixTermSignal = 'BACKWARDATION +' + vixTermSpread + ' -- elevated fear, bounce watch';                       vixTermStatus = 'caution'; }
      else if (vixTermSpread > 0)   { vixTermSignal = 'MILD BACKWARDATION +' + vixTermSpread + ' -- slight near-term fear';                        vixTermStatus = 'neutral'; }
      else if (vixTermSpread > -3)  { vixTermSignal = 'CONTANGO ' + vixTermSpread + ' -- normal, no panic';                                        vixTermStatus = 'good'; }
      else                          { vixTermSignal = 'STEEP CONTANGO ' + vixTermSpread + ' -- complacency, watch for complacent selloff';          vixTermStatus = 'caution'; }
      log('info', 'MH VIX term structure: VIXY ' + vixyP + ' VIXM ' + vixmP + ' spread ' + vixTermSpread + ' (' + vixTermStatus + ')');
    } else {
      vixTermSignal = 'unavailable'; vixTermStatus = 'neutral';
    }

    // ── MOVE Index: bond market volatility (BVoL = VIX for rates) ─────────────────
    // MOVE >100 = elevated rate vol, >130 = stress, <80 = calm
    let moveSignal, moveStatus, movePrice = null;
    if (moveData && moveData.price) {
      movePrice = parseFloat(moveData.price);
      const moveChg = parseFloat(moveData.change || 0);
      if      (movePrice > 130) { moveSignal = 'MOVE ' + movePrice.toFixed(1) + ' -- BOND VOL EXTREME, rate shock risk';   moveStatus = 'danger';  }
      else if (movePrice > 100) { moveSignal = 'MOVE ' + movePrice.toFixed(1) + ' -- elevated bond vol, watch rates';       moveStatus = 'caution'; }
      else if (movePrice < 80)  { moveSignal = 'MOVE ' + movePrice.toFixed(1) + ' -- calm rates, low bond vol';              moveStatus = 'good';    }
      else                      { moveSignal = 'MOVE ' + movePrice.toFixed(1) + ' -- bond vol neutral';                      moveStatus = 'neutral'; }
      log('info', 'MH MOVE: ' + movePrice + ' (' + moveStatus + ')');
    } else {
      moveSignal = 'unavailable'; moveStatus = 'neutral';
    }

    // ── Dollar Strength \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    let dxySignal, dxyStatus;
    const dxyChg = dxy ? parseFloat(dxy.change || 0) : null;
    if (!dxy) { dxySignal = 'unavailable'; dxyStatus = 'neutral'; }
    if (dxyChg !== null) {
      if (dxyChg > 0.8)       { dxySignal = 'DXY +' + dxyChg.toFixed(2) + '% -- DOLLAR SURGING, risk-off pressure';    dxyStatus = 'danger';  }
      else if (dxyChg > 0.3)  { dxySignal = 'DXY +' + dxyChg.toFixed(2) + '% -- DOLLAR STRONG, watch equities';        dxyStatus = 'caution'; }
      else if (dxyChg < -0.3) { dxySignal = 'DXY ' + dxyChg.toFixed(2) + '% -- DOLLAR WEAK, supports risk assets';     dxyStatus = 'good';    }
      else                    { dxySignal = 'DXY ' + dxyChg.toFixed(2) + '% -- DOLLAR NEUTRAL';                         dxyStatus = 'neutral'; }
    }

    // Put/Call -- single source (Tradier SPY), pcRatioVal kept for regime scoring compat
    let pcSignal, pcStatus, pcRatioVal;
    // Will be set below after pcLive analysis -- stub for now

    // \\u2500\\u2500 Put/Call Ratio -- Tradier live SPY \\u2500\\u2500
    let pcLiveSignal, pcLiveStatus, pcLiveRatioVal;
    if (pcTradier && pcTradier.ratio) {
      pcLiveRatioVal = parseFloat(pcTradier.ratio);
      // SPY P/C thresholds adjusted +0.35 above CBOE PCE to account for institutional hedge bias
      // Equivalent PCE shown in parentheses for reference
      if      (pcLiveRatioVal > 1.50) { pcLiveSignal = 'Live P/C ' + pcLiveRatioVal + ' -- EXTREME FEAR / PANIC HEDGING (PCE ~1.15+)'; pcLiveStatus = 'bottom';  }
      else if (pcLiveRatioVal > 1.25) { pcLiveSignal = 'Live P/C ' + pcLiveRatioVal + ' -- FEAR, elevated put buying (PCE ~0.90+)';     pcLiveStatus = 'caution'; }
      else if (pcLiveRatioVal > 1.00) { pcLiveSignal = 'Live P/C ' + pcLiveRatioVal + ' -- NEUTRAL / MILD FEAR (PCE ~0.65-0.90)';       pcLiveStatus = 'neutral'; }
      else if (pcLiveRatioVal > 0.85) { pcLiveSignal = 'Live P/C ' + pcLiveRatioVal + ' -- MILD GREED, calls dominating (PCE ~0.50+)';  pcLiveStatus = 'neutral'; }
      else                            { pcLiveSignal = 'Live P/C ' + pcLiveRatioVal + ' -- COMPLACENCY / GREED (PCE <0.50)';             pcLiveStatus = 'warning'; }
    } else {
      pcLiveSignal = 'awaiting market open';
      pcLiveStatus = 'neutral';
    }
    // ── Blend watchlist ticker P/C ratios with SPY to approximate CBOE PCE ──────
    // lastResults contains per-ticker pcVolRatio (call/put, inverse of P/C)
    // Convert to put/call, average with SPY, weight SPY at 40% and watchlist blend at 60%
    let blendedPCRatio = pcLiveRatioVal || null;
    let blendNote = '';
    if (lastResults && lastResults.length > 0 && pcLiveRatioVal) {
      const tickerPCs = lastResults
        .filter(function(r) { return r.optionsFlow && r.optionsFlow.pcVolRatio && r.optionsFlow.pcVolRatio < 90; })
        .map(function(r) { return 1 / r.optionsFlow.pcVolRatio; }); // convert C/P to P/C
      if (tickerPCs.length >= 3) {
        const tickerAvg = tickerPCs.reduce(function(s, v) { return s + v; }, 0) / tickerPCs.length;
        // Weight: SPY 40% (hedge-heavy), watchlist 60% (more directional)
        blendedPCRatio = parseFloat((pcLiveRatioVal * 0.4 + tickerAvg * 0.6).toFixed(2));
        blendNote = ' [blended: SPY ' + pcLiveRatioVal + ' x0.4 + watchlist avg ' + tickerAvg.toFixed(2) + ' x0.6 = ' + blendedPCRatio + ']';
        log('info', 'Blended P/C ratio: ' + blendedPCRatio + blendNote);
      }
    }
    // Re-score blended ratio using PCE-calibrated thresholds (no hedge bias adjustment needed)
    let blendedSignal, blendedStatus;
    if (blendedPCRatio != null) {
      if      (blendedPCRatio > 0.80) { blendedSignal = 'Blended P/C ' + blendedPCRatio + ' -- EXTREME FEAR (PCE equiv ~' + blendedPCRatio + ')'; blendedStatus = 'bottom';  }
      else if (blendedPCRatio > 0.65) { blendedSignal = 'Blended P/C ' + blendedPCRatio + ' -- FEAR';                                              blendedStatus = 'caution'; }
      else if (blendedPCRatio > 0.50) { blendedSignal = 'Blended P/C ' + blendedPCRatio + ' -- NEUTRAL';                                           blendedStatus = 'neutral'; }
      else if (blendedPCRatio > 0.40) { blendedSignal = 'Blended P/C ' + blendedPCRatio + ' -- GREED';                                             blendedStatus = 'neutral'; }
      else                            { blendedSignal = 'Blended P/C ' + blendedPCRatio + ' -- EXTREME GREED / COMPLACENCY';                        blendedStatus = 'warning'; }
      // Use blended signal if we have enough data, otherwise fall back to SPY-only
      if (blendedPCRatio !== pcLiveRatioVal) {
        pcLiveSignal  = blendedSignal + blendNote;
        pcLiveStatus  = blendedStatus;
        pcLiveRatioVal = blendedPCRatio;
      }
    }

    // Alias EOD vars to live for regime scoring (single source)
    pcRatioVal = pcLiveRatioVal || null;
    pcSignal   = pcLiveSignal;
    pcStatus   = pcLiveStatus;

    // \\u2500\\u2500 RSI on SPY \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    let spyRsiSignal, spyRsiStatus;
    const spyRsi = spy && spy.indicators ? spy.indicators.rsi : null;
    if (spyRsi !== null) {
      if (spyRsi > 75)         { spyRsiSignal = 'SPY RSI ' + spyRsi + ' -- OVERBOUGHT, reduce risk';       spyRsiStatus = 'danger';  }
      else if (spyRsi > 60)    { spyRsiSignal = 'SPY RSI ' + spyRsi + ' -- ELEVATED, stay cautious';       spyRsiStatus = 'caution'; }
      else if (spyRsi >= 40)   { spyRsiSignal = 'SPY RSI ' + spyRsi + ' -- NEUTRAL RANGE';                 spyRsiStatus = 'neutral'; }
      else if (spyRsi >= 30)   { spyRsiSignal = 'SPY RSI ' + spyRsi + ' -- OVERSOLD, watch for bounce';    spyRsiStatus = 'caution'; }
      else                     { spyRsiSignal = 'SPY RSI ' + spyRsi + ' -- EXTREME OVERSOLD / CAPITULATION'; spyRsiStatus = 'bottom';  }
    }

    // \\u2500\\u2500 TLT (bonds): flight to safety? \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    let tltSignal, tltStatus;
    const tltChg = tlt ? parseFloat(tlt.change || 0) : null;
    if (tltChg !== null) {
      const spyChg2 = spy ? parseFloat(spy.change || 0) : 0;
      if (tltChg > 0.5 && spyChg2 < -0.5) { tltSignal = 'TLT +' + tltChg.toFixed(2) + '% while SPY falling -- FLIGHT TO SAFETY'; tltStatus = 'danger';  }
      else if (tltChg > 0.3)               { tltSignal = 'TLT +' + tltChg.toFixed(2) + '% -- BONDS BID, defensive tone';          tltStatus = 'caution'; }
      else if (tltChg < -0.5)              { tltSignal = 'TLT ' + tltChg.toFixed(2) + '% -- BONDS SELLING, risk-on tone';         tltStatus = 'good';    }
      else                                 { tltSignal = 'TLT ' + tltChg.toFixed(2) + '% -- NEUTRAL';                              tltStatus = 'neutral'; }
    }

    // \\u2500\\u2500 SKEW Analysis \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    let skewSignal, skewStatus;
    if (skewData) {
      const sv = skewData.value;
      if      (sv >= 150) { skewSignal = 'EXTREME TAIL RISK -- smart money hedging hard'; skewStatus = 'danger';  }
      else if (sv >= 140) { skewSignal = 'ELEVATED -- crash protection in demand';        skewStatus = 'caution'; }
      else if (sv >= 130) { skewSignal = 'ABOVE NORMAL -- watch for VIX divergence';      skewStatus = 'neutral'; }
      else                { skewSignal = 'NORMAL -- no unusual tail hedging';              skewStatus = 'good';    }
    }

    // \\u2500\\u2500 Yield Curve Analysis \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    let ycSignal, ycStatus;
    if (ycData) {
      const yv = ycData.spread;
      if      (yv <= -0.5) { ycSignal = 'DEEPLY INVERTED -- strong recession signal'; ycStatus = 'danger';  }
      else if (yv < 0)     { ycSignal = 'INVERTED -- recession warning';               ycStatus = 'caution'; }
      else if (yv < 0.25)  { ycSignal = 'NEAR FLAT -- watch closely';                 ycStatus = 'neutral'; }
      else                 { ycSignal = 'POSITIVE -- ' + yv.toFixed(2) + '% spread';  ycStatus = 'good';    }
    }

    // \\u2500\\u2500 NYSE A/D Analysis \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    let nyadSignal, nyadStatus;
    if (nyadData) {
      const av = nyadData.value;
      if      (av > 500)  { nyadSignal = 'BROAD ADVANCE -- internals healthy';       nyadStatus = 'good';    }
      else if (av > 0)    { nyadSignal = 'MILD ADVANCE -- more rising than falling';  nyadStatus = 'neutral'; }
      else if (av > -500) { nyadSignal = 'MILD DECLINE -- internals weakening';       nyadStatus = 'caution'; }
      else                { nyadSignal = 'BROAD DECLINE -- poor market internals';    nyadStatus = 'danger';  }
    }

    // \\u2500\\u2500 VIX Analysis \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    let vixPrice  = vix ? parseFloat(vix.price)  : null;
    let vixSignal = null, vixStatus = 'neutral';
    if (vixPrice !== null) {
      if      (vixPrice >= 40) { vixSignal = 'VIX ' + vixPrice + ' -- EXTREME FEAR / CAPITULATION'; vixStatus = 'danger';  }
      else if (vixPrice >= 30) { vixSignal = 'VIX ' + vixPrice + ' -- HIGH FEAR, significant risk-off'; vixStatus = 'danger';  }
      else if (vixPrice >= 20) { vixSignal = 'VIX ' + vixPrice + ' -- ELEVATED, caution warranted';    vixStatus = 'caution'; }
      else if (vixPrice < 15)  { vixSignal = 'VIX ' + vixPrice + ' -- LOW / COMPLACENT';              vixStatus = 'warning'; }
      else                     { vixSignal = 'VIX ' + vixPrice + ' -- NORMAL RANGE';                  vixStatus = 'good';    }
    }

    // \\u2500\\u2500 Overall Regime Score \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    // Score 0-100: 0=full risk-off/cash, 100=full risk-on
    let regimeScore = 50;
    let regimeFactors = [];
    if (vixPrice !== null) {
      if      (vixPrice >= 40) { regimeScore -= 25; regimeFactors.push('VIX extreme fear -25'); }
      else if (vixPrice >= 30) { regimeScore -= 15; regimeFactors.push('VIX high fear -15'); }
      else if (vixPrice >= 20) { regimeScore -= 5;  regimeFactors.push('VIX elevated -5'); }
      else if (vixPrice < 15)  { regimeScore -= 5;  regimeFactors.push('VIX complacency -5'); }
      else                     { regimeScore += 5;  regimeFactors.push('VIX normal +5'); }
    }
    if (spyMaStatus === 'good')    { regimeScore += 15; regimeFactors.push('SPY above MAs +15'); }
    if (spyMaStatus === 'danger')  { regimeScore -= 15; regimeFactors.push('SPY below MAs -15'); }
    if (breadthStatus === 'good')  { regimeScore += 10; regimeFactors.push('Broad breadth +10'); }
    if (breadthStatus === 'caution'){ regimeScore -= 5; regimeFactors.push('Narrow breadth -5'); }
    if (creditStatus === 'good')   { regimeScore += 10; regimeFactors.push('Credit healthy +10'); }
    if (creditStatus === 'danger') { regimeScore -= 15; regimeFactors.push('Credit stress -15'); }
    // LQD/IEF spread: IG credit signal
    if (lqdSpreadStatus === 'good')    { regimeScore += 8;  regimeFactors.push('IG credit tightening +8'); }
    if (lqdSpreadStatus === 'danger')  { regimeScore -= 12; regimeFactors.push('IG spreads widening -12'); }
    if (lqdSpreadStatus === 'caution') { regimeScore -= 5;  regimeFactors.push('IG spreads edging wider -5'); }
    if (hygIeiStatus === 'good')       { regimeScore += 6;  regimeFactors.push('HY spreads tightening +6'); }
    if (hygIeiStatus === 'danger')     { regimeScore -= 10; regimeFactors.push('HY spreads widening -10'); }
    if (hygIeiStatus === 'caution')    { regimeScore -= 4;  regimeFactors.push('HY spreads edging wider -4'); }
    if (vixTermStatus === 'bottom')    { regimeScore -= 8;  regimeFactors.push('VIX extreme backwardation -8'); }
    if (vixTermStatus === 'caution' && vixTermSpread > 0) { regimeScore -= 4; regimeFactors.push('VIX backwardation -4'); }
    if (vixTermStatus === 'good')      { regimeScore += 5;  regimeFactors.push('VIX contango (calm) +5'); }
    // MOVE: elevated bond vol = rate uncertainty = equity headwind
    if (moveStatus === 'good')    { regimeScore += 5;  regimeFactors.push('MOVE calm rates +5'); }
    if (moveStatus === 'danger')  { regimeScore -= 10; regimeFactors.push('MOVE extreme rate vol -10'); }
    if (moveStatus === 'caution') { regimeScore -= 4;  regimeFactors.push('MOVE elevated rate vol -4'); }
    if (dxyStatus === 'good')      { regimeScore += 5;  regimeFactors.push('Weak dollar +5'); }
    if (dxyStatus === 'danger')    { regimeScore -= 10; regimeFactors.push('Dollar surge -10'); }
    // CBOE EOD P/C regime contribution
    if (pcStatus === 'bottom')     { regimeScore += 10; regimeFactors.push('P/C panic contrarian +10'); }
    if (pcStatus === 'caution')    { regimeScore -= 5;  regimeFactors.push('P/C elevated fear -5'); }
    if (pcStatus === 'warning')    { regimeScore -= 5;  regimeFactors.push('P/C complacency -5'); }
    // Tradier live P/C regime contribution (intraday confirmation)
    if (pcLiveStatus === 'bottom') { regimeScore += 5;  regimeFactors.push('Live P/C panic contrarian +5'); }
    if (pcLiveStatus === 'caution'){ regimeScore -= 3;  regimeFactors.push('Live P/C elevated fear -3'); }
    if (pcLiveStatus === 'warning'){ regimeScore -= 3;  regimeFactors.push('Live P/C complacency -3'); }
    if (spyRsiStatus === 'danger') { regimeScore -= 10; regimeFactors.push('RSI overbought -10'); }
    if (spyRsiStatus === 'bottom') { regimeScore += 10; regimeFactors.push('RSI extreme oversold +10'); }
    if (tltStatus === 'danger')    { regimeScore -= 10; regimeFactors.push('Flight to safety -10'); }
    if (tltStatus === 'good')      { regimeScore += 5;  regimeFactors.push('Risk-on bonds +5'); }
    if (ycStatus === 'danger')     { regimeScore -= 15; regimeFactors.push('Yield curve inverted -15'); }
    if (ycStatus === 'caution')    { regimeScore -= 8;  regimeFactors.push('Yield curve flattening -8'); }
    if (ycStatus === 'good')       { regimeScore += 5;  regimeFactors.push('Yield curve healthy +5'); }
    if (skewStatus === 'danger')   { regimeScore -= 10; regimeFactors.push('SKEW extreme tail risk -10'); }
    if (skewStatus === 'caution')  { regimeScore -= 5;  regimeFactors.push('SKEW elevated hedging -5'); }
    if (nyadStatus === 'good')     { regimeScore += 10; regimeFactors.push('Broad A/D advance +10'); }
    if (nyadStatus === 'danger')   { regimeScore -= 10; regimeFactors.push('Broad A/D decline -10'); }

    if (nyadStatus === 'caution')  { regimeScore -= 5;  regimeFactors.push('Weak A/D internals -5'); }
    regimeScore = Math.max(0, Math.min(100, regimeScore));

    let regimeLabel, regimeColor;
    if      (regimeScore >= 70) { regimeLabel = 'RISK ON';         regimeColor = '#39ff14'; }
    else if (regimeScore >= 55) { regimeLabel = 'MILD RISK ON';    regimeColor = '#7fff00'; }
    else if (regimeScore >= 45) { regimeLabel = 'NEUTRAL';         regimeColor = '#ff6b35'; }
    else if (regimeScore >= 30) { regimeLabel = 'RISK OFF';        regimeColor = '#ff2d55'; }
    else                        { regimeLabel = 'FULL RISK OFF';   regimeColor = '#ff2d55'; }

    // Bottom signal: multiple capitulation indicators aligning
    let bottomSignals = 0;
    if (vixPrice && vixPrice >= 35)       bottomSignals++;
    if (spyRsi  && spyRsi  <= 32)         bottomSignals++;
    if (pcRatioVal && pcRatioVal >= 1.2)        bottomSignals++;
    if (pcLiveRatioVal && pcLiveRatioVal >= 1.2) bottomSignals++;
    if (creditStatus === 'danger')        bottomSignals++;
    if (lqdSpreadStatus === 'danger')     bottomSignals++;
    if (hygIeiStatus === 'danger')        bottomSignals++;
    if (vixTermStatus === 'bottom')       bottomSignals++;  // extreme backwardation = capitulation
    if (moveStatus === 'danger')          bottomSignals++;
    if (tltStatus   === 'danger')         bottomSignals++;
    if (ycStatus    === 'danger')         bottomSignals++;
    if (nyadStatus  === 'danger')         bottomSignals++;

    const bottomAlert = bottomSignals >= 4
      ? 'CAPITULATION CLUSTER: ' + bottomSignals + '/7 bottom indicators aligning -- watch for reversal'
      : bottomSignals >= 2
      ? 'ELEVATED STRESS: ' + bottomSignals + '/7 bottom indicators elevated'
      : null;

    marketHealth = {
      ts: new Date().toLocaleString('en-US', { timeZone: 'America/Denver', hour12: true }),
      fetchedAt: Date.now(),
      regimeScore, regimeLabel, regimeColor, regimeFactors,
      bottomSignals, bottomAlert,
      indicators: {
        spy:    { price: spyPrice,  change: spy  ? spy.change  : null, signal: spyMaSignal,  status: spyMaStatus,  rsi: spyRsi, pctFrom200: spyPctFrom200 },
        vix:    { price: vixPrice,  change: vix  ? vix.change  : null, signal: vixSignal,    status: vixStatus,  source: vix ? (vix.source||'') : '', label: vix && vix.source ? '(src: ' + vix.source + ')' : '' },
        hyg:    { price: hyg  ? parseFloat(hyg.price)  : null, change: hygChg,  signal: creditSignal, status: creditStatus,
                  jnkChg: jnkChg, oasSpread: oasSpread, oasChg: oasChg, etfChg: etfChg },
        oas:    fredOas ? { spread: fredOas.spread, change: fredOas.change, date: fredOas.date,
                  signal: fredOas.spread > 600 ? 'STRESS -- extreme spreads' :
                          fredOas.spread > 500 ? 'ELEVATED -- watch equities' :
                          fredOas.spread > 400 ? 'WIDENING -- caution' : 'NORMAL',
                  status: fredOas.spread > 600 ? 'danger' : fredOas.spread > 500 ? 'caution' :
                          fredOas.spread > 400 ? 'neutral' : 'good' } : null,
        iwm:    { price: iwm  ? parseFloat(iwm.price)  : null, change: iwm  ? iwm.change  : null, signal: breadthSignal, status: breadthStatus },
        dxy:    { price: dxy  ? parseFloat(dxy.price)  : null, change: dxyChg,  signal: dxySignal,    status: dxyStatus, source: dxy ? (dxy.source||'') : '', date: dxy ? (dxy.date||'') : '' },
        tlt:    { price: tlt  ? parseFloat(tlt.price)  : null, change: tltChg,  signal: tltSignal,    status: tltStatus  },
        pcLive: pcLiveRatioVal != null ? { ratio: pcLiveRatioVal, signal: pcLiveSignal, status: pcLiveStatus, expiry: pcTradier ? pcTradier.expiry : null, callVol: pcTradier ? pcTradier.callVol : null, putVol: pcTradier ? pcTradier.putVol : null, source: 'Tradier-SPY', stale: pcTradier ? !!pcTradier.stale : false } : null,
        rsi:    { value: spyRsi, signal: spyRsiSignal, status: spyRsiStatus },
        qqq:    { price: qqq  ? parseFloat(qqq.price)  : null, change: qqq  ? qqq.change  : null },
        skew:   skewData ? { value: skewData.value, change: skewData.change, date: skewData.date, signal: skewSignal, status: skewStatus } : null,
        yc:     ycData   ? { spread: ycData.spread, change: ycData.change,   date: ycData.date,   signal: ycSignal,   status: ycStatus   } : null,
        nyad:   nyadData ? { value: nyadData.value, change: nyadData.change, date: nyadData.date,  signal: nyadSignal, status: nyadStatus } : null,
        lqdief: (lqd && ief) ? { lqdChg: parseFloat(lqd.change||0), iefChg: parseFloat(ief.change||0), diff: lqdIefDiff, signal: lqdSpreadSignal, status: lqdSpreadStatus } : null,
        hygiei: (hyg && iei) ? { hygChg: parseFloat(hyg.change||0), ieiChg: parseFloat(iei.change||0), diff: hygIeiDiff, signal: hygIeiSignal, status: hygIeiStatus } : null,
        vixterm: (vixy && vixm) ? { vixy: parseFloat(vixy.price), vixm: parseFloat(vixm.price), spread: vixTermSpread, signal: vixTermSignal, status: vixTermStatus } : null,
        move:   movePrice != null ? { price: movePrice, change: moveData ? parseFloat(moveData.change||0) : null, signal: moveSignal, status: moveStatus } : null,
      }
    };

    log('ok', 'Market health updated -- Regime: ' + regimeLabel + ' (' + regimeScore + ')' + (bottomAlert ? ' | ' + bottomAlert : ''));

    // \\u2500\\u2500 AI per-indicator notes \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    if (CONFIG.anthropicKey) {
      try {
        const noteRows = [
          vixPrice     != null ? 'VIX=' + vixPrice + ' (' + vixSignal + ')' : null,
          spyPrice     != null ? 'SPY=$' + spyPrice + ' ' + spyMaSignal : null,
          spyRsi       != null ? 'SPY_RSI=' + spyRsi + ' (' + spyRsiSignal + ')' : null,
          hygChg       != null ? 'CREDIT=HYG/JNK avg ' + etfChg + '% (' + creditSignal + ')' : null,
          oasSpread    != null ? 'HY_OAS=' + oasSpread + 'bps (' + oasStatus + ')' : null,
          tltChg       != null ? 'TLT=' + tltChg + '% (' + tltSignal + ')' : null,
          dxyChg       != null ? 'DXY=' + dxyChg + '% (' + dxySignal + ')' : null,
          pcLiveRatioVal != null ? 'PUT_CALL=' + pcLiveRatioVal + ' (' + pcLiveSignal + ')' : null,
          skewData     ? 'SKEW=' + skewData.value + ' (' + skewSignal + ')' : null,
          ycData       ? 'YIELD_CURVE=' + ycData.spread + '% (' + ycSignal + ')' : null,
          nyadData     ? 'NYSE_AD=' + nyadData.value + ' (' + nyadSignal + ')' : null,
          lqdIefDiff  != null ? 'LQD_IEF_SPREAD=' + lqdIefDiff + '% (' + lqdSpreadSignal + ')' : null,
          hygIeiDiff  != null ? 'HYG_IEI_SPREAD=' + hygIeiDiff + '% (' + hygIeiSignal + ')' : null,
          vixTermSpread != null ? 'VIX_TERM_STRUCTURE=VIXY ' + (vixy?vixy.price:'?') + ' vs VIXM ' + (vixm?vixm.price:'?') + ' spread ' + vixTermSpread + ' (' + vixTermSignal + ')' : null,
          movePrice   != null ? 'MOVE_INDEX=' + movePrice.toFixed(1) + ' (' + moveSignal + ')' : null,
        ].filter(Boolean);

        const notePrompt = 'For each market indicator below, write ONE short plain-English sentence (max 12 words) explaining what the current reading means for traders right now. Return ONLY a JSON object with keys matching the indicator names exactly (VIX, SPY, SPY_RSI, CREDIT, HY_OAS, TLT, DXY, PUT_CALL, SKEW, YIELD_CURVE, NYSE_AD, LQD_IEF_SPREAD, MOVE_INDEX). No extra text, no markdown, just the JSON object.\n\n' + noteRows.join('\n');

        const notesCtrl = new AbortController();
        const notesTid  = setTimeout(function() { notesCtrl.abort(); }, 15000);
        let nData;
        try {
          const nRes = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': CONFIG.anthropicKey, 'anthropic-version': '2023-06-01' },
            body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 600,
              messages: [{ role: 'user', content: notePrompt }] }),
            signal: notesCtrl.signal,
          });
          clearTimeout(notesTid);
          nData = await nRes.json();
        } finally { clearTimeout(notesTid); }
        const nText = (nData.content && nData.content[0] && nData.content[0].text || '').trim();
        const clean = nText.replace(/```json|```/g, '').trim();
        const notes = JSON.parse(clean);
        // Map to row keys used in client
        marketHealth.indicatorNotes = {
          VIX:  notes.VIX,
          SPY:  notes.SPY,
          RSI:  notes.SPY_RSI,
          HYG:  notes.CREDIT,
          OAS:  notes.HY_OAS,
          TLT:  notes.TLT,
          DXY:  notes.DXY,
          PC:   notes.PUT_CALL,
          SKEW: notes.SKEW,
          YC:   notes.YIELD_CURVE,
          NYAD:   notes.NYSE_AD,
          LQDIEF: notes.LQD_IEF_SPREAD,
          MOVE:   notes.MOVE_INDEX,
        };
        log('ok', 'Indicator notes generated');
      } catch(noteErr) {
        log('warn', 'Indicator notes failed: ' + noteErr.message);
        marketHealth.indicatorNotes = {};
      }
    }

    // \\u2500\\u2500 AI recap \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
    try {
      // Skip recap if too many key indicators are missing -- bad data = bad narrative
      const missingCount = [vixPrice, spyPrice, spyRsi].filter(function(v) { return v == null || isNaN(v); }).length;
      if (missingCount >= 2) {
        marketHealth.recap = null; // Clear any stale recap
        log('warn', 'Market health recap skipped -- too many null indicators (Tradier likely down)');
      } else {
      const recapPrompt = [
        'Write a 3-4 sentence plain-English market health recap for an investor based on these indicators.',
        'Be direct and specific. No fluff. Focus on what matters most right now.',
        '',
        'Regime: ' + regimeLabel + ' (' + regimeScore + '/100)',
        'SPY: $' + (spyPrice||'?') + ' | RSI: ' + (spyRsi||'?') + ' | ' + (spyMaSignal||''),
        'VIX: ' + (vixPrice ? vixPrice : '?') + ' -- ' + (vixSignal||''),
        'Credit (HYG/JNK/OAS): ' + (creditSignal||'?'),
        lqdIefDiff != null ? 'IG Spread (LQD/IEF): ' + lqdSpreadSignal : null,
        hygIeiDiff != null ? 'HY Spread (HYG/IEI): ' + hygIeiSignal : null,
        vixTermSpread != null ? 'VIX Term Structure: ' + vixTermSignal : null,
        movePrice  != null ? 'Bond Vol (MOVE): ' + moveSignal : null,
        'SKEW: ' + (skewSignal||'unavailable'),
        'Yield Curve 10Y-2Y: ' + (ycSignal||'unavailable'),
        'NYSE A/D: ' + (nyadSignal||'unavailable'),
        'IWM Breadth: ' + (breadthSignal||'?'),
        'TLT Bonds: ' + (tltSignal||'?'),
        'DXY Dollar: ' + (dxySignal||'?'),
        'Put/Call: ' + (pcSignal||'unavailable'),
        (bottomAlert ? 'ALERT: ' + bottomAlert : ''),
      ].filter(Boolean).join('\n');

      const recapCtrl = new AbortController();
      const recapTid  = setTimeout(function() { recapCtrl.abort(); }, 15000);
      try {
        const recapRes  = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': CONFIG.anthropicKey, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 500,
            messages: [{ role: 'user', content: recapPrompt }] }),
          signal: recapCtrl.signal,
        });
        clearTimeout(recapTid);
        const recapData = await recapRes.json();
        const recap = (recapData.content && recapData.content[0] && recapData.content[0].text || '').trim();
        if (recap) { marketHealth.recap = recap; log('info', 'Market health recap generated'); }
      } finally { clearTimeout(recapTid); }
      } // end else (indicators available)
    } catch(e) { log('warn', 'Market health recap failed: ' + e.message); }

    // Pushover alert if regime is very bearish or capitulation cluster
    if (bottomSignals >= 3 && CONFIG.pushoverToken && CONFIG.pushoverUser) {
      await sendPushover(
        'VIX: ' + (vixPrice||'?') + ' | SPY RSI: ' + (spyRsi||'?') + ' | P/C: ' + (pcRatioVal||'?') + '\n' + bottomAlert,
        1
      );
    }
  } catch(e) {
    log('err', 'fetchMarketHealth failed: ' + e.message + ' | stack: ' + (e.stack||'').split('\n').slice(0,3).join(' | '));
    if (!marketHealth) {
      marketHealth = {
        ts: new Date().toLocaleString('en-US', { timeZone: 'America/Denver' }),
        regimeScore: 50, regimeLabel: 'ERROR -- check logs', regimeColor: '#ff2d55',
        regimeFactors: ['Fetch failed: ' + e.message.slice(0,60)],
        bottomSignals: 0, bottomAlert: null,
        indicators: {}, indicatorNotes: {}
      };
    }
  } finally {
    marketHealthRunning = false;
  }
}

// \\u2500\\u2500\\u2500 VALUE ENTRY WATCH SCAN \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
async function runEntryWatch(force) {
  if (!CONFIG.entryWatchlist || CONFIG.entryWatchlist.length === 0) {
    log('info', 'Entry watch: no tickers configured');
    return;
  }
  if (entryWatchRunning) { log('warn', 'Entry watch already running'); return; }
  // Once-per-day guard -- skip if already ran today (unless forced via Run Now button)
  if (!force) {
    const today = new Date().toISOString().slice(0,10);
    if (entryLastScanDate === today && entryResults && entryResults.length > 0) {
      log('info', 'Entry watch: already ran today (' + today + '), skipping. Use Run Now to force.');
      return;
    }
  }
  entryWatchRunning = true;
  log('info', '== Entry Watch scan -- ' + CONFIG.entryWatchlist.length + ' tickers ==');
  entryResults = [];

  try {
  for (const entry of CONFIG.entryWatchlist) {
    const ticker = entry.ticker;
    try {
      const lp = await fetchLivePrice(ticker);
      if (!lp || !lp.price) { log('warn', 'Entry watch: no price for ' + ticker); continue; }

      const price      = parseFloat(lp.price);
      let   low        = parseFloat(entry.entryZoneLow)  || 0;
      let   high       = parseFloat(entry.entryZoneHigh) || 0;

      // Auto-suggest zone if none set -- ask Claude based on live indicators
      if ((low === 0 || high === 0) && CONFIG.anthropicKey) {
        try {
          const ind2 = lp.indicators || {};
          const zPrompt = 'Suggest entry zone for ' + ticker + '. Price:$' + lp.price +
            ' EMA20:$' + (ind2.ema20||'?') + ' EMA50:$' + (ind2.ema50||'?') +
            ' RSI:' + (ind2.rsi||'?') + ' BBLower:$' + (ind2.bbLower||'?') +
            ' BBMean:$' + (ind2.bbMean||'?') + '. Respond ONLY with JSON: {"entryZoneLow":0.00,"entryZoneHigh":0.00}';
          const zRes  = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': CONFIG.anthropicKey, 'anthropic-version': '2023-06-01' },
            body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 80, messages: [{ role: 'user', content: zPrompt }] }),
          });
          const zData = await zRes.json();
          const zText = zData.content && zData.content[0] && zData.content[0].text || '';
          const zJson = JSON.parse(zText.replace(/```json|```/g, '').trim());
          low  = parseFloat(zJson.entryZoneLow)  || low;
          high = parseFloat(zJson.entryZoneHigh) || high;
          // Save back so it persists for next scan
          entry.entryZoneLow  = low;
          entry.entryZoneHigh = high;
          saveSettings();
          log('info', ticker + ' auto-zone set: $' + low + '-$' + high);
        } catch(e) { log('warn', ticker + ' auto-zone failed: ' + e.message); }
      }
      const rsi        = lp.indicators ? lp.indicators.rsi        : null;
      const ema20      = lp.indicators ? parseFloat(lp.indicators.ema20) : null;
      const ema50      = lp.indicators ? parseFloat(lp.indicators.ema50) : null;
      const bbSqueeze  = lp.indicators ? lp.indicators.bbSqueeze  : false;
      const macdHist   = lp.indicators ? lp.indicators.macdHist   : null;
      const volRatio   = lp.volRatio   ? parseFloat(lp.volRatio)  : null;
      const change     = lp.change     ? parseFloat(lp.change)    : null;

      // \\u2500\\u2500 Scoring: how well does this ticker meet entry conditions \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
      let signals = [];
      let score   = 0;

      // 1. Price in entry zone (most important -- 40 pts)
      const inZone   = low > 0 && high > 0 && price >= low && price <= high;
      const nearZone = low > 0 && high > 0 && price <= high * 1.03 && price >= low * 0.97;
      if (low === 0 || high === 0) {
        signals.push({ label: 'No entry zone set -- set a price zone for full scoring', good: null });
      } else if (inZone)        { score += 40; signals.push({ label: 'IN ENTRY ZONE $' + low + '--$' + high,      good: true  }); }
      else if (nearZone) { score += 20; signals.push({ label: 'NEAR ENTRY ZONE $' + low + '--$' + high,    good: true  }); }
      else if (price < low) {           signals.push({ label: 'BELOW ZONE -- price $' + price + ' below $' + low, good: false }); }
      else               {              signals.push({ label: 'ABOVE ZONE -- price $' + price + ' above $' + high,good: false }); }

      // 2. RSI cooled off -- 40-55 is ideal entry zone (20 pts)
      if (rsi !== null) {
        if (rsi >= 35 && rsi <= 55)      { score += 20; signals.push({ label: 'RSI ' + rsi + ' -- ideal entry range',     good: true  }); }
        else if (rsi > 55 && rsi <= 65)  { score += 10; signals.push({ label: 'RSI ' + rsi + ' -- slightly elevated',     good: null  }); }
        else if (rsi < 35)               { score += 5;  signals.push({ label: 'RSI ' + rsi + ' -- oversold, watch close', good: null  }); }
        else                             {              signals.push({ label: 'RSI ' + rsi + ' -- overbought, wait',       good: false }); }
      }

      // 3. Low volume pullback -- healthy consolidation (10 pts)
      if (volRatio !== null) {
        if (volRatio < 0.8)              { score += 10; signals.push({ label: 'Low volume pullback (' + volRatio + 'x) -- healthy',     good: true  }); }
        else if (volRatio < 1.2)         { score += 5;  signals.push({ label: 'Normal volume (' + volRatio + 'x)',                      good: null  }); }
        else                             {              signals.push({ label: 'High volume (' + volRatio + 'x) -- wait for calm',        good: false }); }
      }

      // 4. Price above EMA50 -- still in uptrend (15 pts)
      if (ema50 !== null) {
        if (price > ema50)               { score += 15; signals.push({ label: 'Above EMA50 $' + ema50 + ' -- uptrend intact',          good: true  }); }
        else                             {              signals.push({ label: 'Below EMA50 $' + ema50 + ' -- trend broken',            good: false }); }
      }

      // 5. MACD histogram turning positive -- momentum returning (10 pts)
      if (macdHist !== null) {
        if (macdHist > 0 && macdHist < 1){ score += 10; signals.push({ label: 'MACD turning positive -- momentum returning',           good: true  }); }
        else if (macdHist > 1)           { score += 5;  signals.push({ label: 'MACD positive -- momentum building',                    good: true  }); }
        else                             {              signals.push({ label: 'MACD negative -- wait for turn',                        good: false }); }
      }

      // 6. BB squeeze -- coiling before move (5 pts)
      if (bbSqueeze)                     { score += 5;  signals.push({ label: 'Bollinger squeeze -- energy coiling',                   good: true  }); }

      const status = score >= 70 ? 'STRONG ENTRY' : score >= 50 ? 'WATCH CLOSELY' : score >= 30 ? 'APPROACHING' : 'NOT YET';

      // \\u2500\\u2500 Generate shareable summary via Claude \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
      let summary = '';
      try {
        const sumPrompt = [
          'Write a 3-sentence investment summary for ' + ticker + ' based on this data.',
          'Sentence 1: Current price action and trend context.',
          'Sentence 2: Why the entry zone $' + low + '-$' + high + ' is significant technically.',
          'Sentence 3: Key risk to watch.',
          '',
          'Data: Price $' + price + ' | RSI ' + (rsi||'N/A') + ' | EMA20 $' + (ema20||'N/A') +
          ' | EMA50 $' + (ema50||'N/A') + ' | MACD hist ' + (macdHist||'N/A') +
          ' | Vol ratio ' + (volRatio||'N/A') + 'x | BB squeeze: ' + bbSqueeze +
          ' | Change: ' + (change !== null ? (change>=0?'+':'') + change + '%' : 'N/A'),
          '',
          'Be concise, specific, no fluff. Plain text only, no markdown.',
        ].join('\n');
        const sumRes  = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': CONFIG.anthropicKey, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 200, messages: [{ role: 'user', content: sumPrompt }] }),
        });
        const sumData = await sumRes.json();
        summary = (sumData.content && sumData.content[0] && sumData.content[0].text || '').trim();
      } catch(e) { log('warn', ticker + ' summary failed: ' + e.message); }

      const result = { ticker, price, change, low, high, rsi, ema20, ema50, volRatio, macdHist, bbSqueeze, score, status, signals, summary, notes: entry.notes || '', livePrice: lp };
      entryResults.push(result);

      log(score >= 70 ? 'ok' : 'info',
        ticker.padEnd(6) + ' Entry: ' + String(score).padStart(3) + '/100 ' + status +
        ' | Price:$' + price + ' Zone:$' + low + '-$' + high +
        ' | RSI:' + (rsi||'?') + ' Vol:' + (volRatio||'?') + 'x'
      );

      const signalLines = signals.map(function(s) { return (s.good ? '+ ' : s.good === false ? '- ' : '  ') + s.label; });

      // \\u2500\\u2500 Alert: price hit upper limit of entry zone \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
      if (high > 0 && price >= high && CONFIG.pushoverToken && CONFIG.pushoverUser) {
        const zoneBody = [
          ticker + '  $' + price + '  (' + (change !== null ? (change>=0?'+':'') + change + '%' : '?') + ')',
          'Price has reached entry zone ceiling: $' + high,
          'Zone: $' + low + ' -- $' + high,
          '',
          summary || '',
          '',
          entry.notes ? 'Notes: ' + entry.notes : '',
        ].filter(function(l) { return l !== null && l !== undefined; }).join('\n');
        await sendPushover('ZONE CEILING HIT ' + ticker + ' @ $' + price, zoneBody, 1);
        log('ok', 'Zone ceiling alert sent: ' + ticker + ' @ $' + price);
      }

      // \\u2500\\u2500 Alert: strong entry signal \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
      if (score >= 70 && CONFIG.pushoverToken && CONFIG.pushoverUser) {
        const body = [
          ticker + '  $' + price + '  (' + (change !== null ? (change>=0?'+':'') + change + '%' : '?') + ')',
          'Entry Zone: $' + low + ' -- $' + high,
          '',
          signalLines.join('\n'),
          '',
          summary ? summary + '\n' : '',
          entry.notes ? 'Notes: ' + entry.notes : '',
        ].filter(function(l) { return l !== null && l !== undefined; }).join('\n');
        await sendPushover('ENTRY SIGNAL ' + ticker + ' -- ' + score + '/100', body, score >= 85 ? 1 : 0);
        log('ok', 'Entry alert sent: ' + ticker + ' ' + score + '/100');
      }
    } catch(e) {
      log('err', 'Entry watch failed ' + ticker + ': ' + e.message);
    }
  }
  } catch(ewErr) {
    log('err', 'Entry watch outer error: ' + ewErr.message);
  } finally {
    entryWatchRunning = false;
  }
  log('info', '== Entry watch complete -- ' + entryResults.length + ' results ==');
  global._entryResults = entryResults;
  saveEntryResults();
  saveSettings();
}

function startScheduler() {
  if (scheduledJob) { scheduledJob.stop(); scheduledJob = null; }

  // ── Momentum scan: hourly 8am-1pm MST (14-19 UTC = 8am-1pm MST/UTC-7) ────
  // Each scan also refreshes market health and generates AI summary
  scheduledJob = cron.schedule(CONFIG.cronSchedule, async function() {
    log('info', '== Hourly momentum scan ==');
    await fetchMarketHealth();
    runScan();
  });
  log('info', 'AI scheduler running: ' + CONFIG.cronSchedule + ' (every 20min, 8am-3pm MST)');

  // ── Final momentum scan + market health at 1:30pm MST = 20:30 UTC ─────────
  cron.schedule('30 20 * * 1-5', async function() {
    log('info', '== 1:30pm MST momentum scan + market health ==');
    await fetchMarketHealth();
    runScan();
  });

  // ── Tactical Fear/Greed: 30 min before close = 1:30pm MST = 20:30 UTC ─────
  // Runs after the 1:30pm scan settles (2 min delay)
  cron.schedule('30 20 * * 1-5', async function() {
    setTimeout(async function() {
      log('info', '== Tactical Fear/Greed scan (1:30pm MST) ==');
      await fetchMarketHealth();
      setTimeout(runTacticalScan, 5000);
    }, 120000); // 2 min after scan starts
  });

  // ── Morning capitulation check: hourly 8:30am-12:30pm MST = 15:30-19:30 UTC
  cron.schedule('30 14-18 * * 1-5', async function() {
    log('info', '== Morning capitulation check (hourly 8:30am-12:30pm MST) ==');
    await fetchMarketHealth();
    setTimeout(runMorningCapitulationCheck, 5000);
  });

  // ── Value entry watch: at close 2pm MST = 21:00 UTC ──────────────────────
  cron.schedule('0 21 * * 1-5', function() {
    log('info', '== Value entry watch (2pm MST / market close) ==');
    runEntryWatch();
  });

  // ── SPY close backfill: 2:05pm MST = 21:05 UTC ───────────────────────────
  cron.schedule('5 21 * * 1-5', async function() {
    try {
      const today = new Date().toISOString().slice(0, 10);
      const entry = morningCapLog.find(function(e) { return e.date === today; });
      if (!entry) { log('info', 'SPY close backfill: no morning cap entry for today'); return; }
      if (entry.spyClose) { log('info', 'SPY close backfill: already filled for ' + today); return; }
      const spySnap = await fetchSnapshotOnly('SPY');
      if (spySnap && spySnap.price) {
        entry.spyClose    = parseFloat(spySnap.price);
        entry.spyChgPct   = spySnap.change ? parseFloat(spySnap.change) : null;
        entry.spyBounced  = entry.spyChgPct !== null ? entry.spyChgPct > 0 : null;
        fs.writeFileSync(MORNING_CAP_LOG, JSON.stringify(morningCapLog, null, 2));
        log('ok', 'SPY close backfill: ' + today + ' SPY=' + entry.spyClose + ' chg=' + entry.spyChgPct + '% bounced=' + entry.spyBounced);
      }
    } catch(e) { log('warn', 'SPY close backfill failed: ' + e.message); }
  });
}


// ═══════════════════════════════════════════════════════════════════════════════
// MORNING CAPITULATION CHECK -- 8:30am MST (10:30am ET)
// Lightweight -- only checks VIX term structure and P/C ratio
// Fires Pushover if both are in extreme fear simultaneously
// ═══════════════════════════════════════════════════════════════════════════════
async function runMorningCapitulationCheck() {
  log('info', '== Morning capitulation check (8:30am MST) running ==');
  if (!marketHealth || !marketHealth.indicators) {
    log('warn', 'Morning cap check: no market health data');
    return;
  }
  const ind = marketHealth.indicators;

  // ── Check 1: VIX term structure ───────────────────────────────────────────
  const vixTerm = ind.vixterm || null;
  const termSpread = vixTerm ? vixTerm.spread : null;
  const termExtreme = termSpread !== null && termSpread > 8; // backwardation > 8pts -- meaningful stress only

  // ── Check 2: P/C ratio ────────────────────────────────────────────────────
  // Use live ratio if available, fall back to stale last-known value
  // Early morning (pre 10am) often has no fresh P/C -- stale is still useful context
  const pcLive    = ind.pcLive || null;
  const pcStale   = pcLive && pcLive.stale;  // true if using last known value
  const pcVal     = pcLive && pcLive.ratio != null ? parseFloat(pcLive.ratio) : null;
  const isBlended = pcLive && pcLive.signal && pcLive.signal.indexOf('blended') !== -1;
  // Fear threshold: blended uses PCE levels, SPY-only uses adjusted levels
  const pcExtreme = pcVal !== null && (isBlended ? pcVal > 0.78 : pcVal > 1.45); // tightened -- genuine fear only

  // ── Check 3: SPY RSI oversold ─────────────────────────────────────────────
  const rsi = ind.rsi ? parseFloat(ind.rsi.value || 50) : 50;
  const rsiOversold = rsi < 35; // tightened -- genuinely oversold only

  log('info', 'Morning cap: termSpread=' + (termSpread !== null ? termSpread : 'n/a') +
    ' pcVal=' + (pcVal !== null ? pcVal : 'n/a') +
    ' rsi=' + rsi +
    ' | termExtreme=' + termExtreme + ' pcExtreme=' + pcExtreme + ' rsiOversold=' + rsiOversold);

  // ── Signal: need VIX term + P/C both extreme, RSI is bonus ───────────────
  const capSignal = termExtreme && pcExtreme;
  const strength  = [termExtreme, pcExtreme, rsiOversold].filter(Boolean).length;

  if (capSignal && CONFIG.pushoverToken && CONFIG.pushoverUser) {
    const title = 'MORNING CAPITULATION -- ' + strength + '/3 signals';
    const lines = [
      strength === 3 ? 'HIGH CONVICTION: All 3 capitulation signals aligned' : 'VIX term structure + P/C both extreme at 8:30am MST',
      '',
      'VIX Term: VIXY ' + (vixTerm ? vixTerm.vixy.toFixed(2) : '?') + ' vs VIXM ' + (vixTerm ? vixTerm.vixm.toFixed(2) : '?') + ' (spread +' + (termSpread !== null ? termSpread.toFixed(2) : '?') + ')',
      'P/C Ratio: ' + (pcVal !== null ? pcVal.toFixed(2) : '?') + (isBlended ? ' (blended)' : ' (SPY-only)'),
      'SPY RSI: ' + rsi.toFixed(1) + (rsiOversold ? ' -- OVERSOLD' : ''),
      '',
      'Watch for intraday bounce into close.',
    ].filter(Boolean).join('\n');
    await sendPushover(title, lines, strength === 3 ? 1 : 0);
    log('ok', 'Morning capitulation alert sent (' + strength + '/3 signals)');
    lastMorningCap = { ts: new Date().toLocaleString('en-US', { timeZone: 'America/Denver', hour12: true }), signal: true, strength, termSpread, pcVal, rsi, isBlended, aiSummary: null };
  } else {
    log('info', 'Morning cap: no signal (termExtreme=' + termExtreme + ' pcExtreme=' + pcExtreme + ')');
    lastMorningCap = { ts: new Date().toLocaleString('en-US', { timeZone: 'America/Denver', hour12: true }), signal: false, strength, termSpread, pcVal, rsi, isBlended, aiSummary: null };
  }

  // ── AI Summary for morning cap ────────────────────────────────────────────
  if (CONFIG.anthropicKey) {
    try {
      const mh = marketHealth || {};
      const prompt = [
        'Morning capitulation check at 8:30am MST:',
        'Signal: ' + (capSignal ? 'YES -- ' + strength + '/3 signals aligned' : 'NO -- conditions not met'),
        'VIX Term Structure: VIXY ' + (vixTerm ? vixTerm.vixy.toFixed(2) : 'n/a') + ' vs VIXM ' + (vixTerm ? vixTerm.vixm.toFixed(2) : 'n/a') + ' (spread ' + (termSpread !== null ? (termSpread >= 0 ? '+' : '') + termSpread.toFixed(2) : 'n/a') + ') -- ' + (termExtreme ? 'EXTREME BACKWARDATION' : 'normal'),
        'Put/Call Ratio: ' + (pcVal !== null ? pcVal.toFixed(2) : 'n/a') + ' (' + (isBlended ? 'blended PCE-equiv' : 'SPY-only') + ') -- ' + (pcExtreme ? 'ELEVATED FEAR' : 'normal'),
        'SPY RSI: ' + rsi.toFixed(1) + (rsiOversold ? ' -- OVERSOLD' : ' -- not oversold'),
        'Market Regime: ' + (mh.regimeLabel || 'unknown') + ' (' + (mh.regimeScore || '?') + '/100)',
        '',
        'Write exactly 2 sentences for a trader at 8:30am MST:',
        '1. Whether this is a credible intraday reversal setup or not, and why.',
        '2. What to watch for to confirm or invalidate the setup into the close.',
        'Be direct. Use the actual numbers. No fluff.',
      ].join('\n');
      const ctrl = new AbortController();
      const tid = setTimeout(function() { ctrl.abort(); }, 15000);
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': CONFIG.anthropicKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 150, messages: [{ role: 'user', content: prompt }] }),
        signal: ctrl.signal,
      });
      clearTimeout(tid);
      const data = await res.json();
      const aiText = data.content && data.content[0] && data.content[0].text ? data.content[0].text.trim() : null;
      if (aiText && lastMorningCap) lastMorningCap.aiSummary = aiText;
      log('info', 'Morning cap AI summary generated');
    } catch(e) { log('warn', 'Morning cap AI summary failed: ' + e.message); }
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// TACTICAL FEAR/GREED SCANNER
// Runs at 3:30pm ET (21:30 UTC) weekdays -- 30 min before close
// Completely isolated -- reads from existing marketHealth data only
// ═══════════════════════════════════════════════════════════════════════════════
async function runTacticalScan() {
  log('info', '== Tactical Fear/Greed scan starting ==');
  if (!marketHealth || !marketHealth.indicators) {
    log('warn', 'Tactical: no market health data available -- run market health first');
    return;
  }
  const ind = marketHealth.indicators;
  const mh  = marketHealth;

  // ── Component scoring (0-100 each, then averaged) ───────────────────────────
  const components = [];

  // 1. VIX -- fear gauge (high VIX = fear = potential bounce)
  let vixScore = 50, vixLabel = 'Neutral', vixNote = '';
  if (ind.vix && ind.vix.price != null) {
    const v = parseFloat(ind.vix.price);
    const vc = parseFloat(ind.vix.change || 0);
    if      (v > 40)             { vixScore = 2;  vixLabel = 'Extreme Fear';  }  // rare panic
    else if (v > 32)             { vixScore = 12; vixLabel = 'High Fear';     }  // significant stress
    else if (v > 26)             { vixScore = 28; vixLabel = 'Elevated Fear'; }  // elevated but common
    else if (v > 20)             { vixScore = 45; vixLabel = 'Neutral';       }  // normal range
    else if (v > 15)             { vixScore = 65; vixLabel = 'Greed';         }
    else                         { vixScore = 88; vixLabel = 'Extreme Greed'; }
    // Only boost on genuine reversal from panic (>30) falling hard
    if (v > 30 && vc < -8)  vixScore = Math.min(vixScore + 12, 100);
    if (v < 16 && vc > 8)   vixScore = Math.max(vixScore - 12, 0);
    vixNote = 'VIX ' + v.toFixed(1) + ' (' + (vc >= 0 ? '+' : '') + vc.toFixed(1) + '%)';
  }
  components.push({ name: 'VIX Volatility', score: vixScore, label: vixLabel, note: vixNote });

  // 2. Put/Call Ratio -- auto-detects blended vs SPY-only and applies correct thresholds
  let pcScore = 50, pcLabel = 'Neutral', pcNote = '';
  if (ind.pcLive && ind.pcLive.ratio != null) {
    const pc = parseFloat(ind.pcLive.ratio);
    const isBlended = ind.pcLive.signal && ind.pcLive.signal.indexOf('blended') !== -1;
    if (isBlended) {
      // Blended ratio is normalized toward true equity P/C -- use PCE thresholds
      if      (pc > 0.80) { pcScore = 4;  pcLabel = 'Extreme Fear';  }
      else if (pc > 0.65) { pcScore = 18; pcLabel = 'Fear';          }
      else if (pc > 0.50) { pcScore = 40; pcLabel = 'Mild Fear';     }
      else if (pc > 0.40) { pcScore = 60; pcLabel = 'Mild Greed';    }
      else                { pcScore = 88; pcLabel = 'Extreme Greed'; }
      pcNote = 'Blended P/C ' + pc.toFixed(2) + ' (PCE-equiv)';
    } else {
      // SPY-only -- use hedge-adjusted thresholds (+0.35 above PCE)
      if      (pc > 1.65) { pcScore = 4;  pcLabel = 'Extreme Fear';  }  // rare panic hedging
      else if (pc > 1.45) { pcScore = 15; pcLabel = 'High Fear';     }  // genuine put dominance
      else if (pc > 1.25) { pcScore = 32; pcLabel = 'Mild Fear';     }  // moderately elevated
      else if (pc > 1.00) { pcScore = 50; pcLabel = 'Neutral';       }  // normal SPY range
      else if (pc > 0.85) { pcScore = 68; pcLabel = 'Mild Greed';    }
      else                { pcScore = 88; pcLabel = 'Extreme Greed'; }
      pcNote = 'SPY P/C ' + pc.toFixed(2) + ' (SPY-only)';
    }
  }
  components.push({ name: 'Put/Call Ratio', score: pcScore, label: pcLabel, note: pcNote });

  // 3. SPY Momentum (price vs EMA50 + RSI)
  let spyScore = 50, spyLabel = 'Neutral', spyNote = '';
  if (ind.spy && ind.rsi) {
    const rsi  = parseFloat(ind.rsi.value || 50);
    const spyStatus = ind.spy.status || 'neutral';
    if      (rsi < 22)                           { spyScore = 4;  spyLabel = 'Extreme Fear';  }  // capitulation
    else if (rsi < 30)                           { spyScore = 15; spyLabel = 'Fear';          }  // oversold
    else if (rsi < 38)                           { spyScore = 32; spyLabel = 'Mild Fear';     }  // below neutral
    else if (rsi < 50)                           { spyScore = 48; spyLabel = 'Neutral';       }
    else if (rsi < 60)                           { spyScore = 62; spyLabel = 'Mild Greed';    }
    else if (rsi < 70)                           { spyScore = 76; spyLabel = 'Greed';         }
    else                                         { spyScore = 92; spyLabel = 'Extreme Greed'; }
    // Penalize if below EMA50 regardless of RSI
    if (spyStatus === 'danger') spyScore = Math.max(spyScore - 12, 0);
    spyNote = 'SPY RSI ' + rsi.toFixed(1) + ' / ' + (spyStatus === 'danger' ? 'below EMA50' : 'above EMA50');
  }
  components.push({ name: 'SPY Momentum', score: spyScore, label: spyLabel, note: spyNote });

  // 4. SKEW -- tail risk hedging (high SKEW = institutions buying protection = fear)
  let skewScore = 50, skewLabel = 'Neutral', skewNote = '';
  if (ind.skew && ind.skew.value != null) {
    const sk = parseFloat(ind.skew.value);
    if      (sk > 165) { skewScore = 6;  skewLabel = 'Extreme Fear';  }  // truly extreme
    else if (sk > 155) { skewScore = 18; skewLabel = 'High Fear';     }  // heavy hedging
    else if (sk > 145) { skewScore = 35; skewLabel = 'Elevated Fear'; }  // above normal
    else if (sk > 130) { skewScore = 52; skewLabel = 'Neutral';       }  // typical range
    else if (sk > 115) { skewScore = 70; skewLabel = 'Greed';         }
    else               { skewScore = 88; skewLabel = 'Extreme Greed'; }
    skewNote = 'SKEW ' + sk.toFixed(1);
  }
  components.push({ name: 'SKEW / Tail Risk', score: skewScore, label: skewLabel, note: skewNote });

  // 5. Credit Spreads -- HYG/IEI (widening = fear)
  let creditScore = 50, creditLabel = 'Neutral', creditNote = '';
  if (ind.hygiei) {
    const st = ind.hygiei.status;
    if      (st === 'danger')  { creditScore = 12; creditLabel = 'Fear';          }
    else if (st === 'caution') { creditScore = 35; creditLabel = 'Mild Fear';     }
    else if (st === 'neutral') { creditScore = 52; creditLabel = 'Neutral';       }
    else if (st === 'good')    { creditScore = 78; creditLabel = 'Greed';         }
    creditNote = 'HYG/IEI ' + (ind.hygiei.diff != null ? (ind.hygiei.diff >= 0 ? '+' : '') + ind.hygiei.diff.toFixed(2) + '%' : 'n/a');
  } else if (ind.lqdief) {
    const st = ind.lqdief.status;
    if      (st === 'danger')  { creditScore = 15; creditLabel = 'Fear';      }
    else if (st === 'caution') { creditScore = 38; creditLabel = 'Mild Fear'; }
    else if (st === 'good')    { creditScore = 75; creditLabel = 'Greed';     }
    creditNote = 'LQD/IEF fallback';
  }
  components.push({ name: 'Credit Spreads', score: creditScore, label: creditLabel, note: creditNote });

  // 6. Safe Haven Demand -- TLT vs SPY (money fleeing to bonds = fear)
  let safeScore = 50, safeLabel = 'Neutral', safeNote = '';
  if (ind.tlt && ind.spy) {
    const tltChg = parseFloat(ind.tlt.change || 0);
    const spyChg = parseFloat(ind.spy.change || 0);
    const diff   = tltChg - spyChg; // positive = money moving to bonds
    if      (diff > 1.5)  { safeScore = 8;  safeLabel = 'Extreme Fear';  }
    else if (diff > 0.5)  { safeScore = 25; safeLabel = 'Fear';          }
    else if (diff > 0.0)  { safeScore = 42; safeLabel = 'Mild Fear';     }
    else if (diff > -0.5) { safeScore = 55; safeLabel = 'Mild Greed';    }
    else if (diff > -1.5) { safeScore = 72; safeLabel = 'Greed';         }
    else                  { safeScore = 88; safeLabel = 'Extreme Greed'; }
    safeNote = 'TLT ' + (tltChg >= 0 ? '+' : '') + tltChg.toFixed(2) + '% vs SPY ' + (spyChg >= 0 ? '+' : '') + spyChg.toFixed(2) + '%';
  }
  components.push({ name: 'Safe Haven Demand', score: safeScore, label: safeLabel, note: safeNote });

  // 7. Market Breadth -- IWM vs SPY
  let breadthScore = 50, breadthLabel = 'Neutral', breadthNote = '';
  if (ind.iwm) {
    const st = ind.iwm.status;
    if      (st === 'danger')  { breadthScore = 12; breadthLabel = 'Fear';      }
    else if (st === 'caution') { breadthScore = 35; breadthLabel = 'Mild Fear'; }
    else if (st === 'good')    { breadthScore = 75; breadthLabel = 'Greed';     }
    breadthNote = ind.iwm.signal ? ind.iwm.signal.slice(0, 50) : 'IWM breadth';
  }
  components.push({ name: 'Market Breadth', score: breadthScore, label: breadthLabel, note: breadthNote });

  // 8. VIX Term Structure -- VIXY vs VIXM (most predictive single component)
  let vixtsScore = 50, vixtsLabel = 'Neutral', vixtsNote = '';
  if (ind.vixterm && ind.vixterm.spread != null) {
    const sp = ind.vixterm.spread;
    if      (sp > 15)  { vixtsScore = 2;  vixtsLabel = 'Extreme Fear';  }  // historic panic (rare)
    else if (sp > 10)  { vixtsScore = 14; vixtsLabel = 'High Fear';     }  // severe backwardation
    else if (sp > 5)   { vixtsScore = 30; vixtsLabel = 'Elevated Fear'; }  // meaningful backwardation
    else if (sp > 0)   { vixtsScore = 46; vixtsLabel = 'Mild Fear';     }  // mild backwardation -- common
    else if (sp > -4)  { vixtsScore = 58; vixtsLabel = 'Neutral';       }  // normal contango
    else if (sp > -8)  { vixtsScore = 74; vixtsLabel = 'Greed';         }  // steep contango
    else               { vixtsScore = 90; vixtsLabel = 'Extreme Greed'; }  // very steep = complacency
    vixtsNote = 'VIXY ' + ind.vixterm.vixy.toFixed(2) + ' vs VIXM ' + ind.vixterm.vixm.toFixed(2) + ' (spread ' + (sp >= 0 ? '+' : '') + sp.toFixed(2) + ')';
  }
  components.push({ name: 'VIX Term Structure', score: vixtsScore, label: vixtsLabel, note: vixtsNote });

  // ── Composite score (weighted average) ──────────────────────────────────────
  // Weights based on predictive value for tactical bounce/selloff
  const weights = {
    'VIX Term Structure': 2,    // strong signal but needs confirmation -- reduced from 3x
    'Put/Call Ratio':     2.5,  // strong contrarian -- slightly upweighted
    'VIX Volatility':     2,    // core fear gauge + direction
    'SPY Momentum':       1.5,  // good but slightly lagging
    'SKEW / Tail Risk':   1,    // confirms but weak alone
    'Credit Spreads':     1,    // better for selloff than bounce
    'Safe Haven Demand':  1,    // coincident not leading
    'Market Breadth':     0.5,  // weakest predictor
  };
  const validComponents = components.filter(function(comp) { return comp.score !== 50 || comp.note; });
  var weightedSum = 0, totalWeight = 0;
  validComponents.forEach(function(comp) {
    var w = weights[comp.name] || 1;
    weightedSum  += comp.score * w;
    totalWeight  += w;
    comp.weight   = w; // store for display
  });
  const compositeScore = Math.round(totalWeight > 0 ? weightedSum / totalWeight : 50);

  // ── Fear/Greed label ─────────────────────────────────────────────────────────
  let compositeLabel, compositeColor;
  if      (compositeScore <= 20) { compositeLabel = 'Extreme Fear';  compositeColor = '#ff2d55'; }
  else if (compositeScore <= 38) { compositeLabel = 'Fear';          compositeColor = '#ff6b35'; }
  else if (compositeScore <= 55) { compositeLabel = 'Neutral';       compositeColor = '#c8dde8'; }
  else if (compositeScore <= 72) { compositeLabel = 'Greed';         compositeColor = '#ffd166'; }
  else if (compositeScore <= 88) { compositeLabel = 'High Greed';    compositeColor = '#06d6a0'; }
  else                           { compositeLabel = 'Extreme Greed'; compositeColor = '#39ff14'; }

  // ── Tactical signal: bounce or selloff watch ─────────────────────────────────
  // Bounce: composite <= 30 (at least 4/8 components in fear territory)
  // Selloff: composite >= 72 (at least 4/8 in greed territory)
  // Weighted signal counts -- high-weight components count more
  const fearCount  = components.filter(function(c) { return c.score <= 35; }).length;
  const greedCount = components.filter(function(c) { return c.score >= 65; }).length;
  var fearWeight = 0, greedWeight = 0;
  components.forEach(function(comp) {
    var w = comp.weight || 1;
    if (comp.score <= 35) fearWeight  += w;
    if (comp.score >= 65) greedWeight += w;
  });
  // Threshold: 7.0 weighted points -- requires multiple confirming signals, not just one extreme
  let tacticalSignal = null, tacticalColor = null;
  if      (fearWeight  >= 7.0) { tacticalSignal = 'BOUNCE WATCH -- ' + fearCount + '/8 signals (' + fearWeight.toFixed(1) + ' weighted pts)';  tacticalColor = '#39ff14'; }
  else if (greedWeight >= 7.0) { tacticalSignal = 'SELLOFF WATCH -- ' + greedCount + '/8 signals (' + greedWeight.toFixed(1) + ' weighted pts)'; tacticalColor = '#ff2d55'; }

  // ── AI Summary ───────────────────────────────────────────────────────────────
  let aiSummary = null;
  if (CONFIG.anthropicKey) {
    try {
      const componentLines = components.map(function(c) {
        return c.name + ': ' + c.score + '/100 (' + c.label + ') -- ' + c.note;
      }).join('\n');
      const tacticalPrompt = [
        'Market Fear/Greed composite score: ' + compositeScore + '/100 (' + compositeLabel + ')',
        'Tactical signal: ' + (tacticalSignal || 'none -- conditions not aligned'),
        '',
        'Component breakdown:',
        componentLines,
        '',
        'Overall market regime: ' + (mh.regimeLabel || 'unknown') + ' (' + (mh.regimeScore || '?') + '/100)',
        '',
        'Write exactly 3 sentences for a trader reviewing this 30 minutes before market close:',
        '1. What the composite score and dominant components are saying right now.',
        '2. Whether there is a tactical setup for an overnight play (bounce or fade).',
        '3. The single most important risk to that setup.',
        'Be specific, direct, and use the actual numbers. No fluff.',
      ].join('\n');

      const aiCtrl = new AbortController();
      const aiTid  = setTimeout(function() { aiCtrl.abort(); }, 20000);
      const aiRes  = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': CONFIG.anthropicKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 600, messages: [{ role: 'user', content: tacticalPrompt }] }),
        signal: aiCtrl.signal,
      });
      clearTimeout(aiTid);
      const aiData = await aiRes.json();
      aiSummary = aiData.content && aiData.content[0] && aiData.content[0].text
        ? aiData.content[0].text.trim() : null;
      log('info', 'Tactical AI summary generated');
    } catch(e) { log('warn', 'Tactical AI summary failed: ' + e.message); }
  }

  // ── Store result ─────────────────────────────────────────────────────────────
  lastTactical = {
    ts:             new Date().toLocaleString('en-US', { timeZone: 'America/Denver', hour12: true }),
    compositeScore,
    compositeLabel,
    compositeColor,
    tacticalSignal,
    tacticalColor,
    fearCount,
    greedCount,
    components,
    regimeScore:    mh.regimeScore || null,
    regimeLabel:    mh.regimeLabel || null,
    aiSummary,
  };

  log(tacticalSignal ? 'ok' : 'info', 'Tactical scan complete -- ' + compositeLabel + ' (' + compositeScore + ')' + (tacticalSignal ? ' | ' + tacticalSignal : ''));

  // ── Pushover if signal triggered ─────────────────────────────────────────────
  if (tacticalSignal && CONFIG.pushoverToken && CONFIG.pushoverUser) {
    const triggerComponents = components.filter(function(comp) { return fearWeight >= 5.5 ? comp.score <= 35 : comp.score >= 65; });
    const lines = [
      String(tacticalSignal),
      'Fear/Greed Score: ' + compositeScore + '/100 (' + compositeLabel + ')',
      triggerComponents.map(function(comp) { return comp.name + ': ' + (comp.note || ''); }).join('\n'),
      aiSummary ? String(aiSummary).slice(0, 200) : '',
    ].filter(Boolean).join('\n');
    await sendPushover('TACTICAL: ' + tacticalSignal.split(' --')[0], lines, 1);
  }
}

// \\u2500\\u2500\\u2500 UOA HELPERS \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
function isUnusualActivity(opt) {
  const vol     = (opt.day && opt.day.volume) || 0;
  const oi      = opt.open_interest || 1;
  const ask     = (opt.last_quote && opt.last_quote.ask) || 0;
  const premium = vol * ask * 100;
  return (vol > 500 && vol / oi >= 3) || (vol > 2000) || (premium > 50000 && vol > 100);
}

function scoreUOA(opt) {
  const vol     = (opt.day && opt.day.volume) || 0;
  const oi      = opt.open_interest || 1;
  const ratio   = vol / oi;
  const ask     = (opt.last_quote && opt.last_quote.ask) || 0;
  const iv      = opt.implied_volatility || 0;
  const delta   = (opt.greeks && opt.greeks.delta) || 0;
  const premium = vol * ask * 100;

  let score = 0;
  const breakdown = [];

  if (ratio >= 3)        { score += 20; breakdown.push('Vol/OI ' + ratio.toFixed(1) + 'x (+20)'); }
  if (ratio >= 10)       { score += 20; breakdown.push('Extreme ratio 10x+ (+20)'); }
  if (ratio >= 50)       { score += 20; breakdown.push('Massive ratio 50x+ (+20)'); }
  if (vol > 1000)        { score += 15; breakdown.push('High vol ' + vol.toLocaleString() + ' (+15)'); }
  if (vol > 5000)        { score += 15; breakdown.push('Very high vol 5000+ (+15)'); }
  if (premium > 100000)  { score += 10; breakdown.push('Premium $' + (premium/1000).toFixed(0) + 'K (+10)'); }
  if (premium > 1000000) { score += 10; breakdown.push('Whale $1M+ premium (+10)'); }
  if (iv > 0.5)          { score += 5;  breakdown.push('High IV ' + (iv*100).toFixed(0) + '% (+5)'); }
  if (Math.abs(delta) > 0.7) { score += 5; breakdown.push('Deep ITM delta ' + delta.toFixed(2) + ' (+5)'); }

  return { score: Math.min(score, 100), breakdown, premium, ratio, iv, delta };
}

function buildUOAAlert(ticker, opt, isMarketWide) {
  const details  = opt.details || {};
  const vol      = (opt.day && opt.day.volume) || 0;
  const oi       = opt.open_interest || 0;
  const ask      = (opt.last_quote && opt.last_quote.ask) || 0;
  const expiry   = details.expiration_date || '?';
  const strike   = details.strike_price || '?';
  const type     = (details.contract_type || '').toUpperCase();
  const daysOut  = expiry !== '?' ? Math.ceil((new Date(expiry) - new Date()) / 86400000) : '?';
  const { score, breakdown, premium, ratio, iv, delta } = scoreUOA(opt);
  const ratioStr = oi > 0 ? (vol/oi).toFixed(1) : 'inf';
  const premiumK = (premium / 1000).toFixed(0);
  const sentiment = type === 'CALL' ? 'BULLISH' : 'BEARISH';
  const prefix = isMarketWide ? 'MARKET' : 'WATCHLIST';

  return { ticker, score, breakdown, type, strike, expiry, daysOut,
           vol, oi, ratioStr, premiumK, sentiment, prefix,
           iv, delta, time: new Date().toLocaleTimeString() };
}

async function alertUOA(alert) {
  const { ticker, score, breakdown, type, strike, expiry, daysOut,
          vol, oi, ratioStr, premiumK, sentiment, prefix, iv, delta } = alert;

  uoaResults.unshift(alert);
  if (uoaResults.length > 100) uoaResults.pop();

  log('ok', prefix + '-UOA ' + ticker + ' ' + type + ' $' + strike +
    ' exp:' + expiry + ' (' + daysOut + 'd)' +
    ' | Vol:' + Number(vol).toLocaleString() +
    ' OI:' + Number(oi).toLocaleString() +
    ' (' + ratioStr + 'x)' +
    ' | $' + premiumK + 'K' +
    ' | Score:' + score);

  const emoji = type === 'CALL' ? '🟢' : '🔴';
  const tier  = score >= 90 ? '🔥 MONSTER' : score >= 80 ? '⚡ WHALE' : score >= 60 ? '👀 UNUSUAL' : 'UOA';
  const title = emoji + ' ' + tier + ' ' + ticker + ' ' + type + ' (' + score + '/100)';
  const bodyLines = [
    sentiment + ' -- $' + strike + ' strike',
    'Expiry: ' + expiry + ' (' + daysOut + ' days)',
    '',
    'Volume:  ' + Number(vol).toLocaleString() + ' contracts',
    'OI:      ' + Number(oi).toLocaleString(),
    'Vol/OI:  ' + ratioStr + 'x',
    'Premium: $' + premiumK + 'K',
  ];
  if (iv)    bodyLines.push('IV:      ' + (iv*100).toFixed(0) + '%');
  if (delta) bodyLines.push('Delta:   ' + delta.toFixed(2));
  bodyLines.push('');
  bodyLines.push('Score breakdown:');
  breakdown.forEach(function(b) { bodyLines.push('  ' + b); });

  // Only push high-conviction signals -- score 60+ with real premium
  const { premium: alertPremium } = alert;
  const premK = parseFloat(alert.premiumK) || 0;
  if (score < 90) {
    log('info', 'UOA alert suppressed (score ' + score + ' < 90): ' + ticker);
    return;
  }
  if (premK < 500) {
    log('info', 'UOA alert suppressed (premium $' + premK + 'K < $100K): ' + ticker);
    return;
  }

  // Pushover priority: 90+ = emergency (bypass DND), 80+ = high, 60+ = normal
  const priority = score >= 90 ? 1 : score >= 80 ? 1 : 0;
  await sendPushover(title, bodyLines.join('\n'), priority);
}

// \\u2500\\u2500\\u2500 WATCHLIST UOA SCAN \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
// \\u2500\\u2500\\u2500 TRADIER UOA SCAN (replaces Polygon) \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
async function fetchTradierChain(ticker) {
  if (!CONFIG.tradierToken) return [];
  try {
    // Get nearest expiry
    const expRes = await fetch(
      'https://api.tradier.com/v1/markets/options/expirations?symbol=' + ticker + '&includeAllRoots=false',
      { headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' } }
    );
    if (!expRes.ok) throw new Error('Tradier exp HTTP ' + expRes.status);
    const expJson = await expRes.json();
    const exps = expJson.expirations && expJson.expirations.date;
    if (!exps) return [];
    // Take nearest 2 expiries to get meaningful volume
    const expList = (Array.isArray(exps) ? exps : [exps]).slice(0, 2);
    const allOpts = [];
    for (const exp of expList) {
      const cRes = await fetch(
        'https://api.tradier.com/v1/markets/options/chains?symbol=' + ticker + '&expiration=' + exp + '&greeks=true',
        { headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' } }
      );
      if (!cRes.ok) continue;
      const cJson = await cRes.json();
      const opts = cJson.options && cJson.options.option;
      if (opts && opts.length) {
        opts.forEach(function(o) { o._ticker = ticker; o._expiry = exp; });
        allOpts.push(...opts);
      }
      await new Promise(function(r) { setTimeout(r, 250); });
    }
    // Fetch underlying price for moneyness filtering
    let underlyingPrice = null;
    try {
      const qRes = await fetch(
        'https://api.tradier.com/v1/markets/quotes?symbols=' + ticker,
        { headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' } }
      );
      if (qRes.ok) {
        const qJson = await qRes.json();
        const q = qJson.quotes && qJson.quotes.quote;
        underlyingPrice = q && q.last ? parseFloat(q.last) : null;
      }
    } catch(e) { /* non-fatal */ }

    // Attach underlying price to every contract for moneyness filtering
    if (underlyingPrice) {
      allOpts.forEach(function(o) { o._underlyingPrice = underlyingPrice; });
    }

    return allOpts;
  } catch(e) {
    log('warn', 'fetchTradierChain ' + ticker + ': ' + e.message);
    return [];
  }
}

function isTradierUnusual(o) {
  const vol     = o.volume || 0;
  const oi      = o.open_interest || 1;
  const ask     = o.ask || 0;
  const bid     = o.bid || 0;
  const mid     = (ask + bid) / 2 || ask;
  const premium = vol * mid * 100;
  const ratio   = vol / oi;
  const daysOut = o._expiry ? Math.ceil((new Date(o._expiry) - new Date()) / 86400000) : 999;

  // ── Moneyness filter: reject deep ITM/OTM garbage ──
  // Real unusual activity happens within 30% of current price
  // _underlyingPrice is attached by fetchTradierChain when building the chain
  if (o._underlyingPrice && o.strike) {
    const pctFromPrice = Math.abs(o.strike - o._underlyingPrice) / o._underlyingPrice;
    if (pctFromPrice > 0.30) return false;  // strike >30% away = deep ITM/OTM junk
  }

  // Reject near-zero bid (illiquid / no real market)
  if (mid < 0.05) return false;

  // Must pass at least one high-conviction filter:
  const bigRatio   = vol >= 500  && ratio >= 5;      // 5x vol/OI minimum
  const bigVolume  = vol >= 5000;                     // massive raw volume
  const bigPremium = premium >= 200000 && vol >= 200; // $200K+ real money
  return bigRatio || bigVolume || bigPremium;
}

function scoreTradierUOA(o) {
  const vol     = o.volume || 0;
  const oi      = o.open_interest || 1;
  const ratio   = vol / oi;
  const ask     = o.ask || 0;
  const bid     = o.bid || 0;
  const mid     = (ask + bid) / 2 || ask;
  const iv      = o.greeks && o.greeks.mid_iv ? o.greeks.mid_iv : (o.implied_volatility || 0);
  const delta   = o.greeks && o.greeks.delta ? Math.abs(o.greeks.delta) : 0;
  const premium = vol * mid * 100; // use mid price for more accurate premium
  const daysOut = o._expiry ? Math.ceil((new Date(o._expiry) - new Date()) / 86400000) : 999;
  let score = 0;
  const breakdown = [];

  // ── Hard disqualifiers: garbage data ──
  // Deep ITM (delta near 1.0) with extreme IV = mispriced stale contract
  if (delta >= 0.95 && iv > 1.5) return { score: 0, breakdown: ['DISQUALIFIED: deep ITM + extreme IV'], premium, ratio, iv, delta, daysOut };
  // Strike >30% from underlying = not real unusual activity
  if (o._underlyingPrice && o.strike) {
    const pctAway = Math.abs(o.strike - o._underlyingPrice) / o._underlyingPrice;
    if (pctAway > 0.30) return { score: 0, breakdown: ['DISQUALIFIED: strike ' + (pctAway*100).toFixed(0) + '% from price'], premium, ratio, iv, delta, daysOut };
  }
  // IV > 300% is almost always a data artifact
  if (iv > 3.0) return { score: 0, breakdown: ['DISQUALIFIED: IV ' + (iv*100).toFixed(0) + '% -- data artifact'], premium, ratio, iv, delta, daysOut };

  // \\u2500\\u2500 Volume/OI ratio -- smart money footprint (max 40pts) \\u2500\\u2500
  if (ratio >= 3)   { score += 15; breakdown.push('Vol/OI ' + ratio.toFixed(1) + 'x (+15)'); }
  if (ratio >= 10)  { score += 15; breakdown.push('Ratio 10x+ surge (+15)'); }
  if (ratio >= 50)  { score += 10; breakdown.push('Ratio 50x+ extreme (+10)'); }

  // \\u2500\\u2500 Raw volume -- size matters (max 20pts) \\u2500\\u2500
  if (vol >= 2000)  { score += 10; breakdown.push('Vol ' + vol.toLocaleString() + ' (+10)'); }
  if (vol >= 10000) { score += 10; breakdown.push('Vol 10K+ massive (+10)'); }

  // \\u2500\\u2500 Premium paid -- real money conviction (max 30pts) \\u2500\\u2500
  if (premium >= 250000)  { score += 10; breakdown.push('Premium $' + (premium/1000).toFixed(0) + 'K (+10)'); }
  if (premium >= 1000000) { score += 10; breakdown.push('$1M+ whale flow (+10)'); }
  if (premium >= 5000000) { score += 10; breakdown.push('$5M+ institutional (+10)'); }

  // \\u2500\\u2500 Timing -- not same-day expiry (weeklies are noise) (10pts) \\u2500\\u2500
  if (daysOut >= 7  && daysOut <= 45) { score += 7;  breakdown.push(daysOut + 'd expiry -- tactical (+7)'); }
  if (daysOut > 45)                   { score += 10; breakdown.push(daysOut + 'd expiry -- conviction (+10)'); }

  // \\u2500\\u2500 IV context -- is it elevated? (5pts) \\u2500\\u2500
  if (iv > 0.6) { score += 5; breakdown.push('IV ' + (iv*100).toFixed(0) + '% elevated (+5)'); }

  // \\u2500\\u2500 Delta -- directional vs lottery (5pts) \\u2500\\u2500
  if (delta >= 0.4 && delta <= 0.7) { score += 5; breakdown.push('Delta ' + delta.toFixed(2) + ' near ATM (+5)'); }

  // \\u2500\\u2500 Penalty: same-day expiry (lottery tickets) \\u2500\\u2500
  if (daysOut <= 1) { score = Math.max(0, score - 20); breakdown.push('Same-day expiry PENALTY (-20)'); }

  return { score: Math.min(score, 100), breakdown, premium, ratio, iv, delta, daysOut };
}

async function scanUOA() {
  if (!CONFIG.tradierToken) { log('warn', 'UOA skipped -- TRADIER_TOKEN not set'); return; }
  log('info', '-- Watchlist UOA scan starting --');

  for (const ticker of CONFIG.watchlist) {
    try {
      const chain = await fetchTradierChain(ticker);
      if (!chain.length) { log('info', 'UOA ' + ticker + ' -- 0 contracts'); continue; }
      log('info', 'UOA ' + ticker + ' -- ' + chain.length + ' contracts');
      for (const opt of chain) {
        if (!isTradierUnusual(opt)) continue;
        const key = ticker + '-' + opt.symbol;
        if (uoaAlerted.has(key)) continue;
        uoaAlerted.add(key);
        // Normalize to shared alert format
        const { score, breakdown } = scoreTradierUOA(opt);
        if (score < CONFIG.uoaMinScore) continue;
        const vol  = opt.volume || 0;
        const oi   = opt.open_interest || 0;
        const ask  = opt.ask || 0;
        const premium = vol * ask * 100;
        const ratio = oi > 0 ? (vol/oi).toFixed(1) : 'inf';
        const type  = (opt.option_type || '').toUpperCase();
        const alert = {
          ticker, score, breakdown, type,
          strike:    opt.strike,
          expiry:    opt._expiry,
          daysOut:   opt._expiry ? Math.ceil((new Date(opt._expiry) - new Date()) / 86400000) : '?',
          vol, oi, ratioStr: ratio,
          premiumK:  (premium/1000).toFixed(0),
          sentiment: type === 'CALL' ? 'BULLISH' : 'BEARISH',
          prefix:    'WATCHLIST',
          iv:        opt.greeks ? opt.greeks.mid_iv : 0,
          delta:     opt.greeks ? opt.greeks.delta  : 0,
          time:      new Date().toLocaleTimeString(),
        };
        await alertUOA(alert);
      }
    } catch(err) {
      log('err', 'UOA ' + ticker + ' -- ' + err.message);
    }
  }
  log('info', '-- Watchlist UOA done --');
}

// \\u2500\\u2500\\u2500 MARKET-WIDE UOA SCAN \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
async function scanMarketWideUOA() {
  if (!CONFIG.tradierToken) return;
  if (!CONFIG.marketWideUOA) { log('info', 'Market-wide UOA disabled'); return; }
  log('info', '-- Market-wide UOA scan starting --');

  try {
    // Market-wide scan: query a broad list of popular/volatile tickers
    // Uses same v3/snapshot/options/{ticker} endpoint as watchlist scan
    const marketTickers = [
      'SPY','QQQ','IWM','DIA',
      'MSFT','AAPL','NVDA','TSLA','META','AMZN','GOOGL','NFLX',
      'AMD','INTC','COIN','MSTR','PLTR','HOOD','SOFI','RBLX',
      'GME','AMC','BBBY','RIVN','LCID','NIO','XPEV','SNAP',
      'UBER','LYFT','ABNB','DASH','SHOP','SQ','PYPL','ROKU',
      'BA','GS','JPM','BAC','C','WFC','XOM','CVX','OXY',
    ];

    const toScan = marketTickers.filter(t => !CONFIG.watchlist.includes(t));
    const contracts = [];

    for (const ticker of toScan) {
      try {
        const chain = await fetchTradierChain(ticker);
        if (chain.length) {
          contracts.push(...chain);
          log('info', 'Market UOA ' + ticker + ': ' + chain.length + ' contracts');
        }
      } catch(e) {
        log('warn', 'Market-wide fetch error ' + ticker + ': ' + e.message);
      }
    }

    if (!contracts.length) { log('warn', 'Market-wide UOA -- no data'); return; }
    log('info', 'Market-wide UOA -- ' + contracts.length + ' contracts to check');

    let alertCount = 0;
    for (const opt of contracts) {
      const ticker = opt._ticker || '';
      if (!ticker) continue;
      if (CONFIG.watchlist.includes(ticker)) continue;
      if (!isTradierUnusual(opt)) continue;
      const key = 'mw-' + ticker + '-' + (opt.symbol || ticker);
      if (uoaAlerted.has(key)) continue;
      uoaAlerted.add(key);

      const { score, breakdown } = scoreTradierUOA(opt);
      if (score < CONFIG.uoaMinScore) continue;
      const vol  = opt.volume || 0;
      const oi   = opt.open_interest || 0;
      const ask  = opt.ask || 0;
      const premium = vol * ask * 100;
      const type = (opt.option_type || '').toUpperCase();
      const alert = {
        ticker, score, breakdown, type,
        strike: opt.strike, expiry: opt._expiry,
        daysOut: opt._expiry ? Math.ceil((new Date(opt._expiry) - new Date()) / 86400000) : '?',
        vol, oi, ratioStr: oi > 0 ? (vol/oi).toFixed(1) : 'inf',
        premiumK: (premium/1000).toFixed(0),
        sentiment: type === 'CALL' ? 'BULLISH' : 'BEARISH',
        prefix: 'MARKET', iv: opt.greeks ? opt.greeks.mid_iv : 0,
        delta: opt.greeks ? opt.greeks.delta : 0,
        time: new Date().toLocaleTimeString(),
      };
      await alertUOA(alert);
      alertCount++;

      if (alertCount >= 10) { log('warn', 'Market-wide UOA -- hit 10 alert cap'); break; }
      await new Promise(function(r) { setTimeout(r, 300); });
    }
    log('info', '-- Market-wide UOA done -- ' + alertCount + ' alerts --');
  } catch(err) {
    log('err', 'Market-wide UOA error: ' + err.message);
  }

  const now = new Date();
  if (now.getHours() === 0 && now.getMinutes() < 5) uoaAlerted.clear();
}

function startUOAScheduler() {
  if (uoaJob) { uoaJob.stop(); uoaJob = null; }
  if (!CONFIG.tradierToken) { log('info', 'UOA scheduler not started -- no Tradier token'); return; }
  // Hourly 8:05am-1:05pm MST (15:05-20:05 UTC) -- staggered 5 min after momentum scan
  uoaJob = cron.schedule('5 14-19 * * 1-5', async function() {
    log('info', '== UOA hourly scan (8:05am-1:05pm MST) ==');
    await scanUOA();
    await new Promise(function(r) { setTimeout(r, 30000); }); // 30s stagger
    await scanMarketWideUOA();
  });
  log('info', 'UOA scheduler started -- hourly at :05 during market hours (9:30am-4pm ET)');
}

// \\u2500\\u2500\\u2500 HTML \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
function esc(str) {
  return String(str)
    .replace(/&/g,'&amp;')
    .replace(/</g,'&lt;')
    .replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;');
}

function renderHTML() {
  const sorted = [...lastResults].sort(function(a,b) { return (b.score||0)-(a.score||0); });

  // \\u2500\\u2500 Market Health Dashboard HTML -- rendered client-side via /api/market-health
  const marketHealthHTML = '<div id="mh-container"><div style="padding:20px;text-align:center;color:#4a6272;font-size:11px;letter-spacing:2px">FETCHING MARKET DATA...</div></div>';

  // \\u2500\\u2500 Value Entry Watch HTML \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
  const sortedEntry = [...entryResults].sort(function(a,b) { return (b.score||0)-(a.score||0); });
  const entryScanDate = entryLastScanDate || null;

  // \\u2500\\u2500 Entry Watch card builder \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
  let entryRows = '';
  for (let ei = 0; ei < sortedEntry.length; ei++) {
    const r     = sortedEntry[ei];
    const sc    = r.score || 0;
    const price = parseFloat(r.price) || 0;
    const low   = parseFloat(r.low)   || 0;
    const high  = parseFloat(r.high)  || 0;

    // Status colour
    const scoreCol = sc >= 70 ? '#39ff14' : sc >= 50 ? '#ff6b35' : '#c8dde8';
    const scoreBg  = sc >= 70 ? 'rgba(57,255,20,0.08)' : sc >= 50 ? 'rgba(255,107,53,0.08)' : 'rgba(0,229,255,0.03)';
    const pxCol    = (r.change !== null && r.change !== undefined && parseFloat(r.change) >= 0) ? '#39ff14' : '#ff2d55';
    const chgStr   = (r.change !== null && r.change !== undefined) ? (parseFloat(r.change) >= 0 ? '+' : '') + parseFloat(r.change).toFixed(2) + '%' : '';

    // Zone position gauge (0–100% where price sits vs zone)
    let gaugePct = 50, gaugeLabel = '', gaugeColor = '#4a6272', inZone = false;
    if (low > 0 && high > 0 && price > 0) {
      const zoneRange = high - low;
      if (zoneRange > 0) {
        gaugePct = Math.max(0, Math.min(100, ((price - low) / zoneRange) * 100));
        if (price < low) {
          gaugeLabel = 'BELOW ZONE \\u25bc $' + (low - price).toFixed(2) + ' away';
          gaugeColor = '#00e5ff';
        } else if (price > high) {
          gaugeLabel = 'ABOVE ZONE \\u25b2 $' + (price - high).toFixed(2) + ' above';
          gaugeColor = '#ff2d55';
        } else {
          inZone = true;
          gaugeLabel = 'IN ZONE ✓';
          gaugeColor = '#39ff14';
        }
      }
    }

    // Signal pills
    let sigHTML = '';
    if (r.signals && r.signals.length) {
      r.signals.forEach(function(s) {
        const c = s.good === true ? '#39ff14' : s.good === false ? '#ff2d55' : '#4a6272';
        const p = s.good === true ? '\\u25b2' : s.good === false ? '\\u25bc' : '--';
        sigHTML += '<span style="display:inline-block;margin:2px 4px 2px 0;padding:2px 8px;border:1px solid ' + c + '22;color:' + c + ';font-size:9px;letter-spacing:1px;border-radius:2px">' + p + ' ' + esc(s.label) + '</span>';
      });
    }

    entryRows +=
      '<div style="padding:16px 20px;border-bottom:1px solid #0d1f2d;background:' + scoreBg + '">' +

        // \\u2500\\u2500 Row 1: ticker / score / price / status \\u2500\\u2500
        '<div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:10px">' +
          '<div style="font-size:15px;font-weight:700;letter-spacing:3px;color:#eaf4fb;min-width:60px">' + esc(r.ticker) + '</div>' +
          '<div style="font-size:28px;font-weight:700;color:' + scoreCol + ';font-family:monospace;min-width:48px;line-height:1">' + sc + '</div>' +
          '<div style="font-size:13px;font-family:monospace;color:#eaf4fb">$' + esc(String(r.price||'')) + ' <span style="color:' + pxCol + ';font-size:12px">' + chgStr + '</span></div>' +
          '<div style="font-size:10px;font-weight:700;letter-spacing:2px;color:' + scoreCol + '">' + esc(r.status||'') + '</div>' +
          (r.notes ? '<div style="font-size:11px;color:#4a6272;font-style:italic;flex:1">' + esc(r.notes) + '</div>' : '') +
        '</div>' +

        // \\u2500\\u2500 Row 2: Zone gauge \\u2500\\u2500
        (low > 0 && high > 0 ?
          '<div style="margin-bottom:10px">' +
            '<div style="display:flex;justify-content:space-between;font-size:10px;color:#4a6272;margin-bottom:4px;letter-spacing:1px">' +
              '<span>ENTRY ZONE <span style="color:#c8dde8">$' + low.toFixed(2) + ' -- $' + high.toFixed(2) + '</span></span>' +
              '<span style="color:' + gaugeColor + ';font-weight:700">' + gaugeLabel + '</span>' +
            '</div>' +
            '<div style="position:relative;height:6px;background:#0d1f2d;border-radius:3px;overflow:visible">' +
              // zone band
              '<div style="position:absolute;left:0;right:0;top:0;bottom:0;background:rgba(0,229,255,0.10);border-radius:3px"></div>' +
              // price marker
              '<div style="position:absolute;top:-3px;width:4px;height:12px;background:' + gaugeColor + ';border-radius:2px;transform:translateX(-50%);left:' + gaugePct.toFixed(1) + '%;box-shadow:0 0 6px ' + gaugeColor + '88"></div>' +
            '</div>' +
            '<div style="display:flex;justify-content:space-between;font-size:9px;color:#4a6272;margin-top:3px">' +
              '<span>$' + low.toFixed(2) + '</span>' +
              '<span>$' + high.toFixed(2) + '</span>' +
            '</div>' +
          '</div>'
        : '<div style="font-size:10px;color:#4a6272;margin-bottom:8px;letter-spacing:1px">NO ZONE SET -- will auto-suggest on next scan</div>') +

        // \\u2500\\u2500 Row 3: key stats \\u2500\\u2500
        '<div style="display:flex;gap:20px;flex-wrap:wrap;font-size:11px;color:#4a6272;margin-bottom:8px">' +
          '<span>RSI <strong style="color:#c8dde8">' + esc(String(r.rsi||'?')) + '</strong></span>' +
          '<span>EMA20 <strong style="color:#c8dde8">$' + esc(String(r.ema20||'?')) + '</strong></span>' +
          '<span>EMA50 <strong style="color:#c8dde8">$' + esc(String(r.ema50||'?')) + '</strong></span>' +
          '<span>Vol <strong style="color:#c8dde8">' + esc(String(r.volRatio||'?')) + 'x</strong></span>' +
          '<span>MACD <strong style="color:#c8dde8">' + esc(String(r.macdHist||'?')) + '</strong></span>' +
          (r.bbSqueeze ? '<span style="color:#ff6b35;font-weight:700">⚡ BB SQUEEZE</span>' : '') +
        '</div>' +

        // \\u2500\\u2500 Row 4: signal pills \\u2500\\u2500
        (sigHTML ? '<div style="line-height:2">' + sigHTML + '</div>' : '') +

        // \\u2500\\u2500 Row 5: AI summary \\u2500\\u2500
        (r.summary ? '<div style="margin-top:8px;font-size:11px;color:#7a9cb0;line-height:1.7;border-left:2px solid #1e2d38;padding-left:10px">' + esc(r.summary) + '</div>' : '') +

        // copy button
        '<div style="margin-top:10px">' +
          '<button onclick="copyShareText(\''+esc(r.ticker)+'\')" style="background:transparent;border:1px solid #1e2d38;color:#4a6272;padding:4px 10px;font-size:9px;letter-spacing:2px;cursor:pointer;font-family:inherit">&#128203; COPY</button>' +
        '</div>' +
      '</div>';
  }

  const entryHTML = sortedEntry.length === 0
    ? '<div style="padding:32px;text-align:center;color:#4a6272;font-size:12px;letter-spacing:1px">No scan results yet -- runs daily at 9:30am MST or click RUN NOW</div>'
    : '<div style="font-size:10px;color:#4a6272;padding:8px 20px;border-bottom:1px solid #0d1f2d;letter-spacing:1px">LAST SCAN: ' + (entryScanDate||'unknown') + ' &nbsp;·&nbsp; ' + sortedEntry.length + ' TICKERS</div>' + entryRows;

  const resultsHTML = '<div id="scan-results-container"><div style="padding:32px;text-align:center;color:#4a6272;font-size:12px;letter-spacing:1px">Loading results...</div></div>';

  const uoaHTML = uoaResults.length === 0
    ? '<div style="text-align:center;padding:32px;color:#4a6272">' +
      (CONFIG.tradierToken ? 'No unusual activity detected yet -- runs every 5 min during market hours' : 'Add TRADIER_TOKEN in Railway Variables to enable UOA scanning') +
      '</div>'
    : uoaResults.slice(0, 30).map(function(u) {
        const col = u.type === 'CALL' ? '#39ff14' : '#ff2d55';
        const bg  = u.type === 'CALL' ? 'rgba(57,255,20,0.04)' : 'rgba(255,45,85,0.04)';
        const bdText = (u.breakdown||[]).join('  |  ');
        const tag = u.prefix === 'MARKET' ? ' [MKT]' : '';
        const bdFull = (u.breakdown||[]).map(function(b) {
          return '<div style="margin-bottom:4px">&#10003; ' + esc(b) + '</div>';
        }).join('');
        return '<div ondblclick="toggleExpand(this)" style="padding:14px 18px;border-bottom:1px solid #1e2d38;background:' + bg + ';cursor:pointer" title="Double-click to expand">' +
          '<div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">' +
            '<div style="color:' + col + ';font-weight:bold;font-size:13px;letter-spacing:2px;min-width:80px">' + esc(u.ticker) + esc(tag) + '</div>' +
            '<div style="background:' + col + ';color:#080c10;padding:3px 10px;font-size:11px;font-weight:bold;letter-spacing:1px">' + esc(u.type) + '</div>' +
            '<div style="font-size:22px;font-weight:bold;color:' + col + ';font-family:monospace">' + esc(String(u.score)) + '</div>' +
            '<div style="color:#eaf4fb;font-size:13px">$' + esc(String(u.strike)) + ' strike</div>' +
            '<div style="color:#4a6272;font-size:11px">Exp: ' + esc(u.expiry) + ' (' + esc(String(u.daysOut)) + 'd)</div>' +
            '<div style="margin-left:auto;display:flex;gap:12px;align-items:center">' +
              '<div style="font-size:10px;color:#4a6272;letter-spacing:1px" class="dbl-hint">DBL-CLICK</div>' +
              '<div style="font-size:10px;color:#4a6272">' + esc(u.time) + '</div>' +
            '</div>' +
          '</div>' +
          '<div style="margin-top:8px;display:flex;gap:20px;font-size:11px;flex-wrap:wrap">' +
            '<span>Vol: <strong style="color:#eaf4fb">' + Number(u.vol).toLocaleString() + '</strong></span>' +
            '<span>OI: <strong style="color:#c8dde8">' + Number(u.oi).toLocaleString() + '</strong></span>' +
            '<span>Ratio: <strong style="color:' + col + '">' + esc(String(u.ratioStr)) + 'x</strong></span>' +
            '<span>Premium: <strong style="color:#eaf4fb">$' + esc(String(u.premiumK)) + 'K</strong></span>' +
            (u.iv ? '<span>IV: <strong style="color:#ff6b35">' + (u.iv*100).toFixed(0) + '%</strong></span>' : '') +
            (u.delta ? '<span>Delta: <strong style="color:#c8dde8">' + Number(u.delta).toFixed(2) + '</strong></span>' : '') +
          '</div>' +
          (bdText ? '<div class="summary-text" style="margin-top:6px;font-size:10px;color:#4a6272;letter-spacing:1px">' + esc(bdText) + '</div>' : '') +
          '<div class="expanded-text" style="display:none;margin-top:10px;padding:12px 14px;background:rgba(0,229,255,0.04);border-left:2px solid #00e5ff;font-size:12px;color:#c8dde8;line-height:1.8">' +
            '<div style="font-size:10px;letter-spacing:2px;color:#00e5ff;margin-bottom:10px">SCORE BREAKDOWN</div>' +
            (bdFull || '<span style="color:#4a6272">No breakdown available</span>') +
            '<div style="margin-top:12px;font-size:10px;letter-spacing:2px;color:#4a6272">CONTRACT DETAILS</div>' +
            '<div style="margin-top:6px;font-size:11px;line-height:2">' +
              'Sentiment: <strong style="color:' + col + '">' + esc(u.sentiment||'?') + '</strong><br>' +
              'Strike: <strong style="color:#eaf4fb">$' + esc(String(u.strike)) + '</strong> &nbsp; Expiry: <strong style="color:#eaf4fb">' + esc(u.expiry) + '</strong> &nbsp; Days out: <strong style="color:#eaf4fb">' + esc(String(u.daysOut)) + '</strong><br>' +
              'Volume: <strong style="color:#eaf4fb">' + Number(u.vol).toLocaleString() + '</strong> &nbsp; OI: <strong style="color:#eaf4fb">' + Number(u.oi).toLocaleString() + '</strong> &nbsp; Ratio: <strong style="color:' + col + '">' + esc(String(u.ratioStr)) + 'x</strong><br>' +
              'Est. Premium: <strong style="color:#eaf4fb">$' + esc(String(u.premiumK)) + 'K</strong>' +
              (u.iv ? ' &nbsp; IV: <strong style="color:#ff6b35">' + (u.iv*100).toFixed(0) + '%</strong>' : '') +
              (u.delta ? ' &nbsp; Delta: <strong style="color:#c8dde8">' + Number(u.delta).toFixed(2) + '</strong>' : '') +
            '</div>' +
          '</div>' +
          '</div>';
      }).join('');

  const chips = CONFIG.watchlist.map(function(t) {
    return '<span style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid #1e2d38;font-size:12px;letter-spacing:2px;color:#eaf4fb;background:#121920;margin:3px">' +
      esc(t) +
      '<span onclick="removeTicker(\'' + esc(t) + '\')" style="cursor:pointer;color:#4a6272;font-size:16px" onmouseover="this.style.color=\'#ff2d55\'" onmouseout="this.style.color=\'#4a6272\'">x</span>' +
      '</span>';
  }).join('');

  const logHTML = [...logLines].reverse().slice(0, 80).map(function(l) {
    const c = {ok:'#39ff14',warn:'#ff6b35',err:'#ff2d55',info:'#4a6272'}[l.type]||'#4a6272';
    return '<div style="color:' + c + '">[' + l.time.slice(11,19) + '] ' + esc(l.msg) + '</div>';
  }).join('');

  const keyOk  = CONFIG.anthropicKey ? '<span style="color:#39ff14">&#10003; API key OK</span>' : '<span style="color:#ff2d55">&#10007; ANTHROPIC_API_KEY missing</span>';
  const polyOk = CONFIG.polygonKey   ? '<span style="color:#39ff14">&#10003; Polygon OK</span>'  : '<span style="color:#4a6272">&#8212; Add POLYGON_API_KEY for UOA</span>';
  const pushOk = (CONFIG.pushoverUser && CONFIG.pushoverToken) ? '<span style="color:#39ff14">&#10003; Pushover OK</span>' : '<span style="color:#ff6b35">&#9888; Pushover keys missing</span>';

  return '<!DOCTYPE html>\n<html lang="en">\n<head>\n' +
    '<meta charset="UTF-8"><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">\n' +
    '<title>SIGNAL</title>\n' +
    '<link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@300;400;500;600;700&family=Space+Mono:wght@400;700&display=swap" rel="stylesheet">\n' +
    '<style>\n' +
    ':root{--bg:#070a0f;--bg2:#0c1118;--bg3:#111820;--border:#1a2535;--border2:#243040;--cyan:#00d4ff;--green:#00f076;--red:#ff3355;--orange:#ff7730;--dim:#4a6070;--text:#d8eaf5;--text2:#8aa0b0}\n' +
    '*{box-sizing:border-box;margin:0;padding:0}\n' +
    'html{scroll-behavior:smooth}\n' +
    'body{background:var(--bg);color:var(--text);font-family:\'Space Grotesk\',sans-serif;font-size:14px;min-height:100vh}\n' +
    'body::before{content:\'\';position:fixed;top:0;left:0;right:0;bottom:0;background:radial-gradient(ellipse 80% 50% at 50% -20%,rgba(0,212,255,0.04),transparent);pointer-events:none;z-index:0}\n' +
    'input,select{background:var(--bg2);border:1px solid var(--border);color:var(--text);padding:9px 13px;font-family:\'Space Grotesk\',sans-serif;font-size:13px;outline:none;width:100%;border-radius:6px;transition:border .15s}\n' +
    'input:focus,select:focus{border-color:var(--cyan);box-shadow:0 0 0 3px rgba(0,212,255,.08)}\n' +
    'input::placeholder{color:var(--dim)}\n' +
    'select option{background:var(--bg2)}\n' +
    '.btn{padding:8px 18px;font-family:\'Space Grotesk\',sans-serif;font-size:12px;font-weight:600;letter-spacing:.5px;text-transform:uppercase;cursor:pointer;border:none;border-radius:6px;transition:all .15s;white-space:nowrap}\n' +
    '.bp{background:var(--cyan);color:#070a0f}.bp:hover{background:#33ddff;transform:translateY(-1px);box-shadow:0 4px 16px rgba(0,212,255,.25)}\n' +
    '.bs{background:transparent;color:var(--cyan);border:1px solid rgba(0,212,255,.35)}.bs:hover{background:rgba(0,212,255,.08);border-color:var(--cyan)}\n' +
    '.bd{background:transparent;color:var(--red);border:1px solid rgba(255,51,85,.35)}.bd:hover{background:rgba(255,51,85,.08)}\n' +
    '.btn:disabled{opacity:.35;cursor:not-allowed;transform:none}\n' +
    '.card{background:var(--bg2);border:1px solid var(--border);border-radius:12px;margin-bottom:14px;position:relative;overflow:hidden;transition:border-color .2s}\n' +
    '.card:hover{border-color:var(--border2)}\n' +
    '.card-accent{position:absolute;top:0;left:0;right:0;height:1px;background:linear-gradient(90deg,var(--cyan),transparent 60%)}\n' +
    '.card-head{padding:14px 20px;border-bottom:1px solid var(--border);display:flex;align-items:center;justify-content:space-between}\n' +
    '.card-title{font-size:11px;font-weight:600;letter-spacing:2px;color:var(--dim);text-transform:uppercase}\n' +
    '.card-body{padding:18px 20px}\n' +
    'label{font-size:11px;font-weight:600;letter-spacing:.5px;color:var(--dim);text-transform:uppercase;display:block;margin-bottom:6px}\n' +
    '.field{margin-bottom:14px}\n' +
    '.row{display:flex;gap:14px;flex-wrap:wrap}.row .field{flex:1;min-width:140px}\n' +
    '.tag{display:inline-flex;align-items:center;padding:3px 9px;border-radius:4px;font-size:10px;font-weight:600;letter-spacing:.5px;border:1px solid}\n' +
    '.tag-green{color:var(--green);border-color:rgba(0,240,118,.25);background:rgba(0,240,118,.06)}\n' +
    '.tag-red{color:var(--red);border-color:rgba(255,51,85,.25);background:rgba(255,51,85,.06)}\n' +
    '.tag-orange{color:var(--orange);border-color:rgba(255,119,48,.25);background:rgba(255,119,48,.06)}\n' +
    '.tag-dim{color:var(--dim);border-color:var(--border);background:transparent}\n' +
    '.mono{font-family:\'Space Mono\',monospace}\n' +
    '.chip{display:inline-flex;align-items:center;gap:8px;padding:6px 12px;background:var(--bg3);border:1px solid var(--border);border-radius:6px;font-size:12px;font-weight:500}\n' +
    '@keyframes pulse{0%,100%{opacity:1}50%{opacity:.3}}\n' +
    '@keyframes fadein{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:translateY(0)}}\n' +
    '.fadein{animation:fadein .3s ease both}\n' +
    '@media(max-width:640px){\n' +
    '  .hdr-btns .btn{font-size:10px;padding:6px 10px}\n' +
    '  .scan-btns .btn{flex:1 1 45%;font-size:11px;padding:8px 8px}\n' +
    '  .result-meta{display:none!important}\n' +
    '  .wrap-pad{padding:12px!important}\n' +
    '  .lookup-row{flex-direction:column!important}\n' +
    '  .hide-mobile{display:none!important}\n' +
    '}\n' +
    '</style>\n</head>\n<body>\n' +

    '<nav style="border-bottom:1px solid var(--border);padding:0 24px;display:flex;align-items:center;justify-content:space-between;background:rgba(7,10,15,.95);backdrop-filter:blur(12px);position:sticky;top:0;z-index:100;height:56px">\n' +
    '  <div style="display:flex;align-items:center;gap:10px">\n' +
    '    <div style="font-family:\'Space Mono\',monospace;font-size:18px;font-weight:700;color:var(--cyan);letter-spacing:3px">SIGNAL</div>\n' +
    '    <div style="width:6px;height:6px;border-radius:50%;background:' + (scanRunning?'var(--orange)':'var(--green)') + ';box-shadow:0 0 8px ' + (scanRunning?'var(--orange)':'var(--green)') + ';animation:pulse 2s infinite"></div>\n' +
    '    <div style="color:var(--dim);font-size:12px">' + (scanRunning?'SCANNING':'LIVE') + ' &middot; ' + scanCount + ' scans</div>\n' +
    '  </div>\n' +
    '  <div class="hdr-btns" style="display:flex;gap:12px;align-items:center">\n' +
    '    <div style="font-size:12px">' + keyOk + '</div>\n' +
    '    <div style="font-size:12px">' + pushOk + '</div>\n' +
    '  </div>\n' +
    '</nav>\n\n' +

    '<div class="wrap-pad" style="max-width:1200px;margin:0 auto;padding:20px 24px;position:relative;z-index:1">\n\n' +
    '  <div class="scan-btns" style="display:flex;gap:8px;margin-bottom:20px;flex-wrap:wrap;align-items:center">\n' +
    '    <button class="btn bp" onclick="triggerScan(this)">&#9654; Run Scan</button>\n' +
    '    <button class="btn bs" onclick="triggerUOA(this)">&#128011; Options Scan</button>\n' +
    '    <button class="btn bs" onclick="triggerMarketUOA(this)">&#127754; Market-Wide UOA</button>\n' +
    '    <button class="btn bs" onclick="testPushover(this)">&#128276; Test Alert</button>\n' +
    '    <button class="btn bs" onclick="loadScanResults();this.textContent=\'↻ Refreshed\';setTimeout(()=>this.textContent=\'↻ Refresh Results\',1500)" style="opacity:0.7">↻ Refresh Results</button>\n' +
    '    <span id="scan-msg" style="font-size:12px;color:var(--dim);margin-left:4px">' + (lastScan ? 'Last scan: '+lastScan : '') + '</span>\n' +
    '  </div>\n\n' +

    '  <div class="card fadein" id="allstars-card"><div class="card-accent" style="background:linear-gradient(135deg,#39ff14,#ffd166)"></div>' +
    '  <div class="card-head" style="cursor:pointer" onclick="var b=document.getElementById(\'allstars-body\');b.style.display=b.style.display===\'none\'?\'block\':\'none\'">' +
    '    <span class="card-title" style="color:#39ff14;letter-spacing:2px">🚀 ALL STARS ALIGNED</span>' +
    '    <span style="font-size:11px;color:var(--dim)">Score 80+ | Vol 1.5x+ | Trend 80+ | GEX Trending | Above Flip | CTA Long | Regime 55+</span>' +
    '  </div>' +
    '  <div id="allstars-body">' +
    '    <div class="card-body"><div id="allstars-banner"><p style="color:var(--dim);font-size:12px">Loading...</p></div></div>' +
    '    <div style="padding:0 20px 16px"><div style="font-size:10px;color:var(--dim);letter-spacing:2px;margin-bottom:8px">ALERT HISTORY (THIS SESSION)</div>' +
    '    <div id="allstars-history"></div></div>' +
    '  </div>' +
    '</div>\n\n' +

    '  <div class="card fadein"><div class="card-accent"></div>\n' +
    '    <div class="card-head"><span class="card-title">Quick Lookup</span><span style="font-size:11px;color:var(--dim)">One-time single ticker analysis</span></div>\n' +
    '    <div class="card-body">\n' +
    '      <div class="lookup-row" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">\n' +
    '        <input class="lookup-input" type="text" id="lookup-ticker" placeholder="Ticker symbol e.g. CRWD" maxlength="8" style="width:220px;text-transform:uppercase;font-family:\'Space Mono\',monospace;font-weight:700;letter-spacing:2px" onkeydown="if(event.key===\'Enter\')runLookup()">\n' +
    '        <button class="btn bp" onclick="runLookup()" ' + (!CONFIG.anthropicKey?'disabled':'') + '>&#128269; Analyze</button>\n' +
    '        <span id="lookup-msg" style="font-size:12px;color:var(--dim)"></span>\n' +
    '      </div>\n' +
    '      <div id="lookup-result" style="margin-top:16px"></div>\n' +
    '    </div>\n' +
    '  </div>\n\n' +
    '  <div class="card fadein"><div class="card-accent"></div>\n' +
    '    <div class="card-head">' +
    '      <span class="card-title">AI Scan Summary</span>' +
    '      <button class="btn bs" onclick="triggerGenerateSummary(this)" style="font-size:11px;padding:5px 12px">▶ SCAN NOW</button>' +
    '    </div>\n' +
    '    <div id="scan-summary-container" style="padding:14px 20px;font-size:13px;color:var(--text);line-height:1.8;min-height:44px">\n' +
    '      <span style="color:var(--dim)">No summary yet &mdash; run a scan</span>\n' +
    '    </div>\n' +
    '  </div>\n\n' +
    '  <div class="card fadein"><div class="card-accent"></div>\n' +
    '    <div class="card-head">\n' +
    '      <span class="card-title">Market Health &mdash; Regime Indicators</span>\n' +
    '      <button class="btn bs" onclick="refreshMarketHealth(this)" style="font-size:11px;padding:5px 12px">&#8635; Refresh</button>\n' +
    '    </div>\n' +
    '    ' + marketHealthHTML + '\n' +
    '  </div>\n\n' +

    '  <div class="card fadein"><div class="card-accent" style="background:linear-gradient(135deg,#ff6b35,#ff2d55)"></div>\n' +
    '    <div class="card-head">\n' +
    '      <span class="card-title">Fear / Greed &mdash; Tactical Scanner</span>\n' +
    '      <button class="btn bs" onclick="runTacticalNow(this)" style="font-size:11px;padding:5px 12px">&#9654; Run Now</button>\n' +
    '    </div>\n' +
    '    <div id="tactical-container"><div style="padding:32px;text-align:center;color:var(--dim);font-size:12px">Runs at 1:30pm MST &mdash; or click Run Now</div></div>\n' +
    '    <div style="padding:0 24px 16px;border-top:1px solid var(--border);margin-top:8px">\n' +
    '      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">\n' +
    '        <div style="font-size:10px;font-weight:600;letter-spacing:2px;color:var(--dim)">MORNING CAPITULATION CHECK &mdash; 8:30AM MST</div>\n' +
    '        <button class="btn bs" onclick="runMorningCapNow(this)" style="font-size:10px;padding:4px 10px">&#9654; Run Now</button>\n' +
    '      </div>\n' +
    '      <div id="morning-cap-container"><span style="color:var(--dim);font-size:11px">Runs at 8:30am MST &mdash; or click Run Now</span></div>\n' +
    '    </div>\n' +
    '    <div style="padding:0 24px 16px;border-top:1px solid var(--border);margin-top:4px">\n' +
    '      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">\n' +
    '        <div style="font-size:10px;font-weight:600;letter-spacing:2px;color:var(--dim)">SIGNAL ACCURACY LOG</div>\n' +
    '        <span style="font-size:10px;color:var(--dim)">Builds over time &mdash; 1 entry per day</span>\n' +
    '      </div>\n' +
    '      <div id="backtest-container"><span style="color:var(--dim);font-size:11px">No data yet &mdash; check back after first full trading day</span></div>\n' +
    '    </div>\n' +
    '  </div>\n\n' +

    '  <div class="card fadein"><div class="card-accent"></div>\n' +
    '    <div class="card-head">\n' +
    '      <span class="card-title">Value Entry Watch</span>\n' +
    '      <div style="display:flex;gap:8px;align-items:center">\n' +
    '        <span style="font-size:10px;color:var(--dim);letter-spacing:1px">' + (entryScanDate ? 'LAST: '+entryScanDate : 'NO SCAN YET') + '</span>\n' +
    '        <button class="btn bs" onclick="triggerEntryWatch(this)" style="font-size:11px;padding:5px 12px">&#9654; RUN NOW</button>\n' +
    '      </div>\n' +
    '    </div>\n' +
    '    ' + entryHTML +
    '    <div style="padding:16px 20px;border-top:1px solid var(--border)">\n' +
    '      <div style="font-size:11px;font-weight:600;letter-spacing:1px;color:var(--dim);margin-bottom:12px;text-transform:uppercase">Add to Watch List &nbsp;<span style="color:#4a6272;font-weight:400;font-size:10px">(' + (CONFIG.entryWatchlist||[]).length + ' tickers configured)</span></div>\n' +
    '      <div style="margin-bottom:10px;display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap">\n' +
    '        <div style="flex:1;min-width:200px"><label>Bulk Import (comma-separated tickers)</label><input type="text" id="ew-bulk" placeholder="NVDA,AMD,AAPL,MSFT,META..." style="width:100%;letter-spacing:2px;text-transform:uppercase"></div>\n' +
    '        <button class="btn bp" onclick="bulkAddEntryWatch()">&#43;&#43; IMPORT ALL</button>\n' +
    '      </div>\n' +
    '      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:12px">\n' +
    '        <div><label>Ticker</label><input type="text" id="ew-ticker" placeholder="PLTR" maxlength="8" style="width:100px;text-transform:uppercase;font-family:\'Space Mono\',monospace;font-weight:700;letter-spacing:2px"></div>\n' +
    '        <div><label>Zone Low $</label><input type="number" id="ew-low" placeholder="140.00" style="width:110px" step="0.01"></div>\n' +
    '        <div><label>Zone High $</label><input type="number" id="ew-high" placeholder="155.00" style="width:110px" step="0.01"></div>\n' +
    '        <div style="flex:1;min-width:180px"><label>Research Notes</label><input type="text" id="ew-notes" placeholder="Why you like this company..."></div>\n' +
    '        <button class="btn bs" onclick="suggestZone()">&#128202; Suggest Zone</button>\n' +
    '        <button class="btn bp" onclick="addEntryWatch()">+ Add</button>\n' +
    '        <span id="ew-msg" style="font-size:12px;color:var(--dim)"></span>\n' +
    '      </div>\n' +
    '      <div id="ew-list" style="display:flex;gap:8px;flex-wrap:wrap">\n' +
    (CONFIG.entryWatchlist||[]).map(function(e) {
      return '        <div style="background:#0a1520;border:1px solid #1e2d38;padding:7px 12px;font-size:11px;display:flex;gap:10px;align-items:center">' +
        '<span style="color:#00e5ff;letter-spacing:2px">' + esc(e.ticker) + '</span>' +
        (e.entryZoneLow && e.entryZoneHigh ? '<span style="color:#4a6272">$' + e.entryZoneLow + '--$' + e.entryZoneHigh + '</span>' : '<span style="color:#4a6272">no zone set</span>') +
        (e.notes ? '<span style="color:#4a6272;font-style:italic">' + esc(e.notes.slice(0,30)) + '</span>' : '') +
        '<span onclick="removeEntryWatch(\'' + esc(e.ticker) + '\')" style="color:#ff2d55;cursor:pointer;font-size:14px;line-height:1">&times;</span>' +
        '</div>';
    }).join('\n') +
    '      </div>\n' +
    '    </div>\n' +
    '  </div>\n\n' +

    '  <div class="card fadein"><div class="card-accent"></div>' +
    '  <div class="card-head">' +
    '    <span class="card-title">AI Momentum Scan</span>' +
    '    <span style="font-size:11px;color:var(--dim)">' + (lastScan||'No scan yet') + '</span>' +
    '    <button class="btn bp" onclick="triggerScan(this)" style="font-size:11px;padding:5px 12px">▶ SCAN NOW</button>' +
    '  </div>' +
    resultsHTML + '</div>\n\n' +

    '  <div class="card fadein"><div class="card-accent"></div><div class="card-head"><span class="card-title">Unusual Options Activity</span><span style="font-size:11px;color:var(--dim)">Watchlist + Market-Wide</span></div>' + uoaHTML + '</div>\n\n' +

    '  <div class="card fadein" id="optflow-card"><div class="card-accent"></div>' +
    '  <div class="card-head"><span class="card-title">Options Flow Search</span><span style="font-size:11px;color:var(--dim)">High-volume contracts by symbol</span></div>' +
    '  <div class="card-body">' +
    '    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:12px">' +
    '      <div><div style="font-size:10px;color:var(--dim);letter-spacing:1px;margin-bottom:4px">SYMBOL</div>' +
    '        <input type="text" id="of-sym" name="of-sym" placeholder="VICR" maxlength="8" style="width:120px;text-transform:uppercase;font-family:monospace;font-weight:700;letter-spacing:2px"></div>' +
    '      <div><div style="font-size:10px;color:var(--dim);letter-spacing:1px;margin-bottom:4px">EXPIRATION</div>' +
    '        <select id="of-exp" style="width:150px"><option value="">Nearest</option></select></div>' +
    '      <div><div style="font-size:10px;color:var(--dim);letter-spacing:1px;margin-bottom:4px">CUSTOM EXP (YYYY-MM-DD)</div>' +
    '        <input type="text" id="of-custom-exp" placeholder="2026-05-15" maxlength="10" style="width:130px;font-family:monospace"></div>' +
    '      <div><div style="font-size:10px;color:var(--dim);letter-spacing:1px;margin-bottom:4px">TYPE</div>' +
    '        <select id="of-type"><option value="all">All</option><option value="call">Calls</option><option value="put">Puts</option></select></div>' +
    '      <div><div style="font-size:10px;color:var(--dim);letter-spacing:1px;margin-bottom:4px">MIN VOL</div>' +
    '        <input type="number" id="of-minvol" value="10" min="1" style="width:80px"></div>' +
    '      <button class="btn bp" onclick="ofSearch()">&#128269; Search</button>' +
    '      <button class="btn bs" onclick="ofLoadExps()">Load Expirations</button>' +
    '    </div>' +
    '    <div id="of-results"><p style="color:var(--dim);font-size:12px">Enter a symbol and click Search to see top volume options contracts.</p></div>' +
    '  </div></div>\n\n' +

    '  <div class="card fadein"><div class="card-accent"></div><div class="card-head"><span class="card-title">Watchlist</span><span style="font-size:11px;color:var(--dim)">' + CONFIG.watchlist.length + ' tickers</span></div><div class="card-body">\n' +
    '    <div style="margin-bottom:14px;display:flex;flex-wrap:wrap;gap:6px">' + (chips||'<span style="color:var(--dim);font-size:12px">No tickers yet</span>') + '</div>\n' +
    '    <div style="display:flex;gap:8px;flex-wrap:wrap">\n' +
    '      <input type="text" id="new-ticker" placeholder="Add ticker..." maxlength="8" style="width:170px;text-transform:uppercase;font-family:\'Space Mono\',monospace;font-weight:700;letter-spacing:2px" onkeydown="if(event.key===\'Enter\')addTicker()">\n' +
    '      <button class="btn bp" onclick="addTicker()">+ Add</button>\n' +
    '      <button class="btn bd" onclick="clearAll()">Clear All</button>\n' +
    '    </div>\n  </div></div>\n\n' +

    '  <div class="card fadein"><div class="card-accent"></div><div class="card-head"><span class="card-title">Scan Settings</span></div><div class="card-body"><div class="row">\n' +
    '    <div class="field"><label>Bull Alert Threshold</label><select onchange="saveSetting(\'alertThreshold\',this.value)">\n' +
    '      <option value="50" ' + (CONFIG.alertThreshold==50?'selected':'') + '>50+ (All)</option>\n' +
    '      <option value="65" ' + (CONFIG.alertThreshold==65?'selected':'') + '>65+ (Moderate)</option>\n' +
    '      <option value="75" ' + (CONFIG.alertThreshold==75?'selected':'') + '>75+ (Strong)</option>\n' +
    '      <option value="80" ' + (CONFIG.alertThreshold==80?'selected':'') + '>80+ (High conviction)</option>\n' +
    '      <option value="85" ' + (CONFIG.alertThreshold==85?'selected':'') + '>85+ (Very strong)</option>\n' +
    '    </select></div>\n' +
    '    <div class="field"><label>Bear Alert Threshold</label><select onchange="saveSetting(\'bearAlertThreshold\',this.value)">\n' +
    '      <option value="50" ' + (CONFIG.bearAlertThreshold==50?'selected':'') + '>50+ (All)</option>\n' +
    '      <option value="65" ' + (CONFIG.bearAlertThreshold==65?'selected':'') + '>65+ (Moderate)</option>\n' +
    '      <option value="75" ' + (CONFIG.bearAlertThreshold==75?'selected':'') + '>75+ (Strong)</option>\n' +
    '      <option value="80" ' + (CONFIG.bearAlertThreshold==80?'selected':'') + '>80+ (High conviction)</option>\n' +
    '      <option value="85" ' + (CONFIG.bearAlertThreshold==85?'selected':'') + '>85+ (Very strong)</option>\n' +
    '    </select></div>\n' +
    '    <div class="field"><label>Volume Threshold</label><select onchange="saveSetting(\'volThreshold\',this.value)">\n' +
    '      <option value="1.5" ' + (CONFIG.volThreshold==='1.5'?'selected':'') + '>1.5x avg</option>\n' +
    '      <option value="2"   ' + (CONFIG.volThreshold==='2'  ?'selected':'') + '>2x avg</option>\n' +
    '      <option value="3"   ' + (CONFIG.volThreshold==='3'  ?'selected':'') + '>3x avg</option>\n' +
    '    </select></div>\n' +
    '    <div class="field"><label>Timeframe</label><select onchange="saveSetting(\'timeframe\',this.value)">\n' +
    '      <option value="intraday" ' + (CONFIG.timeframe==='intraday'?'selected':'') + '>Intraday</option>\n' +
    '      <option value="daily"    ' + (CONFIG.timeframe==='daily'   ?'selected':'') + '>Daily</option>\n' +
    '      <option value="weekly"   ' + (CONFIG.timeframe==='weekly'  ?'selected':'') + '>Weekly</option>\n' +
    '    </select></div>\n' +
    '    <div class="field"><label>Scan Schedule (MST)</label><select onchange="saveSetting(\'cronSchedule\',this.value)">\n' +
    '      <option value="0 14-19 * * 1-5"  ' + (CONFIG.cronSchedule==='0 14-19 * * 1-5'  ?'selected':'') + '>Hourly 8am-1pm MDT (default)</option>\n' +
    '      <option value="*/30 14-19 * * 1-5"' + (CONFIG.cronSchedule==='*/30 14-19 * * 1-5'?'selected':'') + '>Every 30 min 8am-1pm MDT</option>\n' +
    '      <option value="0 14-21 * * 1-5"  ' + (CONFIG.cronSchedule==='0 14-21 * * 1-5'  ?'selected':'') + '>Hourly 8am-3pm MDT (extended)</option>\n' +
    '      <option value="0 14 * * 1-5"      ' + (CONFIG.cronSchedule==='0 14 * * 1-5'      ?'selected':'') + '>Once daily at 8am MDT</option>\n' +
    '    </select></div>\n' +
    '    <div class="field"><label>Market-Wide UOA</label><select onchange="saveSetting(\'marketWideUOA\',this.value===\'true\')">\n' +
    '      <option value="true"  ' + ( CONFIG.marketWideUOA?'selected':'') + '>Enabled (entire market)</option>\n' +
    '      <option value="false" ' + (!CONFIG.marketWideUOA?'selected':'') + '>Watchlist only</option>\n' +
    '    </select></div>\n' +
    '    <div class="field"><label>Min UOA Score</label><select onchange="saveSetting(\'uoaMinScore\',parseInt(this.value))">\n' +
    '      <option value="20" ' + (CONFIG.uoaMinScore==20?'selected':'') + '>20+ (Everything)</option>\n' +
    '      <option value="40" ' + (CONFIG.uoaMinScore==40?'selected':'') + '>40+ (Moderate)</option>\n' +
    '      <option value="60" ' + (CONFIG.uoaMinScore==60?'selected':'') + '>60+ (Strong only)</option>\n' +
    '      <option value="80" ' + (CONFIG.uoaMinScore==80?'selected':'') + '>80+ (Whales only)</option>\n' +
    '      <option value="85" ' + (CONFIG.uoaMinScore==85?'selected':'') + '>85+ (High conviction)</option>\n' +
    '    </select></div>\n' +
    '  </div></div></div>\n\n' +

    '  <div class="card fadein"><div class="card-accent"></div><div class="card-head"><span class="card-title">Activity Log</span></div>' +
    '    <div style="background:var(--bg);border-radius:0 0 12px 12px;padding:14px 20px;font-family:\'Space Mono\',monospace;font-size:11px;line-height:1.9;max-height:280px;overflow-y:auto;color:var(--text2)">' +
    (logHTML || '<span style="color:var(--dim)">No activity yet</span>') +
    '    </div></div>\n\n</div>\n\n' +

    (scanRunning ? '<script>if(!window._reloadScheduled){window._reloadScheduled=true;setTimeout(function(){window._reloadScheduled=false;loadScanResults();},6000);}</script>' : '') +
    `<script>
function toggleExpand(row){
  // Support data-expand attr (client-rendered), expanded-text class (server-rendered), or first display:none div
  var expanded=row.querySelector('[data-expand="1"]')||row.querySelector('.expanded-text');
  if(!expanded){
    var divs=row.querySelectorAll('div');
    for(var i=0;i<divs.length;i++){if(divs[i].style.display==='none'){expanded=divs[i];break;}}
  }
  if(!expanded)return;
  var hint=row.querySelector('[data-hint]');
  var isOpen=expanded.style.display!=='none';
  expanded.style.display=isOpen?'none':'block';
  if(hint)hint.textContent=isOpen?'DBL-CLICK':'COLLAPSE';
  row.style.background=isOpen?'':'rgba(0,229,255,0.03)';
}
function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function renderScanResults(data){
  var el=document.getElementById('scan-results-container');
  if(!el)return;
  if(!data||!data.results||data.results.length===0){
    el.innerHTML='<div style="text-align:center;padding:40px;color:#4a6272">No results yet -- click SCAN NOW</div>';
    return;
  }
  var sorted=data.results.slice().sort(function(a,b){return(b.score||0)-(a.score||0);});
  var html='<div style="font-size:10px;color:#4a6272;padding:8px 20px;border-bottom:1px solid #0d1f2d;letter-spacing:1px">LAST SCAN: '+(data.lastScan||'unknown')+' &nbsp;&middot;&nbsp; '+sorted.length+' TICKERS</div>';
  sorted.forEach(function(r){
    var sc=r.score||0;
    var col=sc>=75?'#39ff14':sc>=55?'#ff6b35':'#4a6272';
    var bg=sc>=75?'rgba(57,255,20,0.06)':sc>=55?'rgba(255,107,53,0.06)':'transparent';
    if(r.error){
      html+='<div style="padding:14px 18px;border-bottom:1px solid #1e2d38;display:flex;gap:16px">'+
        '<div style="width:70px;letter-spacing:2px;color:#eaf4fb">'+esc(r.ticker)+'</div>'+
        '<div style="color:#ff2d55;font-size:11px">'+esc(r.error||'error')+'</div></div>';
      return;
    }
    var pxCol=r.change&&r.change[0]==='-'?'#ff2d55':'#39ff14';
    var tgt=r.priceTarget?'Target: <strong style="color:#00e5ff">'+esc(r.priceTarget)+'</strong>'+(r.priceTargetTimeframe?' <span style="color:#4a6272">('+esc(r.priceTargetTimeframe)+')</span>':'')+(r.stopLoss?'&nbsp;&nbsp;Stop: <strong style="color:#ff2d55">'+esc(r.stopLoss)+'</strong>':'')+(r.riskReward?'&nbsp;&nbsp;R/R: <strong style="color:#ff6b35">'+esc(r.riskReward)+'</strong>':''):'';
    var short=esc(((r.priceTargetBasis||r.analysis||'').slice(0,140)))+((r.priceTargetBasis||r.analysis||'').length>140?'...':'');
    var full=esc(r.analysis||'')+(r.priceTargetBasis&&r.analysis?'<br><br>'+esc(r.priceTargetBasis):'');
    var vsc=r.signals&&r.signals.volumeAnalysis?r.signals.volumeAnalysis.score:'?';
    var tsc=r.signals&&r.signals.trendStrength?r.signals.trendStrength.score:'?';
    var osc=r.signals&&r.signals.optionsFlow?r.signals.optionsFlow.score:'?';
    var of=r.optionsFlow;
    html+='<div ondblclick="toggleExpand(this)" style="padding:14px 18px;border-bottom:1px solid #1e2d38;background:'+bg+';cursor:pointer" title="Double-click to expand">'+
      '<div style="display:flex;gap:16px;align-items:center">'+
        '<div style="width:70px;letter-spacing:2px;color:#eaf4fb;font-size:14px">'+esc(r.ticker)+'</div>'+
        '<div style="display:flex;flex-direction:column;align-items:center;min-width:52px">'+
          '<div style="font-size:22px;font-weight:bold;color:'+col+';font-family:monospace;line-height:1">'+sc+'</div>'+
          '<div style="font-size:9px;color:#4a6272;letter-spacing:1px">BULL</div>'+
        '</div>'+
        (r.bearishScore>0?'<div style="display:flex;flex-direction:column;align-items:center;min-width:44px">'+
          '<div style="font-size:18px;font-weight:bold;color:'+(r.bearishScore>=65?'#ff2d55':r.bearishScore>=40?'#ff6b35':'#4a6272')+';font-family:monospace;line-height:1">'+r.bearishScore+'</div>'+
          '<div style="font-size:9px;color:#4a6272;letter-spacing:1px">BEAR</div>'+
        '</div>':'')+
        '<div style="font-size:13px;color:#eaf4fb;font-family:monospace">'+esc(r.price||'')+' <span style="color:'+pxCol+'">'+esc(r.change||'')+'</span></div>'+
        '<div style="flex:1;font-size:11px;color:#c8dde8">Vol: '+esc(String(r.vol||'?'))+' &nbsp;|&nbsp; Trend: '+esc(String(r.trend||'?'))+'/100 &nbsp;|&nbsp; Options: '+esc(String(r.opts||'?'))+'</div>'+
        (r.shortInterest && r.shortInterest.shortPctFloat >= 10 ? ('<div style="font-size:10px;font-weight:700;padding:2px 8px;border-radius:4px;background:'+(r.shortInterest.squeezeScore>=50?'rgba(255,45,85,0.15)':'rgba(255,107,53,0.10)')+';color:'+(r.shortInterest.squeezeScore>=50?'#ff2d55':'#ff6b35')+';letter-spacing:1px;white-space:nowrap">&#9650; SHORT '+r.shortInterest.shortPctFloat+'%'+(r.shortInterest.squeezeScore>=50?' SQUEEZE':'')+(r.shortInterest.shortRatio?' '+r.shortInterest.shortRatio+'d':'')+'</div>') : '')+
        (r.earnings ? '<div style="font-size:10px;font-weight:700;padding:2px 8px;border-radius:4px;background:'+(r.earnings.dte<=7?'rgba(255,45,85,0.15)':'rgba(255,107,53,0.12)')+';color:'+(r.earnings.dte<=7?'#ff2d55':'#ff6b35')+';letter-spacing:1px;white-space:nowrap">&#9888; EARN '+r.earnings.dte+'d'+(r.earnings.impliedMove?' ±'+r.earnings.impliedMove+'%':'')+'</div>' : '')+
        '<div style="font-size:10px;color:#4a6272;letter-spacing:1px">DBL-CLICK</div>'+
      '</div>'+
      (tgt?'<div style="margin-top:6px;font-size:11px;padding-left:138px">'+tgt+'</div>':'')+
      '<div style="margin-top:4px;font-size:11px;color:#4a6272;line-height:1.6;padding-left:138px">'+short+'</div>'+
      '<div data-expand="1" style="display:none;margin-top:10px;padding:12px 14px;background:rgba(0,229,255,0.04);border-left:2px solid #00e5ff;font-size:12px;color:#c8dde8;line-height:1.8">'+
        '<div style="font-size:10px;letter-spacing:2px;color:#00e5ff;margin-bottom:8px">FULL ANALYSIS</div>'+
        full+
        '<div style="margin-top:12px;font-size:10px;letter-spacing:2px;color:#4a6272">SIGNAL BREAKDOWN</div>'+
        '<div style="margin-top:6px;font-size:11px;line-height:2">'+
          'Volume: <strong style="color:#eaf4fb">'+esc(String(r.vol||'?'))+'</strong> Score: <strong style="color:'+col+'">'+vsc+'/100</strong><br>'+
          (of?'C/P Vol: <strong style="color:'+(of.pcVolRatio>=1.2?'#39ff14':of.pcVolRatio<=0.8?'#ff2d55':'#c8dde8')+'">'+of.pcVolRatio+'x</strong> &nbsp; C/P OI: <strong style="color:'+(of.pcOIRatio>=1.2?'#39ff14':of.pcOIRatio<=0.8?'#ff2d55':'#c8dde8')+'">'+of.pcOIRatio+'x</strong> &nbsp; Call $%: <strong style="color:'+(of.premiumBias>=55?'#39ff14':of.premiumBias<=45?'#ff2d55':'#c8dde8')+'">'+of.premiumBias+'%</strong><br>':'')+
          'Trend: <strong style="color:#eaf4fb">'+esc(String(r.trend||'?'))+'/100</strong> Score: <strong style="color:'+col+'">'+tsc+'/100</strong><br>'+
          (of&&of.unusualCallStrikes&&of.unusualCallStrikes.length?'<span style="color:#39ff14;font-size:10px;font-weight:600">UNUSUAL CALLS: </span>'+of.unusualCallStrikes.map(function(s){return '$'+s.strike+' '+s.ratio+'x OI';}).join(' | ')+'<br>':'')+
          (of&&of.unusualPutStrikes&&of.unusualPutStrikes.length?'<span style="color:#ff2d55;font-size:10px;font-weight:600">UNUSUAL PUTS: </span>'+of.unusualPutStrikes.map(function(s){return '$'+s.strike+' '+s.ratio+'x OI';}).join(' | ')+'<br>':'')+
          'Options: <strong style="color:#eaf4fb">'+esc(String(r.opts||'?'))+'</strong> Score: <strong style="color:'+col+'">'+osc+'/100</strong>'+
        '</div>'+
        (r.shortInterest?
          '<div style="margin-top:14px;padding:10px 12px;background:rgba(255,45,85,0.04);border-left:2px solid '+(r.shortInterest.squeezeScore>=50?'#ff2d55':'#ff6b35')+'">'+'<div style="font-size:10px;letter-spacing:2px;color:'+(r.shortInterest.squeezeScore>=50?'#ff2d55':'#ff6b35')+';margin-bottom:6px">SHORT INTEREST'+(r.shortInterest.squeezeScore>=50?' &#9650; SQUEEZE WATCH':'')+'</div>'+'<div style="font-size:11px;color:#c8dde8;line-height:2">'+'Short % Float: <strong style="color:'+(r.shortInterest.shortPctFloat>=20?'#ff2d55':'#ff6b35')+'">'+(r.shortInterest.shortPctFloat!==null?r.shortInterest.shortPctFloat+'%':'--')+'</strong>'+'&nbsp;&nbsp; Days to Cover: <strong style="color:'+(r.shortInterest.shortRatio>=7?'#ff2d55':'#c8dde8')+'">'+(r.shortInterest.shortRatio!==null?r.shortInterest.shortRatio+'d':'--')+'</strong>'+'&nbsp;&nbsp; Squeeze: <strong style="color:'+(r.shortInterest.squeezeScore>=50?'#ff2d55':'#c8dde8')+'">'+r.shortInterest.squeezeScore+'/100 ('+r.shortInterest.squeezeLabel+')</strong>'+(r.shortInterest.shortDate?'<br><span style="color:#4a6272;font-size:10px">Data as of '+esc(r.shortInterest.shortDate)+'</span>':'')+'</div></div>'
        :'')+
        (r.earnings?
          '<div style="margin-top:14px;padding:10px 12px;background:rgba(255,165,0,0.06);border-left:2px solid #ff6b35">'+
            '<div style="font-size:10px;letter-spacing:2px;color:#ff6b35;margin-bottom:6px">&#9888; EARNINGS IN '+r.earnings.dte+' DAYS &mdash; '+r.earnings.date+(r.earnings.time?' ('+esc(r.earnings.time)+')':'')+
            (r.earnings.impliedMove ? ' &mdash; Implied Move: <strong style="color:#ff6b35">&#177;'+r.earnings.impliedMove+'%</strong>' : '')+'</div>'+
            (r.earningsAnalysis?
              '<div style="font-size:11px;color:#c8dde8;line-height:1.7">'+
                (r.earningsAnalysis.optionsSetup?'<strong style="color:#eaf4fb">Options Setup:</strong> '+esc(r.earningsAnalysis.optionsSetup)+'<br>':'') +
                (r.earningsAnalysis.earningsRisk?'<strong style="color:#ff6b35">Risk:</strong> '+esc(r.earningsAnalysis.earningsRisk)+'<br>':'') +
                (r.earningsAnalysis.tradeApproach?'<strong style="color:#00e5ff">Approach:</strong> '+esc(r.earningsAnalysis.tradeApproach):'') +
              '</div>'
            :'<div style="font-size:11px;color:#4a6272">Earnings analysis pending next scan</div>')+
          '</div>'
        :'')+
        (r.bearishSetup?
          '<div style="margin-top:14px;padding:10px 12px;background:rgba(255,45,85,0.06);border-left:2px solid #ff2d55">'+
            '<div style="font-size:10px;letter-spacing:2px;color:#ff2d55;margin-bottom:6px">BEARISH SETUP &mdash; Bear Score: '+r.bearishScore+'</div>'+
            '<div style="font-size:11px;color:#c8dde8;line-height:1.7">'+esc(r.bearishSetup.analysis||'')+'</div>'+
            '<div style="margin-top:8px;font-size:11px;line-height:2">'+
              'Put Target: <strong style="color:#ff2d55">'+esc(r.bearishSetup.putTarget||'--')+'</strong>'+
              (r.bearishSetup.putStop?' &nbsp;&nbsp;Stop: <strong style="color:#ff6b35">'+esc(r.bearishSetup.putStop)+'</strong>':'')+
              (r.bearishSetup.putRiskReward?' &nbsp;&nbsp;R/R: <strong style="color:#ff6b35">'+esc(r.bearishSetup.putRiskReward)+'</strong>':'')+
              (r.bearishSetup.putTargetBasis?'<br><span style="color:#4a6272">'+esc(r.bearishSetup.putTargetBasis)+'</span>':'')+
            '</div>'+
          '</div>'
        :'')+
      '</div>'+
    '</div>';
  });
  el.innerHTML=html;
}
function loadScanResults(){
  fetch('/api/results',{cache:'no-store'}).then(function(r){return r.json();}).then(function(d){
    renderScanResults(d);
  }).catch(function(e){
    var el=document.getElementById('scan-results-container');
    if(el)el.innerHTML='<div style="padding:20px;color:#ff2d55">Failed to load results: '+e.message+'</div>';
  });
}
function setMsg(txt){var el=document.getElementById('scan-msg');if(el)el.textContent=txt;}
function triggerScan(btn){
  // Disable ALL scan buttons to prevent double-trigger
  document.querySelectorAll('[onclick*="triggerScan"]').forEach(function(b){b.disabled=true;b.textContent='Starting...';});
  setMsg('Starting...');
  fetch('/api/scan',{method:'POST',cache:'no-store'}).then(r=>r.json()).then(function(d){
    document.querySelectorAll('[onclick*="triggerScan"]').forEach(function(b){b.textContent='Scanning...';});
    setMsg(d.message||'Scanning...');
    var polls=0;
    var lastScanCount=null;
    var lastResultCount=0;
    var poll=setInterval(function(){
      polls++;
      // Poll status + results together so cards appear as each ticker completes
      Promise.all([
        fetch('/api/status',{cache:'no-store'}).then(function(r){return r.json();}),
        fetch('/api/results',{cache:'no-store'}).then(function(r){return r.json();})
      ]).then(function(arr){
        var s=arr[0], d=arr[1];
        var resultCount=(d.results||[]).length;
        var t='Scanning... '+resultCount+'/'+((s.watchlistLength)||21)+' ('+Math.round(polls*3)+'s)';
        document.querySelectorAll('[onclick*="triggerScan"]').forEach(function(b){b.textContent=t;});
        setMsg(t);
        // Re-render whenever new tickers arrive
        if(resultCount>lastResultCount){
          lastResultCount=resultCount;
          renderScanResults(d);
        }
        if(lastScanCount===null) lastScanCount=s.scanCount;
        var done=!s.scanRunning&&(s.scanCount!==lastScanCount||polls>5);
        if(done||polls>240){
          clearInterval(poll);
          document.querySelectorAll('[onclick*="triggerScan"]').forEach(function(b){b.disabled=false;b.textContent='&#9654; SCAN NOW';});
          setMsg('Scan complete -- '+new Date().toLocaleTimeString());
          loadScanResults();
          setTimeout(function(){triggerGenerateSummary&&triggerGenerateSummary(null);},1000);
        }
      }).catch(function(){
        if(polls>240){clearInterval(poll);document.querySelectorAll('[onclick*="triggerScan"]').forEach(function(b){b.disabled=false;b.textContent='&#9654; SCAN NOW';});loadScanResults();}
      });
    },3000);
  }).catch(function(){
    document.querySelectorAll('[onclick*="triggerScan"]').forEach(function(b){b.disabled=false;b.textContent='&#9654; SCAN NOW';});
    setMsg('Error starting scan');
  });
}
function addTicker(){
  var inp=document.getElementById('new-ticker');
  var val=inp.value.trim().toUpperCase().replace(/[^A-Z.]/g,'');
  if(!val)return;
  fetch('/api/watchlist/add',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticker:val})}).then(()=>{inp.value='';location.reload();});
}
function removeTicker(t){fetch('/api/watchlist/remove',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticker:t})}).then(()=>location.reload());}
function clearAll(){if(!confirm('Clear all tickers?'))return;fetch('/api/watchlist/clear',{method:'POST'}).then(()=>location.reload());}
function renderMarketHealth(mhData){
  var el=document.getElementById('mh-container');
  if(!el)return;
  function doRender(mh){
    try{
      if(!mh||mh.loading){el.innerHTML='<p style="color:#4a6272">No data yet - click REFRESH</p>';return;}
      var ind=mh.indicators||{};
      var notes=mh.indicatorNotes||{};
      function sc(s){return s==='good'||s==='bottom'?'#39ff14':s==='danger'?'#ff2d55':s==='caution'?'#ff6b35':'#c8dde8';}
      function fv(v){var n=parseFloat(v);return isNaN(n)?'--':n.toFixed(2);}
      function fc(c){if(c==null||c==='')return'';var n=parseFloat(c);return(n>=0?'+':'')+n.toFixed(2)+'%';}
      var defs=[
        ['VIX','VIX (spot)',ind.vix?fv(ind.vix.price):'--',ind.vix?fc(ind.vix.change):'',ind.vix?(ind.vix.signal||'')+(ind.vix.source?' ('+ind.vix.source+')':''):'',ind.vix?ind.vix.status:'neutral'],
        ['SPY','SPY',ind.spy?'$'+fv(ind.spy.price):'--',ind.spy?fc(ind.spy.change):'',ind.spy?ind.spy.signal:'',ind.spy?ind.spy.status:'neutral'],
        ['RSI','SPY RSI',ind.rsi?String(ind.rsi.value):'--','',ind.rsi?ind.rsi.signal:'',ind.rsi?ind.rsi.status:'neutral'],
        ['QQQ','QQQ',ind.qqq?'$'+fv(ind.qqq.price):'--',ind.qqq?fc(ind.qqq.change):'','','neutral'],
        ['IWM','IWM',ind.iwm?'$'+fv(ind.iwm.price):'--',ind.iwm?fc(ind.iwm.change):'',ind.iwm?ind.iwm.signal:'',ind.iwm?ind.iwm.status:'neutral'],
        ['HYG','Credit HYG/JNK',ind.hyg?'$'+fv(ind.hyg.price):'--',ind.hyg?fc(ind.hyg.change):'',ind.hyg?ind.hyg.signal:'',ind.hyg?ind.hyg.status:'neutral'],
        ['OAS','HY OAS',ind.oas?Math.round(ind.oas.spread)+'bps':'--',ind.oas&&ind.oas.change?(ind.oas.change>=0?'+':'')+ind.oas.change.toFixed(1)+'bps':'',ind.oas?ind.oas.signal+' '+ind.oas.date:'unavailable',ind.oas?ind.oas.status:'neutral'],
        ['TLT','TLT Bonds',ind.tlt?'$'+fv(ind.tlt.price):'--',ind.tlt?fc(ind.tlt.change):'',ind.tlt?ind.tlt.signal:'',ind.tlt?ind.tlt.status:'neutral'],
        ['LQDIEF','LQD vs IEF',ind.lqdief?(ind.lqdief.diff>=0?'+':'')+ind.lqdief.diff.toFixed(2)+'%':'--','',ind.lqdief?ind.lqdief.signal:'unavailable',ind.lqdief?ind.lqdief.status:'neutral'],
        ['HYGIEI','HYG vs IEI',ind.hygiei?(ind.hygiei.diff>=0?'+':'')+ind.hygiei.diff.toFixed(2)+'%':'--','',ind.hygiei?ind.hygiei.signal:'unavailable',ind.hygiei?ind.hygiei.status:'neutral'],
        ['VIXTERM','VIX Term Structure',ind.vixterm?'VIXY '+ind.vixterm.vixy.toFixed(2)+' / VIXM '+ind.vixterm.vixm.toFixed(2):'--',ind.vixterm&&ind.vixterm.spread!=null?(ind.vixterm.spread>=0?'+':'')+ind.vixterm.spread.toFixed(2):'',ind.vixterm?ind.vixterm.signal:'unavailable',ind.vixterm?ind.vixterm.status:'neutral'],
        ['MOVE','MOVE Index',ind.move?ind.move.price.toFixed(1):'--',ind.move&&ind.move.change!=null?fc(ind.move.change):'',ind.move?ind.move.signal:'unavailable',ind.move?ind.move.status:'neutral'],
        ['DXY','DXY Dollar',ind.dxy?fv(ind.dxy.price):'--',ind.dxy&&ind.dxy.change!=null?fc(ind.dxy.change):(ind.dxy?'(FRED daily)':'--'),ind.dxy?(ind.dxy.signal+(ind.dxy.date?' ('+ind.dxy.date+')'  :'')):'unavailable',ind.dxy?ind.dxy.status:'neutral'],
        ['PCLIVE','Put/Call Ratio',ind.pcLive&&ind.pcLive.ratio!=null?String(ind.pcLive.ratio):'--','',ind.pcLive&&ind.pcLive.ratio!=null?(ind.pcLive.signal+(ind.pcLive.stale?' — last known':'')+(ind.pcLive.callVol?' | C:'+Number(ind.pcLive.callVol).toLocaleString()+' P:'+Number(ind.pcLive.putVol).toLocaleString():'')):'awaiting market open',ind.pcLive&&ind.pcLive.ratio!=null?ind.pcLive.status:'neutral'],
        ['SKEW','SKEW',ind.skew?String(ind.skew.value):'--',ind.skew&&ind.skew.change?(ind.skew.change>=0?'+':'')+ind.skew.change.toFixed(1):'',ind.skew?ind.skew.signal:'unavailable',ind.skew?ind.skew.status:'neutral'],
        ['YC','Yield 10Y-2Y',ind.yc?ind.yc.spread.toFixed(2)+'%':'--',ind.yc&&ind.yc.change?(ind.yc.change>=0?'+':'')+ind.yc.change.toFixed(3)+'%':'',ind.yc?ind.yc.signal:'unavailable',ind.yc?ind.yc.status:'neutral'],
      ];
      var gw=Math.max(2,Math.min(100,mh.regimeScore||50));
      var gc=mh.regimeScore>=60?'var(--green)':mh.regimeScore>=40?'var(--orange)':'var(--red)';
      var html='<div style="padding:20px 24px;border-bottom:1px solid var(--border)">';
      html+='<div style="display:flex;align-items:center;gap:20px;flex-wrap:wrap">';
      html+='<div><div style="font-size:10px;font-weight:600;letter-spacing:2px;color:var(--dim);margin-bottom:4px">MARKET REGIME</div>';
      html+='<div style="font-family:monospace;font-size:30px;font-weight:700;color:'+(mh.regimeColor||'var(--text)')+'">'+mh.regimeLabel+'</div></div>';
      html+='<div style="flex:1;min-width:200px">';
      html+='<div style="display:flex;justify-content:space-between;font-size:10px;color:var(--dim);margin-bottom:6px"><span>RISK OFF</span><span>NEUTRAL</span><span>RISK ON</span></div>';
      html+='<div style="height:6px;background:var(--bg3);border-radius:3px;overflow:hidden"><div style="height:100%;width:'+gw+'%;background:'+gc+';border-radius:3px;transition:width .5s"></div></div>';
      html+='<div style="font-size:11px;color:var(--dim);margin-top:5px">'+mh.regimeScore+'/100 &mdash; '+mh.ts+'</div></div></div>';
      if(mh.bottomAlert)html+='<div style="margin-top:12px;padding:10px 14px;background:rgba(255,119,48,.08);border:1px solid rgba(255,119,48,.3);border-radius:8px;font-size:12px;color:var(--orange)">&#9888; '+mh.bottomAlert+'</div>';
      html+='</div>';
      if(mh.regimeFactors&&mh.regimeFactors.length){
        html+='<div style="padding:10px 24px;display:flex;flex-wrap:wrap;gap:6px;border-bottom:1px solid var(--border)">';
        mh.regimeFactors.forEach(function(f){var neg=f.indexOf('-')>0;html+='<span style="font-size:10px;font-weight:600;padding:3px 8px;border-radius:4px;border:1px solid '+(neg?'rgba(255,51,85,.3)':'rgba(0,240,118,.3)')+';color:'+(neg?'var(--red)':'var(--green)')+';background:'+(neg?'rgba(255,51,85,.06)':'rgba(0,240,118,.06)')+'">'+f+'</span>';});
        html+='</div>';
      }
      defs.forEach(function(d){
        var k=d[0],label=d[1],val=d[2],chg=d[3],sig=d[4],st=d[5];
        var stc=sc(st);
        var cc=chg&&chg[0]==='-'?'var(--red)':chg&&chg[0]==='+'?'var(--green)':'var(--text2)';
        html+='<div style="border-bottom:1px solid var(--border);padding:10px 24px">';
        html+='<div style="display:flex;align-items:center;gap:0;flex-wrap:wrap">';
        html+='<span style="font-size:11px;font-weight:600;color:var(--dim);width:130px;flex-shrink:0">'+label+'</span>';
        html+='<span style="font-family:Space Mono,monospace;font-size:14px;font-weight:700;color:var(--text);width:90px;flex-shrink:0">'+val+'</span>';
        html+='<span style="font-family:Space Mono,monospace;font-size:12px;color:'+cc+';width:80px;flex-shrink:0">'+chg+'</span>';
        html+='<span style="font-size:12px;color:'+stc+';font-weight:500;flex:1">'+sig+'</span>';
        html+='</div>';
        if(notes[k])html+='<div style="font-size:11px;color:var(--text2);padding:3px 0 0 130px;font-style:italic;line-height:1.5">'+notes[k]+'</div>';
        html+='</div>';
      });
      if(mh.recap){
        var staleWarn='';
        if(mh.fetchedAt && (Date.now()-mh.fetchedAt)>35*60*1000){
          staleWarn='<div style="font-size:11px;color:#ff6b35;margin-bottom:8px">⚠ DATA MAY BE STALE -- last updated '+new Date(mh.fetchedAt).toLocaleTimeString()+'</div>';
        }
        html+='<div style="padding:16px 24px;border-top:1px solid var(--border);font-size:13px;color:var(--text);line-height:1.8"><div style="font-size:10px;font-weight:600;letter-spacing:2px;color:var(--cyan);margin-bottom:8px">AI RECAP</div>'+staleWarn+mh.recap+'</div>';
      }
      el.innerHTML=html;
    }catch(err){el.innerHTML='<div style="padding:20px;color:#ff2d55">Render error: '+err.message+'</div>';}
  }
  if(mhData){doRender(mhData);}else{fetch('/api/market-health').then(function(r){return r.json();}).then(doRender).catch(function(e){el.innerHTML='<div style="padding:20px;color:#ff2d55">Fetch failed: '+e.message+'</div>';});}
}
function startMHPoll(){
  var el=document.getElementById('mh-container');
  if(!el){setTimeout(startMHPoll,500);return;}
  function poll(){
    fetch('/api/market-health?t='+Date.now(),{cache:'no-store'})
    .then(function(r){return r.text();})
    .then(function(txt){
      try{
        var d=JSON.parse(txt);
        if(!d||d.loading){el.innerHTML='<div style="padding:20px;color:#4a6272">Loading market data...</div>';setTimeout(poll,3000);}
        else{renderMarketHealth(d);}
      }catch(pe){el.innerHTML='<div style="padding:20px;color:#ff2d55">Parse error: '+pe.message+'<br>Raw: '+txt.slice(0,300)+'</div>';}
    })
    .catch(function(fe){el.innerHTML='<div style="padding:20px;color:#ff2d55">Fetch error: '+fe.message+'</div>';setTimeout(poll,5000);});
  }
  poll();
}
function renderTactical(d) {
  var el = document.getElementById('tactical-container');
  if (!el) return;
  if (!d || d.loading) {
    el.innerHTML = '<div style="padding:28px;text-align:center;color:var(--dim)">' +
      '<div style="font-size:13px;margin-bottom:8px">Fear/Greed scan not yet run</div>' +
      '<div style="font-size:11px">Auto-runs at 3:30pm ET &mdash; or click <strong style="color:var(--cyan)">Run Now</strong> above to trigger manually</div>' +
    '</div>';
    return;
  }

  // ── Gauge ──────────────────────────────────────────────────────────────────
  var sc  = d.compositeScore || 50;
  var col = d.compositeColor || '#c8dde8';
  // Gauge position: score 0=left, 100=right
  var pct = Math.max(2, Math.min(98, sc));
  var gaugeHTML =
    '<div style="padding:20px 24px 8px">' +
      '<div style="display:flex;justify-content:space-between;font-size:10px;color:var(--dim);margin-bottom:6px;letter-spacing:1px">' +
        '<span>EXTREME FEAR</span><span>FEAR</span><span>NEUTRAL</span><span>GREED</span><span>EXTREME GREED</span>' +
      '</div>' +
      '<div style="position:relative;height:20px;border-radius:10px;background:linear-gradient(to right,#ff2d55,#ff6b35,#ffd166,#06d6a0,#39ff14);margin-bottom:10px">' +
        '<div style="position:absolute;top:-6px;left:calc(' + pct + '% - 8px);width:0;height:0;border-left:8px solid transparent;border-right:8px solid transparent;border-bottom:16px solid #eaf4fb;filter:drop-shadow(0 1px 3px rgba(0,0,0,.5))"></div>' +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:16px">' +
        '<div style="font-family:monospace;font-size:48px;font-weight:700;color:' + col + ';line-height:1">' + sc + '</div>' +
        '<div>' +
          '<div style="font-size:20px;font-weight:700;color:' + col + '">' + (d.compositeLabel || '') + '</div>' +
          '<div style="font-size:11px;color:var(--dim);margin-top:2px">' + (d.ts || '') + '</div>' +
        '</div>' +
        (d.tacticalSignal ? '<div style="margin-left:auto;padding:8px 16px;background:rgba(0,0,0,.3);border:1px solid ' + (d.tacticalColor || '#fff') + ';border-radius:6px;font-size:12px;font-weight:700;color:' + (d.tacticalColor || '#fff') + ';letter-spacing:1px">' + d.tacticalSignal + '</div>' : '') +
      '</div>' +
    '</div>';

  // ── Component breakdown ────────────────────────────────────────────────────
  var compsHTML = '<div style="padding:0 24px 8px;display:flex;flex-wrap:wrap;gap:8px">';
  (d.components || []).forEach(function(comp) {
    var cc = comp.score <= 25 ? '#ff2d55' : comp.score <= 42 ? '#ff6b35' : comp.score <= 58 ? '#c8dde8' : comp.score <= 75 ? '#ffd166' : '#39ff14';
    compsHTML +=
      '<div style="flex:1;min-width:180px;padding:10px 12px;background:var(--bg3);border-radius:6px;border-left:3px solid ' + cc + '">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">' +
          '<div style="font-size:10px;font-weight:600;letter-spacing:1px;color:var(--dim)">' + comp.name.toUpperCase() + '</div>' +
          '<div style="font-size:9px;color:var(--dim);opacity:0.6">' + (comp.weight ? comp.weight + 'x' : '1x') + '</div>' +
        '</div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center">' +
          '<div style="font-size:22px;font-weight:700;color:' + cc + ';font-family:monospace">' + comp.score + '</div>' +
          '<div style="text-align:right">' +
            '<div style="font-size:12px;font-weight:600;color:' + cc + '">' + comp.label + '</div>' +
            '<div style="font-size:10px;color:var(--dim)">' + (comp.note || '') + '</div>' +
          '</div>' +
        '</div>' +
      '</div>';
  });
  compsHTML += '</div>';

  // ── AI Summary ─────────────────────────────────────────────────────────────
  var aiHTML = '';
  if (d.aiSummary) {
    aiHTML = '<div style="padding:14px 24px;border-top:1px solid var(--border)">' +
      '<div style="font-size:10px;font-weight:600;letter-spacing:2px;color:var(--cyan);margin-bottom:8px">AI TACTICAL SUMMARY</div>' +
      '<div style="font-size:13px;color:var(--text);line-height:1.8">' + d.aiSummary + '</div>' +
    '</div>';
  }

  el.innerHTML = gaugeHTML + compsHTML + aiHTML;
}

function loadTactical() {
  fetch('/api/tactical', { cache: 'no-store' }).then(function(r) { return r.json(); }).then(renderTactical).catch(function() {});
}

function renderMorningCap(d) {
  var el = document.getElementById('morning-cap-container');
  if (!el) return;
  if (!d || d.loading) {
    el.innerHTML = '<div style="padding:12px 0;font-size:11px;color:var(--dim)">No data yet &mdash; click Run Now or wait for 8:30am MST auto-run</div>';
    return;
  }
  var sig = d.signal;
  var col = sig ? (d.strength === 3 ? '#39ff14' : '#ff6b35') : '#4a6272';
  var label = sig ? (d.strength === 3 ? '&#9650; HIGH CONVICTION CAPITULATION' : '&#9650; CAPITULATION SIGNAL') : '&#9632; NO SIGNAL';
  var html =
    '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:8px">' +
      '<div style="font-size:13px;font-weight:700;color:' + col + ';letter-spacing:1px">' + label + '</div>' +
      '<div style="font-size:10px;color:var(--dim)">' + (d.ts || '') + '</div>' +
      '<div style="font-size:10px;color:var(--dim);margin-left:auto">' + (d.strength || 0) + '/3 signals</div>' +
    '</div>' +
    '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:8px">' +
      // VIX term tile
      '<div style="flex:1;min-width:140px;padding:8px 10px;background:var(--bg3);border-radius:6px;border-left:3px solid ' + (d.termSpread > 5 ? '#ff2d55' : d.termSpread > 0 ? '#ff6b35' : '#4a6272') + '">' +
        '<div style="font-size:9px;letter-spacing:1px;color:var(--dim);margin-bottom:3px">VIX TERM STRUCTURE</div>' +
        '<div style="font-size:16px;font-weight:700;color:' + (d.termSpread > 5 ? '#ff2d55' : '#c8dde8') + ';font-family:monospace">' + (d.termSpread != null ? (d.termSpread >= 0 ? '+' : '') + parseFloat(d.termSpread).toFixed(2) : '--') + '</div>' +
        '<div style="font-size:10px;color:var(--dim)">' + (d.termSpread > 10 ? 'Extreme backwardation' : d.termSpread > 5 ? 'Backwardation' : d.termSpread > 0 ? 'Mild backwardation' : 'Contango') + '</div>' +
      '</div>' +
      // P/C tile
      '<div style="flex:1;min-width:140px;padding:8px 10px;background:var(--bg3);border-radius:6px;border-left:3px solid ' + (d.pcVal > (d.isBlended ? 0.70 : 1.25) ? '#ff2d55' : '#4a6272') + '">' +
        '<div style="font-size:9px;letter-spacing:1px;color:var(--dim);margin-bottom:3px">PUT/CALL RATIO</div>' +
        '<div style="font-size:16px;font-weight:700;color:' + (d.pcVal > (d.isBlended ? 0.70 : 1.25) ? '#ff2d55' : '#c8dde8') + ';font-family:monospace">' + (d.pcVal != null ? parseFloat(d.pcVal).toFixed(2) : '--') + '</div>' +
        '<div style="font-size:10px;color:var(--dim)">' + (d.isBlended ? 'Blended PCE-equiv' : d.pcStale ? 'Last known' : d.pcVal != null ? 'SPY-only' : 'No data yet') + '</div>' +
      '</div>' +
      // RSI tile
      '<div style="flex:1;min-width:140px;padding:8px 10px;background:var(--bg3);border-radius:6px;border-left:3px solid ' + (d.rsi < 38 ? '#ff6b35' : '#4a6272') + '">' +
        '<div style="font-size:9px;letter-spacing:1px;color:var(--dim);margin-bottom:3px">SPY RSI</div>' +
        '<div style="font-size:16px;font-weight:700;color:' + (d.rsi < 38 ? '#ff6b35' : '#c8dde8') + ';font-family:monospace">' + (d.rsi != null ? parseFloat(d.rsi).toFixed(1) : '--') + '</div>' +
        '<div style="font-size:10px;color:var(--dim)">' + (d.rsi < 30 ? 'Extreme oversold' : d.rsi < 38 ? 'Oversold' : 'Neutral') + '</div>' +
      '</div>' +
    '</div>' +
    (d.aiSummary ?
      '<div style="padding:10px 12px;background:rgba(0,229,255,0.04);border-left:2px solid var(--cyan);border-radius:0 4px 4px 0;font-size:12px;color:var(--text);line-height:1.7">' +
        '<div style="font-size:9px;letter-spacing:2px;color:var(--cyan);margin-bottom:5px">AI REVERSAL ASSESSMENT</div>' +
        d.aiSummary +
      '</div>'
    : '<div style="font-size:11px;color:var(--dim);font-style:italic">AI summary will appear after scan runs</div>');
  el.innerHTML = html;
}

function loadMorningCap() {
  fetch('/api/morning-cap', { cache: 'no-store' }).then(function(r) { return r.json(); }).then(renderMorningCap).catch(function() {});
}

function loadBacktest() {
  fetch('/api/backtest', { cache: 'no-store' }).then(function(r) { return r.json(); }).then(function(d) {
    var el = document.getElementById('backtest-container');
    if (!el) return;
    if (!d || d.totalDays === 0) {
      el.innerHTML = '<span style="color:var(--dim);font-size:11px">No completed days yet &mdash; data builds automatically after 4pm MST each day</span>';
      return;
    }
    // Summary stats
    var sigRate = d.signalHitRate !== null ? d.signalHitRate + '%' : '--';
    var noSigRate = d.noSignalHitRate !== null ? d.noSignalHitRate + '%' : '--';
    var sigCol = d.signalHitRate >= 65 ? '#39ff14' : d.signalHitRate >= 50 ? '#ff6b35' : '#ff2d55';
    var html =
      '<div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:12px">' +
        '<div style="padding:10px 16px;background:var(--bg3);border-radius:6px;border-left:3px solid ' + sigCol + ';min-width:140px">' +
          '<div style="font-size:10px;color:var(--dim);letter-spacing:1px;margin-bottom:4px">SIGNAL DAYS</div>' +
          '<div style="font-size:28px;font-weight:700;color:' + sigCol + ';font-family:monospace;line-height:1">' + sigRate + '</div>' +
          '<div style="font-size:10px;color:var(--dim);margin-top:2px">SPY bounce rate (' + d.signalDays + ' days)</div>' +
        '</div>' +
        '<div style="padding:10px 16px;background:var(--bg3);border-radius:6px;border-left:3px solid #4a6272;min-width:140px">' +
          '<div style="font-size:10px;color:var(--dim);letter-spacing:1px;margin-bottom:4px">NO-SIGNAL DAYS</div>' +
          '<div style="font-size:28px;font-weight:700;color:#c8dde8;font-family:monospace;line-height:1">' + noSigRate + '</div>' +
          '<div style="font-size:10px;color:var(--dim);margin-top:2px">SPY bounce rate (' + d.noSignalDays + ' days)</div>' +
        '</div>' +
        '<div style="padding:10px 16px;background:var(--bg3);border-radius:6px;border-left:3px solid #4a6272;min-width:140px">' +
          '<div style="font-size:10px;color:var(--dim);letter-spacing:1px;margin-bottom:4px">TOTAL LOGGED</div>' +
          '<div style="font-size:28px;font-weight:700;color:#c8dde8;font-family:monospace;line-height:1">' + d.totalDays + '</div>' +
          '<div style="font-size:10px;color:var(--dim);margin-top:2px">trading days</div>' +
        '</div>' +
      '</div>';
    // Log table
    if (d.log && d.log.length) {
      html += '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:11px;font-family:monospace">' +
        '<tr style="color:var(--dim);font-size:10px;letter-spacing:1px">' +
        '<td style="padding:4px 8px">DATE</td><td>SIG</td><td>STR</td>' +
        '<td>VIXY</td><td>VIXM</td><td>SPREAD</td><td>P/C</td><td>RSI</td>' +
        '<td>SPY CLOSE</td><td>SPY CHG</td><td>BOUNCED</td></tr>';
      d.log.slice(0, 30).forEach(function(e) {
        var bc = e.spyBounced === true ? '#39ff14' : e.spyBounced === false ? '#ff2d55' : '#4a6272';
        var sc = e.signal ? '#39ff14' : '#4a6272';
        html += '<tr style="border-top:1px solid #0d1f2d">' +
          '<td style="padding:4px 8px;color:#c8dde8">' + e.date + '</td>' +
          '<td style="color:' + sc + ';font-weight:700">' + (e.signal ? 'YES' : 'no') + '</td>' +
          '<td style="color:#c8dde8">' + (e.strength || 0) + '/3</td>' +
          '<td>' + (e.vixy || '--') + '</td>' +
          '<td>' + (e.vixm || '--') + '</td>' +
          '<td style="color:' + (e.termSpread > 5 ? '#ff2d55' : '#c8dde8') + '">' + (e.termSpread != null ? (e.termSpread >= 0 ? '+' : '') + parseFloat(e.termSpread).toFixed(2) : '--') + '</td>' +
          '<td>' + (e.pcVal || '--') + '</td>' +
          '<td style="color:' + (e.rsi < 38 ? '#ff6b35' : '#c8dde8') + '">' + (e.rsi || '--') + '</td>' +
          '<td style="color:#c8dde8">$' + (e.spyClose || '--') + '</td>' +
          '<td style="color:' + bc + '">' + (e.spyChgPct != null ? (e.spyChgPct >= 0 ? '+' : '') + e.spyChgPct + '%' : '--') + '</td>' +
          '<td style="color:' + bc + ';font-weight:700">' + (e.spyBounced === true ? '✓' : e.spyBounced === false ? '✗' : '—') + '</td>' +
        '</tr>';
      });
      html += '</table></div>';
    }
    el.innerHTML = html;
  }).catch(function() {});
}

function runMorningCapNow(btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Running...'; }
  fetch('/api/morning-cap-run', { method: 'POST' }).then(function() {
    setTimeout(function() {
      loadMorningCap();
      if (btn) { btn.disabled = false; btn.textContent = '&#9654; Run Now'; }
    }, 8000);
  }).catch(function() { if (btn) { btn.disabled = false; btn.textContent = '&#9654; Run Now'; } });
}

function runTacticalNow(btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Running...'; }
  fetch('/api/tactical-run', { method: 'POST' }).then(function() {
    var secs = 25;
    var iv = setInterval(function() {
      secs--;
      if (btn) btn.textContent = secs > 0 ? 'Running... ' + secs + 's' : 'Loading...';
      if (secs <= 0) {
        clearInterval(iv);
        loadTactical();
        if (btn) { btn.disabled = false; btn.textContent = '&#9654; Run Now'; }
      }
    }, 1000);
  }).catch(function() { if (btn) { btn.disabled = false; btn.textContent = '&#9654; Run Now'; } });
}


// ── OPTIONS FLOW SEARCH ─────────────────────────────────────────────────────
var _ofLastSym = '';
function ofGetSym(){var el=document.getElementById('of-sym')||document.querySelector('[name="of-sym"]');var v=el?el.value:'';console.log('ofGetSym:',el,'value:',v);return(v||''). trim().toUpperCase();}
function ofGetExp(){
  var custom=(document.getElementById('of-custom-exp')||{}).value||'';
  if(custom.match(/^\d{4}-\d{2}-\d{2}$/)) return custom;
  var sel=document.getElementById('of-exp');
  return sel?sel.value||'':'';
}
function ofFmt(n){if(!n&&n!==0)return'--';if(n>=1e6)return'$'+(n/1e6).toFixed(1)+'M';if(n>=1e3)return'$'+(n/1e3).toFixed(0)+'K';return'$'+n;}
function ofLoadExps(){
  var sym=ofGetSym();
  if(!sym){document.getElementById('of-results').innerHTML='<p style="color:var(--red);font-size:12px">Enter a symbol first</p>';return;}
  document.getElementById('of-results').innerHTML='<p style="color:var(--dim);font-size:12px">Loading expirations for '+sym+'...</p>';
  fetch('/api/optflow?symbol='+sym+'&minvol=0').then(function(r){return r.json();}).then(function(d){
    if(d.error){document.getElementById('of-results').innerHTML='<p style="color:var(--red);font-size:12px">'+d.error+'</p>';return;}
    var sel=document.getElementById('of-exp');
    sel.innerHTML='<option value="">Nearest ('+d.expiration+')</option>';
    (d.allExps||[]).forEach(function(e){
      var o=document.createElement('option');
      o.value=e;o.textContent=e;
      if(e===d.expiration)o.selected=true;
      sel.appendChild(o);
    });
    document.getElementById('of-results').innerHTML='<p style="color:var(--dim);font-size:12px">Loaded '+d.allExps.length+' expirations — select one from the dropdown or type a custom date.</p>';
  }).catch(function(e){document.getElementById('of-results').innerHTML='<p style="color:var(--red);font-size:12px">'+e.message+'</p>';});
}
function ofSearch(){
  var sym=ofGetSym();
  if(!sym){document.getElementById('of-results').innerHTML='<p style="color:var(--red);font-size:12px">Enter a symbol</p>';return;}
  var exp=ofGetExp();
  var type=(document.getElementById('of-type')||{}).value||'all';
  var minvol=(document.getElementById('of-minvol')||{}).value||'10';
  var out=document.getElementById('of-results');
  out.innerHTML='<p style="color:var(--dim);font-size:12px">Fetching '+sym+(exp?' '+exp:' nearest expiration')+'...</p>';
  // Auto-load expirations into dropdown if new symbol
  if(sym!==_ofLastSym){
    _ofLastSym=sym;
    fetch('/api/optflow?symbol='+sym+'&minvol=0').then(function(r){return r.json();}).then(function(d){
      if(!d.error&&d.allExps){
        var sel=document.getElementById('of-exp');
        var cur=sel.value;
        sel.innerHTML='<option value="">Nearest ('+d.expiration+')</option>';
        (d.allExps||[]).forEach(function(e){
          var o=document.createElement('option');
          o.value=e;o.textContent=e;
          if(e===cur)o.selected=true;
          sel.appendChild(o);
        });
      }
    }).catch(function(){});
  }
  var url='/api/optflow?symbol='+sym+'&minvol='+minvol+'&type='+type+(exp?'&exp='+exp:'');
  fetch(url).then(function(r){return r.json();}).then(function(d){
    if(d.error){out.innerHTML='<p style="color:var(--red);font-size:12px">Error: '+d.error+'</p>';return;}
    if(!d.contracts||!d.contracts.length){out.innerHTML='<p style="color:var(--dim);font-size:12px">No contracts found with volume ≥ '+minvol+' for '+sym+' '+d.expiration+'</p>';return;}
    var rows=d.contracts.slice(0,50).map(function(o){
      var typeColor=o.type==='call'?'var(--green)':'var(--red)';
      var volOi=o.volOiRatio!=null?(o.volOiRatio+'x'):'--';
      var volOiColor=o.volOiRatio&&o.volOiRatio>=3?'var(--orange)':'var(--text2)';
      var prem=o.premiumUSD?ofFmt(o.premiumUSD):'--';
      var premColor=o.premiumUSD&&o.premiumUSD>=500000?'var(--orange)':o.premiumUSD&&o.premiumUSD>=100000?'var(--cyan)':'var(--text2)';
      var iv=o.iv!=null?(o.iv+'%'):'--';
      var delta=o.delta!=null?o.delta:'--';
      return '<tr style="border-bottom:1px solid var(--border)">' +
        '<td style="padding:8px 10px;color:'+typeColor+';font-weight:700;text-transform:uppercase">'+o.type+'</td>' +
        '<td style="padding:8px 10px;font-weight:700">$'+o.strike+'</td>' +
        '<td style="padding:8px 10px;color:var(--dim);font-size:11px">'+o.expiration+'</td>' +
        '<td style="padding:8px 10px">$'+(o.last||'--')+'</td>' +
        '<td style="padding:8px 10px;color:var(--dim);font-size:11px">$'+(o.bid||'--')+' / $'+(o.ask||'--')+'</td>' +
        '<td style="padding:8px 10px;font-weight:700;color:var(--cyan)">'+o.volume.toLocaleString()+'</td>' +
        '<td style="padding:8px 10px;color:var(--text2)">'+o.openInterest.toLocaleString()+'</td>' +
        '<td style="padding:8px 10px;color:'+volOiColor+';font-weight:'+(o.volOiRatio>=3?'700':'400')+'">'+ volOi+'</td>' +
        '<td style="padding:8px 10px;color:'+premColor+';font-weight:'+(o.premiumUSD>=100000?'700':'400')+'">'+prem+'</td>' +
        '<td style="padding:8px 10px;color:var(--orange)">'+iv+'</td>' +
        '<td style="padding:8px 10px;color:var(--text2);font-size:11px">'+delta+'</td>' +
        '</tr>';
    }).join('');
    out.innerHTML=
      '<div style="font-size:11px;color:var(--dim);margin-bottom:10px">'+sym+' &nbsp;'+d.expiration+' &nbsp;&mdash;&nbsp; '+d.count+' contracts with vol ≥ '+minvol+' &nbsp;|&nbsp; sorted by volume &nbsp;|&nbsp; <span style="color:var(--orange)">Orange premium = $500K+</span></div>'+
      '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:12px;font-family:monospace">'+
      '<thead><tr style="border-bottom:1px solid var(--border);color:var(--dim);font-size:10px;letter-spacing:1px">'+
      '<th style="padding:6px 10px;text-align:left">TYPE</th>'+
      '<th style="padding:6px 10px;text-align:left">STRIKE</th>'+
      '<th style="padding:6px 10px;text-align:left">EXP</th>'+
      '<th style="padding:6px 10px;text-align:left">LAST</th>'+
      '<th style="padding:6px 10px;text-align:left">BID/ASK</th>'+
      '<th style="padding:6px 10px;text-align:left">VOLUME</th>'+
      '<th style="padding:6px 10px;text-align:left">OI</th>'+
      '<th style="padding:6px 10px;text-align:left">VOL/OI</th>'+
      '<th style="padding:6px 10px;text-align:left">PREMIUM</th>'+
      '<th style="padding:6px 10px;text-align:left">IV</th>'+
      '<th style="padding:6px 10px;text-align:left">DELTA</th>'+
      '</tr></thead><tbody>'+rows+'</tbody></table></div>';
  }).catch(function(e){out.innerHTML='<p style="color:var(--red);font-size:12px">'+e.message+'</p>';});
}


// ── ALL STARS ALIGNED display ─────────────────────────────────────────────────
function loadAllStars() {
  fetch('/api/allstars',{cache:'no-store'}).then(function(r){return r.json();}).then(function(d){
    renderAllStars(d.alerts||[], d.history||[]);
  }).catch(function(){});
}

function renderAllStars(alerts, history) {
  var el = document.getElementById('allstars-banner');
  var histEl = document.getElementById('allstars-history');
  if (!el) return;

  if (!alerts || !alerts.length) {
    el.innerHTML = '<div style="padding:14px 20px;background:#0c1118;border:1px solid #1a2535;border-radius:10px;font-size:12px;color:#4a6272;letter-spacing:1px">No alignment in current scan — conditions not fully met</div>';
  } else {
    el.innerHTML = alerts.map(function(a) {
      var condRows = (a.conditions||[]).map(function(cd) {
        return '<div style="display:flex;justify-content:space-between;padding:3px 0;font-size:11px">' +
          '<span style="color:' + (cd.met ? '#39ff14' : '#ff2d55') + '">' + (cd.met ? '✓' : '✗') + ' ' + cd.name + '</span>' +
          '<span style="color:#4a6272">' + cd.value + '</span>' +
        '</div>';
      }).join('');
      return '<div style="margin-bottom:12px;padding:16px 20px;background:' + a.color + '10;border:2px solid ' + a.color + ';border-radius:10px">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:12px">' +
          '<div style="display:flex;align-items:center;gap:12px">' +
            '<div style="font-size:28px">' + (a.level === 'ALL STARS' ? '🚀' : '⭐') + '</div>' +
            '<div>' +
              '<div style="font-size:10px;font-weight:700;letter-spacing:3px;color:' + a.color + '">' + a.level + ' ALIGNED</div>' +
              '<div style="font-size:28px;font-weight:700;color:' + a.color + ';letter-spacing:2px">' + a.ticker + '</div>' +
            '</div>' +
          '</div>' +
          '<div style="text-align:right">' +
            '<div style="font-size:22px;font-weight:700;color:#c8dde8">$' + a.price + '</div>' +
            '<div style="font-size:12px;color:#4a6272">' + (a.change||'') + '</div>' +
          '</div>' +
        '</div>' +
        '<div style="padding:10px 14px;background:#111820;border-left:3px solid ' + a.color + ';border-radius:0 6px 6px 0;font-size:12px;font-weight:700;color:' + a.color + ';margin-bottom:12px">' +
          '→ ' + a.trade +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px">' +
          '<div><div style="font-size:10px;color:#4a6272;letter-spacing:1px;margin-bottom:6px">CONDITIONS (' + a.metCount + '/11)</div>' + condRows + '</div>' +
          '<div><div style="font-size:10px;color:#4a6272;letter-spacing:1px;margin-bottom:6px">CONTEXT</div>' +
            '<div style="font-size:11px;line-height:1.8;color:#8aa0b0">' +
              'Bull: <strong style="color:#c8dde8">' + a.score + '/100</strong> | Vol: <strong style="color:#c8dde8">' + a.vol + '</strong> | Trend: <strong style="color:#c8dde8">' + a.trend + '/100</strong><br>' +
              'GEX: <strong style="color:#c8dde8">' + (a.gexRegime||'N/A') + ' (' + (a.gexNet!=null?(a.gexNet>=0?'+':'')+a.gexNet+'B':'N/A') + ')</strong><br>' +
              'Flip: <strong style="color:#ffd166">' + (a.flipPoint||'N/A') + '</strong> | CTA: <strong style="color:#c8dde8">' + (a.ctaScore!=null?a.ctaScore+' ('+a.ctaState+')':'N/A') + '</strong>' +
              (a.buyScore!=null ? '<br>Buy Premium Score: <strong style="color:#c8dde8">' + a.buyScore + '/100</strong>' : '') +
            '</div>' +
            // Ticker GEX levels
            (a.tickerResistance && a.tickerResistance.length ? (
              '<div style="margin-top:8px;padding:8px 10px;background:#0d1520;border-radius:6px">' +
                '<div style="font-size:9px;color:#39ff14;letter-spacing:1px;margin-bottom:5px">CALL TARGETS (GEX RESISTANCE)</div>' +
                a.tickerResistance.map(function(s) {
                  var entryNum = parseFloat(a.price) || 0;
                  var pct = entryNum > 0 ? ((s.strike - entryNum) / entryNum * 100).toFixed(1) : '--';
                  var gexM = s.netGEX ? Math.round(s.netGEX/1e6) : (s.gexM || 0);
                  return '<div style="display:flex;justify-content:space-between;font-size:11px;padding:2px 0">' +
                    '<span style="color:#39ff14;font-weight:700">$' + s.strike + '</span>' +
                    '<span style="color:#4a6272">+' + pct + '%</span>' +
                    '<span style="color:#8aa0b0">$' + gexM + 'M GEX</span>' +
                  '</div>';
                }).join('') +
              '</div>'
            ) : '') +
            (a.tickerSupport && a.tickerSupport.length ? (
              '<div style="margin-top:6px;padding:8px 10px;background:#0d1520;border-radius:6px">' +
                '<div style="font-size:9px;color:#ff2d55;letter-spacing:1px;margin-bottom:5px">STOP ZONES (GEX SUPPORT)</div>' +
                a.tickerSupport.slice(0,2).map(function(s) {
                  var entryNum2 = parseFloat(a.price) || 0;
                  var pct2 = entryNum2 > 0 ? ((s.strike - entryNum2) / entryNum2 * 100).toFixed(1) : '--';
                  var gexM2 = s.netGEX ? Math.abs(Math.round(s.netGEX/1e6)) : Math.abs(s.gexM || 0);
                  return '<div style="display:flex;justify-content:space-between;font-size:11px;padding:2px 0">' +
                    '<span style="color:#ff2d55;font-weight:700">$' + s.strike + '</span>' +
                    '<span style="color:#4a6272">' + pct2 + '%</span>' +
                    '<span style="color:#8aa0b0">$' + gexM2 + 'M GEX</span>' +
                  '</div>';
                }).join('') +
              '</div>'
            ) : '') +
            (a.dblConf ? '<div style="margin-top:8px;padding:5px 8px;background:rgba(255,107,53,0.15);border-radius:4px;font-size:10px;font-weight:700;color:#ff6b35">⚡ DOUBLE CONFIRMED</div>' : '') +
          '</div>' +
        '</div>' +
        '<div style="font-size:10px;color:#4a6272">' + (a.ts||'') + '</div>' +
      '</div>';
    }).join('');
  }

  if (!histEl) return;
  if (!history || !history.length) {
    histEl.innerHTML = '<p style="color:#4a6272;font-size:12px;padding:12px 0">No history yet — alerts accumulate as scans run.</p>';
    return;
  }
  var rows = history.slice().reverse().map(function(a) {
    var lc = a.level === 'ALL STARS' ? '#39ff14' : '#ffd166';
    return '<tr style="border-bottom:1px solid #0d1520">' +
      '<td style="padding:7px 10px;color:' + lc + ';font-size:11px;font-weight:700">' + (a.level==='ALL STARS'?'🚀':'⭐') + ' ' + a.level + '</td>' +
      '<td style="padding:7px 10px;font-weight:700;color:#c8dde8">' + a.ticker + '</td>' +
      '<td style="padding:7px 10px;color:#c8dde8">$' + a.price + '</td>' +
      '<td style="padding:7px 10px;color:#c8dde8">' + a.score + '</td>' +
      '<td style="padding:7px 10px;color:#c8dde8">' + a.vol + '</td>' +
      '<td style="padding:7px 10px;color:#c8dde8">' + (a.gexRegime||'N/A') + '</td>' +
      '<td style="padding:7px 10px;color:#ffd166">' + (a.flipPoint||'N/A') + '</td>' +
      '<td style="padding:7px 10px;color:#c8dde8">' + (a.ctaScore!=null?a.ctaScore:'N/A') + '</td>' +
      '<td style="padding:7px 10px;color:#4a6272;font-size:10px">' + (a.ts||'') + '</td>' +
    '</tr>';
  }).join('');
  histEl.innerHTML = '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:12px;font-family:monospace">' +
    '<thead><tr style="border-bottom:1px solid #1e3040;color:#4a6272;font-size:10px;letter-spacing:1px">' +
    '<th style="padding:5px 10px;text-align:left">LEVEL</th><th style="padding:5px 10px;text-align:left">TICKER</th>' +
    '<th style="padding:5px 10px;text-align:left">PRICE</th><th style="padding:5px 10px;text-align:left">SCORE</th>' +
    '<th style="padding:5px 10px;text-align:left">VOL</th><th style="padding:5px 10px;text-align:left">GEX</th>' +
    '<th style="padding:5px 10px;text-align:left">FLIP</th><th style="padding:5px 10px;text-align:left">CTA</th>' +
    '<th style="padding:5px 10px;text-align:left">TIME</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>';
}
if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',function(){startMHPoll();loadScanResults();loadTactical();loadMorningCap();loadBacktest();loadAllStars();});}else{startMHPoll();loadScanResults();loadTactical();loadMorningCap();loadBacktest();loadAllStars();}
function refreshMarketHealth(btn){
  if(btn){btn.disabled=true;btn.textContent='Refreshing...';}
  fetch('/api/market-health-refresh',{method:'POST'}).then(function(){
    var secs=22;
    if(btn){btn.textContent='↻ '+secs+'s...';}
    var iv=setInterval(function(){secs--;if(btn)btn.textContent=secs>0?'↻ '+secs+'s...':'Loading...';if(secs<=0)clearInterval(iv);},1000);
    setTimeout(function(){clearInterval(iv);renderMarketHealth();if(btn){btn.disabled=false;btn.textContent='↻ Refresh';}},22000);
  }).catch(function(){if(btn){btn.disabled=false;btn.textContent='↻ Refresh';}});
}
function suggestZone(){
  var t=(document.getElementById('ew-ticker').value||'').toUpperCase().trim();
  if(!t){alert('Enter a ticker first');return;}
  var msg=document.getElementById('ew-msg');
  msg.textContent='Analyzing '+t+'...';msg.style.color='#00e5ff';
  fetch('/api/suggest-zone',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticker:t})})
  .then(function(r){return r.json();})
  .then(function(d){
    if(d.error){msg.textContent='Error: '+d.error;msg.style.color='#ff2d55';return;}
    document.getElementById('ew-low').value=d.entryZoneLow;
    document.getElementById('ew-high').value=d.entryZoneHigh;
    if(d.basis)document.getElementById('ew-notes').value=d.basis+(d.stopLoss?' | Stop: $'+d.stopLoss:'')+(d.priceTarget?' | Target: $'+d.priceTarget:'');
    msg.textContent='Zone suggested: $'+d.entryZoneLow+' -- $'+d.entryZoneHigh+' (current: $'+d.currentPrice+')';
    msg.style.color='#39ff14';
  }).catch(function(e){msg.textContent='Failed: '+e.message;msg.style.color='#ff2d55';});
}
function bulkAddEntryWatch(){
  var raw=(document.getElementById('ew-bulk').value||'').trim();
  if(!raw){alert('Enter comma-separated tickers first');return;}
  var tickers=raw.split(',').map(function(t){return t.trim().toUpperCase().replace(/[^A-Z.]/g,'');}).filter(Boolean);
  if(!tickers.length){alert('No valid tickers found');return;}
  var added=0;
  function addNext(i){
    if(i>=tickers.length){alert(added+' tickers added to watchlist!');document.getElementById('ew-bulk').value='';renderEntryChips();return;}
    fetch('/api/entry-watch-add',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticker:tickers[i],entryZoneLow:0,entryZoneHigh:0,notes:''})})
    .then(function(){added++;addNext(i+1);}).catch(function(){addNext(i+1);});
  }
  addNext(0);
}
function addEntryWatch(){
  var t=(document.getElementById('ew-ticker').value||'').toUpperCase().trim();
  var low=document.getElementById('ew-low').value;
  var high=document.getElementById('ew-high').value;
  var notes=document.getElementById('ew-notes').value;
  if(!t){alert('Enter a ticker symbol');return;}
  var btn=event.target;btn.disabled=true;btn.textContent='SAVING...';
  fetch('/api/entry-watch-add',{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({ticker:t,entryZoneLow:parseFloat(low)||0,entryZoneHigh:parseFloat(high)||0,notes:notes})})
  .then(function(r){return r.json();})
  .then(function(d){
    if(d.error){alert('Error: '+d.error);btn.disabled=false;btn.textContent='+ ADD';return;}
    document.getElementById('ew-ticker').value='';
    document.getElementById('ew-low').value='';
    document.getElementById('ew-high').value='';
    document.getElementById('ew-notes').value='';
    btn.disabled=false;btn.textContent='+ ADD';
    renderEntryChips();
  }).catch(function(e){alert('Failed: '+e.message);btn.disabled=false;btn.textContent='+ ADD';});
}
function renderEntryChips(){
  fetch('/api/entry-watchlist').then(function(r){return r.json();}).then(function(list){
    var el=document.getElementById('ew-list');if(!el)return;
    if(!list||list.length===0){el.innerHTML='<span style="color:#4a6272;font-size:11px">No tickers yet</span>';return;}
    el.innerHTML=list.map(function(e){
      var h='<div style="background:#0a1520;border:1px solid #1e2d38;padding:7px 12px;font-size:11px;display:flex;gap:10px;align-items:center">';
      h+='<span style="color:#00e5ff;letter-spacing:2px">'+e.ticker+'</span>';
      if(e.entryZoneLow&&e.entryZoneHigh)h+='<span style="color:#4a6272">$'+e.entryZoneLow+'&mdash;$'+e.entryZoneHigh+'</span>';
      if(e.notes)h+='<span style="color:#4a6272;font-style:italic">'+e.notes.slice(0,30)+'</span>';
      h+='<span data-t="'+e.ticker+'" onclick="removeEntryWatch(this.dataset.t)" style="color:#ff2d55;cursor:pointer;font-size:16px">&times;</span></div>';
      return h;
    }).join('');
  }).catch(function(){var el=document.getElementById('ew-list');if(el)el.innerHTML='<span style="color:#ff2d55;font-size:11px">Could not load watchlist</span>';});
}
function removeEntryWatch(ticker){
  fetch('/api/entry-watch-remove',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticker:ticker})})
  .then(function(){renderEntryChips();});
}
function triggerEntryWatch(btn){
  btn.disabled=true;
  var count=document.querySelectorAll('#ew-list > div').length||5;
  var waitMs=Math.max(15000,count*4000);
  var secs=Math.ceil(waitMs/1000);
  btn.textContent='SCANNING ('+secs+'s)...';
  var t0=Date.now();
  var iv=setInterval(function(){var rem=Math.ceil((waitMs-(Date.now()-t0))/1000);btn.textContent=rem>0?'SCANNING ('+rem+'s)...':'LOADING...';},1000);
  fetch('/api/entry-watch-run',{method:'POST'}).then(function(){
    setTimeout(function(){clearInterval(iv);btn.disabled=false;btn.textContent='▶ RUN NOW';location.reload();},waitMs);
  }).catch(function(){clearInterval(iv);btn.disabled=false;btn.textContent='▶ RUN NOW';});
}
function copyShareText(ticker){
  fetch('/api/entry-results').then(function(r){return r.json();}).then(function(data){
    var result=data.filter(function(d){return d.ticker===ticker;})[0];
    if(!result){alert('No data for '+ticker+' -- run scan first');return;}
    var lines=[
      '[CHART] '+result.ticker+' -- Entry Watch Report',
      '----------------------',
      'Price:      $'+result.price+'  ('+(result.change!==null?(result.change>=0?'+':'')+parseFloat(result.change).toFixed(2)+'%':'?')+')',
      'Zone:       $'+result.low+' -- $'+result.high,
      'Status:     '+result.status+'  ('+result.score+'/100)',
      '',
      'TECHNICALS',
      'RSI:        '+(result.rsi||'?'),
      'EMA 20:     $'+(result.ema20||'?'),
      'EMA 50:     $'+(result.ema50||'?'),
      'Vol Ratio:  '+(result.volRatio||'?')+'x avg',
      'MACD Hist:  '+(result.macdHist||'?'),
      'BB Squeeze: '+(result.bbSqueeze?'YES':'No'),
      '',
      'SIGNALS'
    ].concat((result.signals||[]).map(function(s){return (s.good===true?'^':s.good===false?'v':'-')+' '+s.label;}));
    if(result.summary)lines.push('','SUMMARY',result.summary);
    if(result.notes)lines.push('','NOTES: '+result.notes);
    lines.push('','----------------------','Generated by SIGNAL Scanner');
    var text=lines.join('\\n');
    navigator.clipboard.writeText(text).then(function(){alert('Copied to clipboard!');})
    .catch(function(){var ta=document.createElement('textarea');ta.value=text;document.body.appendChild(ta);ta.select();document.execCommand('copy');document.body.removeChild(ta);alert('Copied!');});
  });
}
renderEntryChips();
function triggerGenerateSummary(btn){
  btn.disabled=true;btn.textContent='Generating...';
  var el=document.getElementById('scan-summary-container');
  if(el)el.innerHTML='<span style="color:var(--cyan)">Generating AI summary... ~10s</span>';
  fetch('/api/generate-summary',{method:'POST'}).then(function(){
    var polls=0;
    var iv=setInterval(function(){
      polls++;
      fetch('/api/scan-summary').then(function(r){return r.json();}).then(function(d){
        if(d&&d.text&&d.ts){
          clearInterval(iv);
          btn.disabled=false;btn.textContent='▶ SCAN NOW';
          fetchScanSummary();
        } else if(polls>20){
          clearInterval(iv);
          btn.disabled=false;btn.textContent='▶ SCAN NOW';
          if(el)el.innerHTML='<span style="color:#ff2d55">Timed out -- check logs</span>';
        }
      }).catch(function(){clearInterval(iv);btn.disabled=false;btn.textContent='▶ SCAN NOW';});
    },1500);
  }).catch(function(){btn.disabled=false;btn.textContent='▶ SCAN NOW';});
}
function fetchScanSummary(){
  fetch('/api/scan-summary').then(function(r){return r.json();}).then(function(d){
    var el=document.getElementById('scan-summary-container');
    if(!el)return;
    if(!d||!d.text){
      el.innerHTML='<span style="color:var(--dim)">No summary yet -- run a scan</span>';
      return;
    }
    var LF=String.fromCharCode(10);
    var boldRe=new RegExp('[*][*]([^*]+)[*][*]','g');
    var hdRe=new RegExp('^#{1,3} (.+)$','gm');
    var nlnl=new RegExp(LF+LF,'g');
    var nl=new RegExp(LF,'g');
    var txt=d.text
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
      .replace(boldRe,'<strong style="color:#eaf4fb">$1</strong>')
      .replace(hdRe,'<div style="font-size:11px;font-weight:700;letter-spacing:2px;color:var(--cyan);margin:14px 0 4px">$1</div>')
      .replace(nlnl,'</p><p style="margin:8px 0">')
      .replace(nl,'<br>');
    el.innerHTML=
      '<div style="font-size:10px;font-weight:600;letter-spacing:2px;color:var(--cyan);margin-bottom:10px">'
      +'AI SCAN SUMMARY'
      +'<span style="color:var(--dim);font-weight:400;letter-spacing:0;margin-left:8px">'+(d.ts||'')+'</span>'
      +'</div>'
      +'<div style="font-size:12px;color:var(--text);line-height:1.9"><p style="margin:0">'+txt+'</p></div>';
  }).catch(function(){});
}
fetchScanSummary();
function triggerUOA(btn){btn.disabled=true;fetch('/api/uoa',{method:'POST'}).then(r=>r.json()).then(()=>{setTimeout(()=>{btn.disabled=false;location.reload();},8000);}).catch(()=>btn.disabled=false);}
function triggerMarketUOA(btn){btn.disabled=true;btn.textContent='Scanning...';fetch('/api/market-uoa',{method:'POST'}).then(r=>r.json()).then(()=>{setTimeout(()=>{btn.disabled=false;btn.textContent='SCAN MARKET-WIDE';location.reload();},10000);}).catch(()=>{btn.disabled=false;btn.textContent='SCAN MARKET-WIDE';});}
function testPushover(btn){btn.disabled=true;btn.textContent='Sending...';fetch('/api/test-pushover',{method:'POST'}).then(r=>r.json()).then(d=>{btn.textContent=d.status===1?'Sent! Check phone':'Failed - check logs';btn.style.color=d.status===1?'#39ff14':'#ff2d55';setTimeout(()=>{btn.disabled=false;btn.textContent='TEST PUSHOVER';btn.style.color='';},4000);}).catch(()=>{btn.disabled=false;btn.textContent='TEST PUSHOVER';});}
function saveSetting(key,value){fetch('/api/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({[key]:value})});}
var _lookupPoll=null;
function runLookup(){
  var inp=document.getElementById('lookup-ticker');
  var msg=document.getElementById('lookup-msg');
  var res=document.getElementById('lookup-result');
  var ticker=(inp.value||'').trim().toUpperCase().replace(/[^A-Z.]/g,'');
  if(!ticker){msg.textContent='Enter a ticker first';return;}
  msg.textContent='Analyzing '+ticker+'...';
  res.innerHTML='';
  if(_lookupPoll){clearInterval(_lookupPoll);_lookupPoll=null;}
  fetch('/api/lookup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticker:ticker})})
  .then(function(r){return r.json();})
  .then(function(){
    _lookupPoll=setInterval(function(){
      fetch('/api/lookup-result').then(function(r){return r.json();}).then(function(d){
        if(d.status==='idle'||d.status==='running'){msg.textContent='Analyzing '+ticker+'...';return;}
        clearInterval(_lookupPoll);_lookupPoll=null;msg.textContent='';
        if(d.status==='error'){res.innerHTML='<div style="color:#ff2d55;padding:12px">Error: '+d.error+'</div>';return;}
        if(d.status!=='done'){res.innerHTML='<div style="color:#4a6272;padding:12px">Unexpected: '+d.status+'</div>';return;}
        var r=d.result||{};
        var lp=d.livePrice||{};
        var sc=r.overallScore||0;
        var col=sc>=75?'#39ff14':sc>=55?'#ff6b35':'#4a6272';
        var bg=sc>=75?'rgba(57,255,20,0.06)':sc>=55?'rgba(255,107,53,0.06)':'rgba(30,45,56,0.4)';
        var chgCol=lp.change&&parseFloat(lp.change)>=0?'#39ff14':'#ff2d55';
        var chgStr=lp.change?(parseFloat(lp.change)>=0?'+':'')+lp.change+'%':'';
        var sig=r.signals||{};
        var vol=(sig.volumeAnalysis||{});
        var trd=(sig.trendStrength||{});
        var opt=(sig.optionsFlow||{});
        var h='<div ondblclick="toggleExpand(this)" style="border:1px solid '+col+';background:'+bg+';padding:16px 20px;cursor:pointer">';
        h+='<div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap">';
        h+='<div style="font-size:26px;font-weight:bold;letter-spacing:3px;color:#eaf4fb">'+d.ticker+'</div>';
        h+='<div style="font-size:34px;font-weight:bold;color:'+col+';font-family:monospace">'+sc+'</div>';
        h+='<div style="font-size:14px;font-family:monospace;color:#eaf4fb">'+(r.price||'')+(chgStr?' <span style="color:'+chgCol+'">'+chgStr+'</span>':'')+'</div>';
        h+='<div style="font-size:12px;color:#4a6272">'+(r.companyName||'')+'</div>';
        h+='<div style="margin-left:auto;font-size:11px;color:'+col+';letter-spacing:1px">'+(r.overallStatus||'').toUpperCase()+'</div>';
        h+='</div>';
        h+='<div style="margin-top:10px;display:flex;gap:24px;font-size:11px;flex-wrap:wrap">';
        h+='<span>Volume: <strong style="color:#eaf4fb">'+(vol.value||'?')+'</strong> <span style="color:#4a6272">(score: '+(vol.score||'?')+'/100)</span></span>';
        h+='<span>Trend: <strong style="color:#eaf4fb">'+(trd.value||'?')+' /100</strong> <span style="color:#4a6272">(score: '+(trd.score||'?')+'/100)</span></span>';
        h+='<span>Options: <strong style="color:#eaf4fb">'+(opt.value||'?')+'</strong> <span style="color:#4a6272">(score: '+(opt.score||'?')+'/100)</span></span>';
        h+='</div>';
        if(r.priceTarget){
          h+='<div style="margin-top:8px;font-size:11px">Target: <strong style="color:#00e5ff">'+r.priceTarget+'</strong>';
          if(r.priceTargetTimeframe)h+=' <span style="color:#4a6272">('+r.priceTargetTimeframe+')</span>';
          if(r.stopLoss)h+='  &nbsp; Stop: <strong style="color:#ff2d55">'+r.stopLoss+'</strong>';
          if(r.riskReward)h+='  &nbsp; R/R: <strong style="color:#ff6b35">'+r.riskReward+'</strong>';
          h+='</div>';
        }
        var analysis=r.analysis||'';
        var basis=r.priceTargetBasis||'';
        h+='<div class="summary-text" style="margin-top:8px;font-size:11px;color:#4a6272;line-height:1.6">'+analysis.slice(0,160)+(analysis.length>160?'...':'')+'</div>';
        h+='<div class="expanded-text" style="display:none;margin-top:10px;padding:12px 14px;background:rgba(0,229,255,0.04);border-left:2px solid #00e5ff;font-size:12px;color:#c8dde8;line-height:1.8">';
        h+='<div style="font-size:10px;letter-spacing:2px;color:#00e5ff;margin-bottom:8px">FULL ANALYSIS</div>';
        h+=analysis;
        if(basis){h+='<br><br>';h+=basis;}
        h+='</div>';
        h+='<div style="margin-top:6px;font-size:10px;color:#4a6272;letter-spacing:1px">Double-click to expand full analysis</div>';
        h+='</div>';
        res.innerHTML=h;
      });
    },1500);
  })
  .catch(function(){msg.textContent='Request failed';});
}
</script>
</body></html>`
}

// \\u2500\\u2500\\u2500 HTTP SERVER \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
function parseBody(req) {
  return new Promise(function(resolve) {
    let body = '';
    req.on('data', function(chunk) { body += chunk; });
    req.on('end', function() { try { resolve(JSON.parse(body)); } catch(e) { resolve({}); } });
  });
}

const PORT = process.env.PORT || 8080;

http.createServer(async function(req, res) {
  const url = req.url.split('?')[0];

  if (req.method === 'POST' && url === '/api/scan') {
    if (!scanRunning) runScan();
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify({ message: scanRunning ? 'Already running' : 'Scan started' }));
    return;
  }

  // Suggest entry zone using live price data + Claude
  if (req.method === 'GET' && url === '/api/debug-mh') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const mh = marketHealth;
    res.end(JSON.stringify({
      hasData: !!mh,
      ts: mh && mh.ts,
      regimeLabel: mh && mh.regimeLabel,
      indicators: mh && mh.indicators ? Object.keys(mh.indicators).reduce(function(acc,k){
        var ind = mh.indicators[k];
        acc[k] = ind ? { hasData: true, sample: JSON.stringify(ind).slice(0,120) } : null;
        return acc;
      }, {}) : null
    }, null, 2));
    return;
  }

  if (req.method === 'GET' && url === '/api/debug-pc') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    fetchCboePutCall().then(function(r) {
      res.end(JSON.stringify({ result: r, cache: _cboePCCache, cacheAge: _cboePCCacheTime ? Math.round((Date.now()-_cboePCCacheTime)/1000)+'s' : 'none' }));
    }).catch(function(e) { res.end(JSON.stringify({ error: e.message })); });
    return;
  }

  if (req.method === 'GET' && url.startsWith('/api/earnings-test')) {
    const testTicker = (url.split('?ticker=')[1] || 'AAPL').toUpperCase();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    const results = {};

    // Test 1: Tradier beta calendars
    try {
      const r1 = await fetch('https://api.tradier.com/beta/markets/fundamentals/calendars?symbols=' + testTicker, {
        headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' }
      });
      results.tradier_beta = { status: r1.status, body: (await r1.text()).slice(0, 3000) };
    } catch(e) { results.tradier_beta = { error: e.message }; }

    // Test 2: Tradier v1 calendars
    try {
      const r2 = await fetch('https://api.tradier.com/v1/markets/fundamentals/calendars?symbols=' + testTicker, {
        headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' }
      });
      results.tradier_v1 = { status: r2.status, body: (await r2.text()).slice(0, 500) };
    } catch(e) { results.tradier_v1 = { error: e.message }; }

    // Test 3: Yahoo Finance calendarEvents
    try {
      const r3 = await fetch('https://query1.finance.yahoo.com/v10/finance/quoteSummary/' + testTicker + '?modules=calendarEvents', {
        headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' }
      });
      const j3 = await r3.json();
      const cal = j3.quoteSummary && j3.quoteSummary.result && j3.quoteSummary.result[0] && j3.quoteSummary.result[0].calendarEvents;
      results.yahoo = { status: r3.status, earnings: (cal && cal.earnings) || null };
    } catch(e) { results.yahoo = { error: e.message }; }

    // Test 4: FMP with demo key
    try {
      const today = new Date().toISOString().slice(0,10);
      const future = new Date(Date.now() + 90*24*60*60*1000).toISOString().slice(0,10);
      const r4 = await fetch('https://financialmodelingprep.com/api/v3/earning_calendar?symbol=' + testTicker + '&from=' + today + '&to=' + future + '&apikey=demo');
      results.fmp_demo = { status: r4.status, body: (await r4.text()).slice(0, 300) };
    } catch(e) { results.fmp_demo = { error: e.message }; }

    res.end(JSON.stringify(results, null, 2));
    return;
  }

  if (req.method === 'GET' && url.startsWith('/api/short-test')) {
    const testTicker = (url.split('?ticker=')[1] || 'AAPL').toUpperCase();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    try {
      const r = await fetch('https://finviz.com/quote.ashx?t=' + testTicker, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36' }
      });
      const html = await r.text();
      const idx = html.indexOf('Short');
      const snippet = idx >= 0 ? html.slice(Math.max(0,idx-50), idx+300) : 'SHORT NOT FOUND';
      // Also try to find the actual data rows
      const tableMatch = html.match(/Short Float.{0,500}/s);
      res.end(JSON.stringify({
        status: r.status,
        htmlLength: html.length,
        shortSnippet: snippet.replace(/\s+/g,' '),
        tableMatch: tableMatch ? tableMatch[0].replace(/\s+/g,' ').slice(0,400) : 'no match'
      }, null, 2));
    } catch(e) {
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  if (req.method === 'GET' && url === '/api/vix-test') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    if (!CONFIG.tradierToken) { res.end(JSON.stringify({ error: 'No Tradier token' })); return; }
    // Test a range of VIX futures symbol formats Tradier might support
    const symbols = [
      '$VIX.X', 'VIX', '$VX', 'VX', 'VXH26', 'VX/H26',
      '/VX', 'UX1', 'VX1', 'VIXM', 'VIXY',
    ];
    const headers = { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' };
    const results = {};
    Promise.all(symbols.map(async function(sym) {
      try {
        const r = await fetch('https://api.tradier.com/v1/markets/quotes?symbols=' + encodeURIComponent(sym), { headers });
        const j = await r.json();
        const q = j.quotes && j.quotes.quote;
        if (q && q.last && parseFloat(q.last) > 0) {
          results[sym] = { last: q.last, bid: q.bid, ask: q.ask, description: q.description || null };
        } else {
          results[sym] = { error: 'no data', raw: JSON.stringify(j).slice(0, 120) };
        }
      } catch(e) { results[sym] = { error: e.message }; }
    })).then(function() {
      res.end(JSON.stringify(results, null, 2));
    });
    return;
  }

  if (req.method === 'GET' && url === '/api/backtest') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    const filled   = morningCapLog.filter(function(e) { return e.spyClose !== null; });
    const signals  = filled.filter(function(e) { return e.signal; });
    const noSigs   = filled.filter(function(e) { return !e.signal; });
    const sigHits  = signals.filter(function(e) { return e.spyBounced; }).length;
    const noSigHits= noSigs.filter(function(e) { return e.spyBounced; }).length;
    res.end(JSON.stringify({
      totalDays:       filled.length,
      signalDays:      signals.length,
      signalHitRate:   signals.length ? Math.round(sigHits / signals.length * 100) : null,
      noSignalDays:    noSigs.length,
      noSignalHitRate: noSigs.length ? Math.round(noSigHits / noSigs.length * 100) : null,
      log:             morningCapLog.slice().reverse(), // most recent first
    }));
    return;
  }

  if (req.method === 'GET' && url === '/api/morning-cap') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(lastMorningCap || { loading: true }));
    return;
  }

  if (req.method === 'POST' && url === '/api/morning-cap-run') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'Morning cap check started...' }));
    runMorningCapitulationCheck();
    return;
  }

  if (req.method === 'GET' && url === '/api/tactical') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(lastTactical || { loading: true }));
    return;
  }

  if (req.method === 'POST' && url === '/api/tactical-run') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'Tactical scan started...' }));
    runTacticalScan();
    return;
  }

  if (req.method === 'GET' && url === '/api/scan-summary') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(lastScanSummary || { text: null }));
    return;
  }

  if (req.method === 'GET' && url === '/api/results') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ count: lastResults.length, lastScan, results: lastResults }));
    return;
  }

  if (req.method === 'POST' && url === '/api/generate-summary') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'Generating summary...' }));
    generateScanSummary();
    return;
  }

  if (req.method === 'GET' && url === '/api/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ scanRunning, entryWatchRunning, lastScan, scanCount, watchlistLength: CONFIG.watchlist.length }));
    return;
  }

  if (req.method === 'GET' && (url === '/api/market-health' || url.startsWith('/api/market-health?'))) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store, no-cache, must-revalidate', 'Pragma': 'no-cache', 'Expires': '0' });
    res.end(JSON.stringify(marketHealth || { loading: true }));
    return;
  }
  if (req.method === 'POST' && url === '/api/market-health-refresh') {
    fetchMarketHealth();
    res.writeHead(200); res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method === 'GET' && url === '/api/entry-results') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(entryResults));
    return;
  }
  if (req.method === 'GET' && url === '/api/entry-watchlist') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(CONFIG.entryWatchlist));
    return;
  }

  if (req.method === 'POST' && url === '/api/suggest-zone') {
    let body = '';
    req.on('data', function(d) { body += d; });
    req.on('end', async function() {
      try {
        const { ticker } = JSON.parse(body);
        const t = (ticker||'').toUpperCase().trim();
        if (!t) { res.writeHead(400); res.end(JSON.stringify({ error: 'ticker required' })); return; }

        // Fetch live price + indicators
        const lp = await fetchLivePrice(t);
        if (!lp || !lp.price) { res.writeHead(400); res.end(JSON.stringify({ error: 'Could not fetch price data for ' + t })); return; }

        const ind = lp.indicators || {};
        const price = parseFloat(lp.price);

        // Ask Claude to suggest entry zone based on technicals
        const prompt = [
          'You are a technical analyst. Based on the following data for ' + t + ', suggest a value entry zone.',
          '',
          'Current Price:  $' + price,
          'EMA 20:         $' + (ind.ema20 || 'N/A'),
          'EMA 50:         $' + (ind.ema50 || 'N/A'),
          'RSI (14):       ' + (ind.rsi || 'N/A'),
          'MACD Hist:      ' + (ind.macdHist || 'N/A'),
          'BB Upper:       $' + (ind.bbUpper || 'N/A'),
          'BB Lower:       $' + (ind.bbLower || 'N/A'),
          'BB Mean:        $' + (ind.bbMean || 'N/A'),
          'Price vs EMA20: ' + (ind.priceAboveEma20 ? 'ABOVE' : 'BELOW'),
          'Price vs EMA50: ' + (ind.priceAboveEma50 ? 'ABOVE' : 'BELOW'),
          'Higher Highs:   ' + (ind.higherHighs ? 'YES' : 'NO'),
          'Higher Lows:    ' + (ind.higherLows  ? 'YES' : 'NO'),
          'From Period High: ' + (ind.pctFrom52wHigh !== null ? ind.pctFrom52wHigh + '%' : 'N/A'),
          'Prev Close:     $' + (lp.prevClose || 'N/A'),
          'Day Change:     ' + (lp.change ? (parseFloat(lp.change)>=0?'+':'') + lp.change + '%' : 'N/A'),
          '',
          'Suggest an entry zone (low and high price) where a long-term investor would get a good risk/reward entry.',
          'Base the zone on: key support levels, EMA support, Bollinger Band lower band, and recent price structure.',
          'Also suggest a stop loss below the zone and a 6-12 month price target.',
          '',
          'Respond ONLY with valid JSON -- no markdown, no explanation:',
          '{',
          '  "entryZoneLow": 123.45,',
          '  "entryZoneHigh": 134.56,',
          '  "stopLoss": 118.00,',
          '  "priceTarget": 165.00,',
          '  "basis": "1-2 sentence explanation of why this zone"',
          '}',
        ].join('\n');


        const aiRes = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': CONFIG.anthropicKey, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 300, messages: [{ role: 'user', content: prompt }] }),
        });
        const aiData = await aiRes.json();
        const raw = aiData.content && aiData.content[0] && aiData.content[0].text || '';
        let suggestion;
        try {
          const clean = raw.replace(/```json|```/g, '').trim();
          suggestion = JSON.parse(clean);
        } catch(e) {
          res.writeHead(500); res.end(JSON.stringify({ error: 'Claude parse failed: ' + raw.slice(0,100) })); return;
        }
        suggestion.currentPrice = price;
        suggestion.ticker = t;
        res.writeHead(200); res.end(JSON.stringify(suggestion));
      } catch(e) {
        res.writeHead(500); res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  if (req.method === 'POST' && url === '/api/entry-watch-add') {
    let body = '';
    req.on('data', function(d) { body += d; });
    req.on('end', function() {
      try {
        const { ticker, entryZoneLow, entryZoneHigh, notes } = JSON.parse(body);
        const t = (ticker||'').toUpperCase().trim();
        if (!t) { res.writeHead(400); res.end(JSON.stringify({ error: 'ticker required' })); return; }
        CONFIG.entryWatchlist = CONFIG.entryWatchlist.filter(function(e) { return e.ticker !== t; });
        CONFIG.entryWatchlist.push({ ticker: t, entryZoneLow: parseFloat(entryZoneLow)||0, entryZoneHigh: parseFloat(entryZoneHigh)||0, notes: notes||'' });
        saveSettings();
        res.writeHead(200); res.end(JSON.stringify({ ok: true, entryWatchlist: CONFIG.entryWatchlist }));
      } catch(e) { res.writeHead(400); res.end(JSON.stringify({ error: e.message })); }
    });
    return;
  }
  if (req.method === 'POST' && url === '/api/entry-watch-remove') {
    let body = '';
    req.on('data', function(d) { body += d; });
    req.on('end', function() {
      try {
        const { ticker } = JSON.parse(body);
        CONFIG.entryWatchlist = CONFIG.entryWatchlist.filter(function(e) { return e.ticker !== ticker.toUpperCase() });
        saveSettings();
        res.writeHead(200); res.end(JSON.stringify({ ok: true }));
      } catch(e) { res.writeHead(400); res.end(JSON.stringify({ error: e.message })); }
    });
    return;
  }
  if (req.method === 'POST' && url === '/api/entry-watch-run') {
    runEntryWatch(true); // runs async in background -- force=true bypasses daily guard
    res.writeHead(200); res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (req.method === 'GET' && url === '/api/entry-watch-status') {
    const total = CONFIG.entryWatchlist.length;
    const count = entryResults.length;
    const done  = !entryWatchRunning && count > 0;
    res.writeHead(200); res.end(JSON.stringify({ done, count, total }));
    return;
  }

  if (req.method === 'POST' && url === '/api/lookup') {
    const b = await parseBody(req);
    const ticker = (b.ticker||'').toUpperCase().replace(/[^A-Z.]/g,'');
    if (!ticker) {
      res.writeHead(400, {'Content-Type':'application/json'});
      res.end(JSON.stringify({ error: 'No ticker provided' }));
      return;
    }
    if (!CONFIG.anthropicKey) {
      res.writeHead(400, {'Content-Type':'application/json'});
      res.end(JSON.stringify({ error: 'ANTHROPIC_API_KEY not set' }));
      return;
    }
    // Run async, return immediately -- client polls for result
    lookupTicker(ticker);
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify({ message: 'Lookup started for ' + ticker }));
    return;
  }

  if (req.method === 'GET' && url === '/api/lookup-result') {
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify(lastLookupResult));
    return;
  }
  if (req.method === 'POST' && url === '/api/uoa') {
    if (CONFIG.tradierToken) scanUOA();
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify({ message: 'UOA scan started' }));
    return;
  }
  if (req.method === 'POST' && url === '/api/market-uoa') {
    if (CONFIG.tradierToken) scanMarketWideUOA();
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify({ message: 'Market-wide UOA scan started' }));
    return;
  }
  if (req.method === 'POST' && url === '/api/test-pushover') {
    const result = await sendPushover(
      'SIGNAL Scanner Test',
      'Your Pushover alerts are working! Hourly scans and UOA whale alerts will appear here.',
      0
    );
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify(result));
    return;
  }
  if (req.method === 'POST' && url === '/api/watchlist/add') {
    const b = await parseBody(req);
    const t = (b.ticker||'').toUpperCase().replace(/[^A-Z.]/g,'');
    if (t && !CONFIG.watchlist.includes(t)) { CONFIG.watchlist.push(t); saveSettings(); }
    res.writeHead(200, {'Content-Type':'application/json'}); res.end(JSON.stringify({ok:true})); return;
  }
  if (req.method === 'POST' && url === '/api/watchlist/remove') {
    const b = await parseBody(req);
    CONFIG.watchlist = CONFIG.watchlist.filter(function(t) { return t !== b.ticker; });
    saveSettings();
    res.writeHead(200, {'Content-Type':'application/json'}); res.end(JSON.stringify({ok:true})); return;
  }
  if (req.method === 'POST' && url === '/api/watchlist/clear') {
    CONFIG.watchlist = [];
    saveSettings();
    res.writeHead(200, {'Content-Type':'application/json'}); res.end(JSON.stringify({ok:true})); return;
  }
  if (req.method === 'POST' && url === '/api/settings') {
    const b = await parseBody(req);
    ['alertThreshold','bearAlertThreshold','volThreshold','timeframe','cronSchedule','marketWideUOA','uoaMinScore'].forEach(function(k) {
      if (b[k] !== undefined) CONFIG[k] = b[k];
    });
    saveSettings();
    if (b.cronSchedule) startScheduler();
    res.writeHead(200, {'Content-Type':'application/json'}); res.end(JSON.stringify({ok:true})); return;
  }

  if (req.method === 'GET' && url === '/api/allstars') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ alerts: lastAllStars, history: allStarsHistory, ts: new Date().toISOString() }));
    return;
  }

  if (req.method === 'GET' && url.startsWith('/api/optflow')) {
    // Parse query string -- use full req.url to avoid any url-rewriting issues
    const rawUrl = req.url || url;
    const qIdx  = rawUrl.indexOf('?');
    const qs    = new URLSearchParams(qIdx >= 0 ? rawUrl.slice(qIdx + 1) : '');
    const sym   = (qs.get('symbol') || '').toUpperCase().replace(/[^A-Z.]/g,'');
    const exp   = qs.get('exp') || '';
    const minVol = parseInt(qs.get('minvol') || '10', 10);
    const type   = qs.get('type') || 'all';
    log('info', 'optflow request: sym=' + sym + ' exp=' + exp + ' type=' + type + ' minvol=' + minVol + ' rawUrl=' + rawUrl.slice(0,120));
    if (!sym) { res.writeHead(400, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'symbol required -- parsed: '+JSON.stringify(Object.fromEntries(qs))})); return; }
    if (!CONFIG.tradierToken) { res.writeHead(400, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'Tradier token not set in Railway env vars (TRADIER_TOKEN)'})); return; }
    try {
      // If no expiration given, fetch the nearest one
      let expiration = exp;
      if (!expiration) {
        const expRes = await fetch('https://api.tradier.com/v1/markets/options/expirations?symbol=' + sym + '&includeAllRoots=true', {
          headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' }
        });
        const expData = await expRes.json();
        const dates = expData.expirations && expData.expirations.date;
        if (!dates) throw new Error('No expirations found for ' + sym);
        const list = Array.isArray(dates) ? dates : [dates];
        expiration = list[0];
      }
      // Fetch the chain
      const chainRes = await fetch('https://api.tradier.com/v1/markets/options/chains?symbol=' + sym + '&expiration=' + expiration + '&greeks=true', {
        headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' }
      });
      const chainData = await chainRes.json();
      let opts = chainData.options && chainData.options.option;
      if (!opts) throw new Error('No chain data for ' + sym + ' ' + expiration);
      if (!Array.isArray(opts)) opts = [opts];
      // Filter by type and minimum volume
      let filtered = opts.filter(function(o) {
        if (type === 'call' && o.option_type !== 'call') return false;
        if (type === 'put'  && o.option_type !== 'put')  return false;
        return (o.volume || 0) >= minVol;
      });
      // Sort by volume descending
      filtered.sort(function(a, b) { return (b.volume || 0) - (a.volume || 0); });
      // Shape the response
      const contracts = filtered.map(function(o) {
        const mid = (o.bid && o.ask) ? ((parseFloat(o.bid) + parseFloat(o.ask)) / 2) : null;
        const premiumUSD = mid && o.volume ? Math.round(mid * o.volume * 100) : null;
        return {
          symbol:       o.symbol,
          type:         o.option_type,
          strike:       o.strike,
          expiration:   o.expiration_date || expiration,
          last:         o.last,
          bid:          o.bid,
          ask:          o.ask,
          mid:          mid ? parseFloat(mid.toFixed(2)) : null,
          volume:       o.volume || 0,
          openInterest: o.open_interest || 0,
          volOiRatio:   o.open_interest > 0 ? parseFloat((o.volume / o.open_interest).toFixed(2)) : null,
          premiumUSD:   premiumUSD,
          iv:           o.greeks && o.greeks.smv_vol ? parseFloat((o.greeks.smv_vol * 100).toFixed(1)) : null,
          delta:        o.greeks && o.greeks.delta   ? parseFloat(o.greeks.delta.toFixed(3))           : null,
          tradeDate:    o.trade_date || null,
          prevVolume:   o.prevday_volume || 0,
        };
      });
      // Also fetch all available expirations so UI can offer a picker
      let allExps = [];
      try {
        const eRes = await fetch('https://api.tradier.com/v1/markets/options/expirations?symbol=' + sym + '&includeAllRoots=true', {
          headers: { 'Authorization': 'Bearer ' + CONFIG.tradierToken, 'Accept': 'application/json' }
        });
        const eData = await eRes.json();
        const eDates = eData.expirations && eData.expirations.date;
        if (eDates) allExps = Array.isArray(eDates) ? eDates : [eDates];
      } catch(e) {}
      res.writeHead(200, {'Content-Type':'application/json'});
      res.end(JSON.stringify({ symbol: sym, expiration, contracts, allExps, count: contracts.length }));
    } catch(e) {
      log('warn', 'optflow error: ' + e.message);
      res.writeHead(500, {'Content-Type':'application/json'});
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  res.writeHead(200, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store, no-cache, must-revalidate, proxy-revalidate','Pragma':'no-cache','Expires':'0','Surrogate-Control':'no-store','Vary':'*'});
  try {
    res.end(renderHTML());
  } catch(renderErr) {
    log('err', 'renderHTML crashed: ' + renderErr.message + ' | ' + (renderErr.stack||'').split('\n').slice(0,3).join(' | '));
    res.end('<html><body style="background:#0a1520;color:#ff2d55;font-family:monospace;padding:40px"><h2>RENDER ERROR</h2><pre>' + renderErr.message + '\n' + (renderErr.stack||'').slice(0,500) + '</pre></body></html>');
  }

}).listen(PORT, '0.0.0.0', function() {
  log('info', 'Server on port ' + PORT);
  log('info', 'Token check -- Tradier: ' + (CONFIG.tradierToken ? 'SET (' + CONFIG.tradierToken.slice(0,6) + '...)' : '*** MISSING ***') + ' | Alpaca: ' + (CONFIG.alpacaKey ? 'SET' : '*** MISSING ***') + ' | Anthropic: ' + (CONFIG.anthropicKey ? 'SET' : '*** MISSING ***'));
});

// \\u2500\\u2500\\u2500 START \\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500\\u2500
log('info', 'SIGNAL starting -- ' + CONFIG.watchlist.length + ' tickers | threshold: ' + CONFIG.alertThreshold + '+ bull | ' + CONFIG.bearAlertThreshold + '+ bear');
log('info', 'API key:    ' + (CONFIG.anthropicKey ? CONFIG.anthropicKey.slice(0,16)+'...' : 'NOT SET'));
log('info', 'Pushover:   ' + (CONFIG.pushoverUser ? CONFIG.pushoverUser.slice(0,8)+'...' : 'NOT SET'));
log('info', 'Polygon:    ' + (CONFIG.polygonKey   ? CONFIG.polygonKey.slice(0,8)+'...'   : 'NOT SET'));
log('info', 'Tradier:    ' + (CONFIG.tradierToken  ? CONFIG.tradierToken.slice(0,8)+'...'  : 'NOT SET -- P/C ratio disabled'));
startScheduler();
startUOAScheduler();
setTimeout(function() { fetchMarketHealth(); }, 3000);
// runScan() removed from startup -- hammers APIs on every deploy. Use RUN SCAN button or scheduled cron.
