// 자료 날짜 갱신과 종목 추가 (로드맵 G2). 실행 목록은 tools/lib/update-runs.mjs, 순서대로 쌓인다.
//
//   node tools/update-data.mjs --fetch    마지막 실행의 공급자 원문만 받아 data/updates/{run}/raw 에 보존 (이미 있으면 다시 받지 않음)
//   node tools/update-data.mjs            보존된 원문으로 계산만 하고 마지막 실행 결과를 보여줌 (파일을 쓰지 않음)
//   node tools/update-data.mjs --apply    모든 실행을 처음부터 차례로 적용해 종목 파일·목록·실행별 보고서를 씀
//   node tools/update-data.mjs --check    같은 계산으로 다시 만들어 지금 파일과 바이트 단위로 비교
//
// 출발점은 첫 갱신 전 파일이다. 종목 파일의 updates 를 지우면 되살아난다(stripUpdates). 첫 갱신에서 새로 넣은 종목(added)은
// 그 실행의 원문으로 다시 만든다. 그래서 --apply 를 몇 번 실행해도 결과가 같다.
// 과거 가격이 바뀐 종목(분할 등)과 대조에 실패한 종목은 덧붙이지 않고 그 실행 보고서의 stopped 에 남긴다. 다음 실행에서 다시 대조한다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { parseNaver } from './lib/recovery.mjs';
import { parseYahooAny, appendStock, newStock, stripUpdates, packStock, expandStock } from './lib/update.mjs';
import { RUNS } from './lib/update-runs.mjs';

const FULL_FROM = '2015-01-01', BACK = 60;
const root = fileURLToPath(new URL('../', import.meta.url));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const fileOf = (t) => path.join(root, 'data/stocks', t.replace(/\^/g, '_') + '.json');
const rawDirOf = (run) => path.join(root, 'data/updates', run.run, 'raw');
const stemOf = (run, p, t, from) => `${p}-${t.replace(/\^/g, '_')}-${from}-${run.to}`;
const args = process.argv.slice(2);
if (args.some((a) => !['--fetch', '--apply', '--check'].includes(a)) || args.length > 1) throw new Error('지원 옵션: --fetch, --apply, --check 중 하나');
const mode = args[0]?.slice(2) || 'dry';
const index = JSON.parse(fs.readFileSync(path.join(root, 'data/stocks/index.json'), 'utf8'));
const readRaw = (t) => JSON.parse(fs.readFileSync(fileOf(t), 'utf8'));
const isKrStock = (e) => e.market === 'KR' && (e.type || 'stock') === 'stock';
/** 덧붙일 원문의 시작일: 실행에 정해 두었으면 그 날, 아니면 저장된 마지막 60봉의 첫날 */
const fromOf = (run, base) => run.appendFrom || base.candles[Math.max(0, base.candles.length - BACK)].date;

function source(run, provider, ticker, from) {
  const stem = stemOf(run, provider, ticker, from), dir = rawDirOf(run);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, stem + '.json'), 'utf8'));
  const bytes = gunzipSync(fs.readFileSync(path.join(dir, meta.rawFile)));
  if (sha(bytes) !== meta.sha256 || meta.ticker !== ticker || meta.provider !== provider) throw new Error('원문 해시·식별자 불일치: ' + stem);
  return { meta, text: bytes.toString('utf8') };
}
const sourcesOf = (run, list) => list.map(({ provider, url, retrievedAt, bytes, sha256, rawFile }) => ({ provider, url, retrievedAt, bytes, sha256, rawFile: `data/updates/${run.run}/raw/${rawFile}` }));

/** 출발점: 첫 갱신 전 종목(added 가 없는 파일)을 지금 목록 순서대로 */
function startState() {
  const order = [], state = new Map();
  for (const e of index) {
    const raw = readRaw(e.ticker);
    if (raw.added) continue;
    const base = stripUpdates(raw), s = expandStock(base);
    order.push(e.ticker);
    state.set(e.ticker, { raw: base, entry: { ...e, to: s.candles.at(-1).date, count: s.candles.length } });
  }
  return { order, state };
}

