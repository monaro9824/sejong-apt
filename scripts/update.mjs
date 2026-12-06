// 실거래 데이터 자동 수집 — GitHub Actions가 매일 새벽 실행해요.
// 국토교통부 아파트 매매·전월세 실거래가(공공데이터포털)를 받아 data/<지역코드>.json 으로 저장하고,
// 카카오 로컬 API로 단지 위치를 찾아 data/geo.json 에 모아 둬요.
// 필요한 비밀값: MOLIT_KEY(공공데이터포털 인증키), KAKAO_REST_KEY(카카오 REST API 키)
import fs from 'node:fs/promises';
import path from 'node:path';

const MOLIT_KEY = process.env.MOLIT_KEY;
const KAKAO_KEY = process.env.KAKAO_REST_KEY;
if (!MOLIT_KEY) { console.error('MOLIT_KEY 비밀값이 없어요'); process.exit(1); }
const DATA = path.resolve(process.env.DATA_DIR || 'data'); // Actions에서는 data 브랜치 작업 폴더

// ---- 지역
const SEOUL = ['종로구:11110','중구:11140','용산구:11170','성동구:11200','광진구:11215','동대문구:11230','중랑구:11260','성북구:11290','강북구:11305','도봉구:11320','노원구:11350','은평구:11380','서대문구:11410','마포구:11440','양천구:11470','강서구:11500','구로구:11530','금천구:11545','영등포구:11560','동작구:11590','관악구:11620','서초구:11650','강남구:11680','송파구:11710','강동구:11740'];
const DJ = ['동구:30110','중구:30140','서구:30170','유성구:30200','대덕구:30230'], CJ = ['상당구:43111','서원구:43112','흥덕구:43113','청원구:43114'];
const GU = [{ code: '36110', q: '세종', addr: ['세종'] },
  ...DJ.map(s => { const [g, c] = s.split(':'); return { code: c, q: `대전 ${g}`, addr: ['대전', g] }; }),
  ...CJ.map(s => { const [g, c] = s.split(':'); return { code: c, q: `청주 ${g}`, addr: ['청주', g] }; }),
  ...SEOUL.map(s => { const [g, c] = s.split(':'); return { code: c, q: `서울 ${g}`, addr: ['서울', g] }; })];
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null; // 시험용: 일부 지역만

// ---- 기간: 한국 시간 기준 이번 달 포함 최근 24개월
const kst = new Date(Date.now() + 9 * 3600e3);
const MONTHS = Array.from({ length: 24 }, (_, i) => { const d = new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth() - 23 + i, 1)); return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`; });
const FULL = process.env.FULL === '1' || kst.getUTCDate() === 1; // 매달 1일엔 최근 12개월을 다시 받아 늦은 해제·신고 반영
const refreshFrom = FULL ? 12 : 21; // 이 인덱스부터는 다시 받기

// ---- 유틸
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tag = (x, t) => { const m = x.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)); return m ? m[1].trim() : ''; };
const num = s => +String(s).replace(/,/g, '') || 0;
const BASE = process.env.MOLIT_BASE || 'https://apis.data.go.kr'; // 시험용으로 바꿀 수 있음
const URLS = { t: `${BASE}/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev`, r: `${BASE}/1613000/RTMSDataSvcAptRent/getRTMSDataSvcAptRent` };
let calls = 0;
async function getText(url, tries = 4) {
  for (let k = 0; k < tries; k++) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(30000) }); calls++; const t = await r.text(); if (r.ok || /SERVICE_KEY|LIMITED/.test(t)) return t; }
    catch (e) { if (k === tries - 1) throw e; }
    await sleep(1500 * (k + 1));
  }
  throw new Error('응답 없음 ' + url.replace(MOLIT_KEY, '***'));
}
async function fetchMonth(code, ym, kind) {
  const rows = []; let page = 1;
  while (true) {
    const tx = await getText(`${URLS[kind]}?serviceKey=${MOLIT_KEY}&LAWD_CD=${code}&DEAL_YMD=${ym}&numOfRows=1000&pageNo=${page}`);
    if (/SERVICE_KEY_IS_NOT_REGISTERED|SERVICE_ACCESS_DENIED/.test(tx)) throw new Error(`인증키 오류(${kind})`);
    if (/LIMITED_NUMBER_OF_SERVICE_REQUESTS/.test(tx)) throw new Error('일일 호출 한도 초과');
    const rc = tag(tx, 'resultCode'); if (rc && !/^0+$/.test(rc)) throw new Error(`API 오류 ${rc} ${tag(tx, 'resultMsg')}`);
    const total = +tag(tx, 'totalCount') || 0; const items = tx.match(/<item>[\s\S]*?<\/item>/g) || [];
    for (const it of items) {
      const seq = tag(it, 'aptSeq'), nm = tag(it, 'aptNm'), umd = tag(it, 'umdNm'), by = +tag(it, 'buildYear') || 0, ar = Math.round(num(tag(it, 'excluUseAr')) * 100) / 100, day = +tag(it, 'dealDay'), fl = +tag(it, 'floor') || 0;
      if (kind === 't') { if (tag(it, 'cdealType')) continue; rows.push([seq, nm, umd, by, ar, num(tag(it, 'dealAmount')), day, fl]); }
      else rows.push([seq, nm, umd, by, ar, num(tag(it, 'deposit')), num(tag(it, 'monthlyRent')), day, fl, tag(it, 'contractType') === '갱신' ? 1 : 0]);
    }
    if (page * 1000 >= total || !items.length) break; page++;
  }
  return rows;
}
async function pool(jobs, n, fn) { const q = [...jobs]; await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); })); }
const readJSON = async (f, d) => { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return d; } };

// ---- 1) 실거래 수집
await fs.mkdir(DATA, { recursive: true });
const meta = { updated: new Date().toISOString(), months: MONTHS, regions: {} };
const regions = ONLY ? GU.filter(g => ONLY.includes(g.code)) : GU;
const allCx = [];
let fatal = null;
for (const g of regions) {
  const file = path.join(DATA, `${g.code}.json`);
  const st = await readJSON(file, { cx: [], m: {} });
  for (const k of Object.keys(st.m)) if (!MONTHS.includes(k)) delete st.m[k];
  const idx = new Map(st.cx.map((c, i) => [c[0] || c[1] + '|' + c[2], i]));
  const cxi = (seq, nm, umd, by) => { const k = seq || nm + '|' + umd; let i = idx.get(k); if (i == null) { i = st.cx.length; st.cx.push([seq, nm, umd, by]); idx.set(k, i); } else if (by && !st.cx[i][3]) st.cx[i][3] = by; return i; };
  const jobs = [];
  MONTHS.forEach((ym, i) => { const e = st.m[ym] || (st.m[ym] = {}); for (const kind of ['t', 'r']) if (!e[kind] || i >= refreshFrom) jobs.push([ym, kind]); });
  let fails = 0;
  await pool(jobs, 6, async ([ym, kind]) => {
    if (fatal) return;
    try { const rows = await fetchMonth(g.code, ym, kind); const e = st.m[ym];
      if (kind === 't') e.t = rows.map(r => [cxi(r[0], r[1], r[2], r[3]), r[4], r[5], r[6], r[7]]);
      else e.r = rows.map(r => [cxi(r[0], r[1], r[2], r[3]), r[4], r[5], r[6], r[7], r[8], r[9]]);
    } catch (e) { fails++; if (/인증키|한도/.test(e.message)) fatal = e.message; else console.warn(g.code, ym, kind, e.message); }
  });
  if (fatal) break;
  await fs.writeFile(file, JSON.stringify(st));
  const nT = MONTHS.reduce((s, ym) => s + ((st.m[ym] && st.m[ym].t) || []).length, 0), nR = MONTHS.reduce((s, ym) => s + ((st.m[ym] && st.m[ym].r) || []).length, 0);
  meta.regions[g.code] = { trades: nT, rents: nR, complexes: st.cx.length, fails };
  st.cx.forEach(c => allCx.push({ g, key: `${g.code}|${c[0] || c[1] + '|' + c[2]}`, nm: c[1], umd: c[2] }));
  console.log(`${g.q}: 매매 ${nT}건, 전월세 ${nR}건, 단지 ${st.cx.length}곳${fails ? `, 실패 ${fails}` : ''} (누적 호출 ${calls})`);
}
if (fatal) { console.error('중단:', fatal); process.exit(1); }

// ---- 2) 단지 위치(카카오 로컬 키워드 검색)
const geoFile = path.join(DATA, 'geo.json');
const geo = await readJSON(geoFile, {});
if (KAKAO_KEY) {
  const retryMiss = FULL; // 매달 1일엔 못 찾았던 단지 다시 시도
  const todo = allCx.filter(c => !(c.key in geo) || (retryMiss && geo[c.key] === 0));
  let found = 0, kerr = 0;
  const ask = async q => { const r = await fetch(`https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(q)}&size=15`, { headers: { Authorization: `KakaoAK ${KAKAO_KEY}` }, signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error('kakao ' + r.status); return (await r.json()).documents || []; };
  await pool(todo, 4, async c => {
    if (kerr > 20) return;
    const base = c.nm.replace(/\(.*?\)/g, ' ').replace(/\s+/g, ' ').trim(); const bd = c.umd.split(' ')[0]; const area = /[동가로]$/.test(bd) ? bd : c.umd.split(' ').slice(-1)[0];
    let hit = null;
    try { for (const q of [`${c.g.q} ${area} ${base}`, `${c.g.q} ${base} 아파트`, `${c.g.q} ${c.nm}`]) { const ok = (await ask(q)).filter(x => c.g.addr.every(a => (x.address_name || '').includes(a))); hit = ok.find(x => /아파트|주거시설/.test(x.category_name)) || ok[0]; await sleep(50); if (hit) break; } }
    catch (e) { kerr++; return; }
    geo[c.key] = hit ? [+(+hit.x).toFixed(5), +(+hit.y).toFixed(5)] : 0; if (hit) found++;
  });
  console.log(`단지 위치: 새로 ${todo.length}곳 중 ${found}곳 찾음${kerr ? `, 오류 ${kerr}` : ''}`);
  await fs.writeFile(geoFile, JSON.stringify(geo));
} else console.log('KAKAO_REST_KEY 없음 — 단지 위치 찾기는 건너뜀');

// ---- 3) 요약
const old = await readJSON(path.join(DATA, 'meta.json'), {});
meta.regions = { ...(old.regions || {}), ...meta.regions };
await fs.writeFile(path.join(DATA, 'meta.json'), JSON.stringify(meta, null, 1));
console.log(`끝: 국토부 API 호출 ${calls}회`);