/** 실행 하나를 state 위에 적용한다. 반환: 실행 보고서 */
function applyRun(run, order, state) {
  const report = { run: run.run, until: run.until, appended: [], unchanged: [], stopped: [], added: [], addedQuarantined: [] };
  for (const t of [...order]) {
    const st = state.get(t), base = expandStock(st.raw), last = base.candles.at(-1).date, from = fromOf(run, base);
    const y = source(run, 'yahoo', t, from), n = isKrStock(st.entry) ? source(run, 'naver', t, from) : null;
    const r = appendStock(base, parseYahooAny(y.text, t), n ? parseNaver(n.text) : null, run.until);
    if (r.status === 'stop') { report.stopped.push({ ticker: t, name: st.entry.name, baseTo: last, reason: r.reason }); continue; }
    if (r.status === 'none') { report.unchanged.push(t); continue; }
    const count = base.candles.length + r.added.length, to = r.added.at(-1).date;
    const update = { run: run.run, baseTo: last, baseCount: base.candles.length, to, added: r.added.length, sources: sourcesOf(run, [y.meta, ...(n ? [n.meta] : [])]), ...r.detail };
    st.raw = { ...st.raw, candles: [...st.raw.candles, ...r.added.map((c) => st.raw.fields.map((k) => c[k]))], updates: [...(st.raw.updates || []), update] };
    st.entry = { ...st.entry, to, count };
    report.appended.push({ ticker: t, from: r.added[0].date, to, added: r.added.length, ...r.detail });
  }
  // 새 종목: 국내는 마지막 국내 종목 뒤에, 미국은 마지막 미국 종목 뒤에 넣는다.
  const lastOf = (m) => order.map((t) => state.get(t).entry).map((e) => e.market === m && (e.type || 'stock') === 'stock').lastIndexOf(true);
  const inserts = { KR: [], US: [] };
  for (const meta of run.additions) {
    const y = source(run, 'yahoo', meta.ticker, FULL_FROM), n = meta.market === 'KR' ? source(run, 'naver', meta.ticker, FULL_FROM) : null;
    const r = newStock(meta, parseYahooAny(y.text, meta.ticker), n ? parseNaver(n.text) : null, run.until, run.recoverTo || run.until);
    const added = { run: run.run, policy: meta.market === 'KR' ? '두 공급자 대조(복구 정책과 같은 recoverStock)' : 'Yahoo 하나. 두 번째 공급자 대조 없음',
      sources: sourcesOf(run, [y.meta, ...(n ? [n.meta] : [])]), ...r.detail };
    const packed = packStock({ ticker: meta.ticker, name: meta.name, market: meta.market, currency: meta.currency, type: 'stock', candles: r.stock.candles,
      ...(r.stock.dataQuality ? { dataQuality: r.stock.dataQuality } : {}) }, {});
    const c = r.stock.candles;
    state.set(meta.ticker, { raw: { ticker: packed.ticker, name: packed.name, market: packed.market, currency: packed.currency, type: packed.type, format: 2, fields: packed.fields,
      candles: packed.candles, ...(packed.dataQuality ? { dataQuality: packed.dataQuality } : {}), added },
      entry: { ticker: meta.ticker, name: meta.name, market: meta.market, type: 'stock', from: c[0].date, to: c.at(-1).date, count: c.length } });
    inserts[meta.market].push(meta.ticker);
    (r.quality.eligible ? report.added : report.addedQuarantined).push({ ticker: meta.ticker, name: meta.name, from: c[0].date, to: c.at(-1).date, count: c.length,
      ...(r.quality.eligible ? {} : { issues: r.quality.issues.length, sourceConcerns: r.quality.sourceConcerns.length }) });
  }
  for (const m of ['US', 'KR']) if (inserts[m].length) { const k = lastOf(m); order.splice(k + 1, 0, ...inserts[m]); }
  return report;
}

const summaryOf = (r) => ({ run: r.run, until: r.until, appended: r.appended.length, unchanged: r.unchanged.length, stopped: r.stopped.length,
  barsAdded: r.appended.reduce((a, x) => a + x.added, 0), added: r.added.length, addedQuarantined: r.addedQuarantined.length });
const reportBody = (r) => JSON.stringify({ summary: summaryOf(r), ...r }, null, 1) + '\n';

if (mode === 'fetch') {
  // 앞 실행까지 적용한 상태에서, 마지막 실행에 필요한 원문만 받는다.
  const { order, state } = startState();
  for (const run of RUNS.slice(0, -1)) applyRun(run, order, state);
  const run = RUNS.at(-1), dir = rawDirOf(run), wants = [];
  for (const t of order) {
    const st = state.get(t), from = fromOf(run, expandStock(st.raw));
    wants.push(['yahoo', t, from]); if (isKrStock(st.entry)) wants.push(['naver', t, from]);
  }
  for (const a of run.additions) { wants.push(['yahoo', a.ticker, FULL_FROM]); if (a.market === 'KR') wants.push(['naver', a.ticker, FULL_FROM]); }
  fs.mkdirSync(dir, { recursive: true });
  let failed = 0, got = 0;
  for (const [provider, ticker, from] of wants) {
    const stem = stemOf(run, provider, ticker, from), manifest = path.join(dir, stem + '.json');
    if (fs.existsSync(manifest)) continue;
    let url;
    if (provider === 'naver') {
      url = new URL('https://api.finance.naver.com/siseJson.naver');
      url.search = new URLSearchParams({ symbol: ticker.split('.')[0], requestType: '1', startTime: from.replaceAll('-', ''), endTime: run.to.replaceAll('-', ''), timeframe: 'day' });
    } else {
      url = new URL('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(ticker));
      url.search = new URLSearchParams({ period1: String(Date.parse(from) / 1000), period2: String(Date.parse(run.to) / 1000 + 86400), interval: '1d', events: 'splits,div', includeAdjustedClose: 'true' });
    }
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.naver.com/' }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > 5_000_000 || bytes.length < 20) throw new Error('응답 크기 오류');
      fs.writeFileSync(path.join(dir, stem + '.txt.gz'), gzipSync(bytes, { level: 9 }), { flag: 'wx' });
      fs.writeFileSync(manifest, JSON.stringify({ provider, ticker, url: url.href, retrievedAt: new Date().toISOString(), requestedFrom: from, requestedTo: run.to,
        bytes: bytes.length, sha256: sha(bytes), rawFile: stem + '.txt.gz', contentType: res.headers.get('content-type') }, null, 2) + '\n', { flag: 'wx' });
      got++;
    } catch (e) { failed++; console.error(`${provider} ${ticker}: 실패 (${e.message})`); }
    await new Promise((r) => setTimeout(r, 300));
  }
  console.log(`${run.run}: 원문 ${got}건 받음${failed ? `, 실패 ${failed}건. 다시 실행하면 받지 못한 것만 받습니다.` : ''}`);
  process.exit(failed ? 1 : 0);
}

const { order, state } = startState(), reports = RUNS.map((run) => applyRun(run, order, state));
const outputs = order.map((t) => ({ t, body: JSON.stringify(state.get(t).raw) + '\n' }));
const indexBody = JSON.stringify(order.map((t) => state.get(t).entry)) + '\n';

if (mode === 'check') {
  for (const o of outputs) if (fs.readFileSync(fileOf(o.t), 'utf8') !== o.body) throw new Error('갱신 재현 불일치: ' + o.t);
  if (fs.readFileSync(path.join(root, 'data/stocks/index.json'), 'utf8') !== indexBody) throw new Error('종목 목록 재현 불일치');
  for (const r of reports) if (fs.readFileSync(path.join(root, 'data/updates', r.run, 'report.json'), 'utf8') !== reportBody(r)) throw new Error('갱신 보고서 재현 불일치: ' + r.run);
  console.log(`첫 갱신 전 파일 + 보존 원문 → 실행 ${reports.length}개를 차례로 적용한 종목 파일·목록·보고서 재현 일치`);
} else if (mode === 'apply') {
  for (const o of outputs) {
    const target = fileOf(o.t);
    if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === o.body) continue;
    fs.writeFileSync(target + '.update.tmp', o.body, { flag: 'wx' }); fs.renameSync(target + '.update.tmp', target);
  }
  fs.writeFileSync(path.join(root, 'data/stocks/index.json'), indexBody);
  for (const r of reports) fs.writeFileSync(path.join(root, 'data/updates', r.run, 'report.json'), reportBody(r));
  console.log('적용 완료. 탐지·교재·평가를 다시 만들어야 합니다.');
}
const lastReport = reports.at(-1);
console.log(JSON.stringify(summaryOf(lastReport), null, 2));
for (const s of lastReport.stopped) console.log('멈춤:', s.ticker, s.name, '-', s.reason);
for (const s of lastReport.addedQuarantined) console.log('추가했지만 격리:', s.ticker, s.name, `오류 ${s.issues}, 출처 문제 ${s.sourceConcerns}`);
