// EBSi 풀서비스 문항 통계 → Cloudflare D1 'ebsi' (모의고사 앱·엑셀과 연결하지 않는 독립 DB).
// 범위: 2024.3.28부터 2015 개정 고3 + 2022 개정 전 학년(입학연도 = 시행연도 − 학년 + 1 ≥ 2025).
// 시험지(paperId)마다 ① 오답노트 표 = 전 문항 배점·정답·①~⑤ 선택률 ② 오답률 TOP15 = 단답형 오답률 보충·객관식 검산
// ③ 분류별 분석 = 단원(대 > 소). 2015 고3 국어 1~34·수학 1~22는 선택과목 시험지끼리 같으면 subject='공통' 한 행.
// 사용: node tools/ebsi_db.mjs <out.sql> [irecord ...]   → npx wrangler d1 execute ebsi --remote --file <out.sql>
//       irecord(예 202403283)를 주면 그 회차만. 같은 키는 덮어쓰므로 다시 돌려도 된다.
import fs from 'node:fs';
import { tableRows, num, parseUnits, parseWrongRate, AREA2SUBJ } from '../src/ebs.js';

const BASE = 'https://www.ebsi.co.kr/ebs/xip/xipa';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/128.0 Safari/537.36';
const COMMON = { 국어: 34, 수학: 22 };          // 2015 고3 공통 문항 끝 번호
const TOTAL = { 국어: 100, 수학: 100, 영어: 100, 한국사: 50, 사회: 50, 과학: 50 };

async function post(path, data, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(BASE + path, { method: 'POST', body: new URLSearchParams(data),
        headers: { 'User-Agent': UA, 'content-type': 'application/x-www-form-urlencoded' } });
      if (!r.ok) throw new Error(`EBSi ${r.status} ${path}`);
      const t = await r.text();
      await new Promise(res => setTimeout(res, 300));
      return t;
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise(res => setTimeout(res, 2000 * i));
    }
  }
}
const list = async (path, data) => JSON.parse(await post(path, data)).result ?? [];

// 오답노트 표: [문항, 배점, 정답, 내답, 정오, ①~⑤ | '주관식']. 로그인 없이 부르면 내답·정오는 비어 있다.
export const parseNote = html => tableRows(html).filter(c => c.length >= 6 && /^\d+$/.test(c[0])).map(c => {
  const sel = [5, 6, 7, 8, 9].map(i => num(c[i]));
  return { q_no: +c[0], points: num(c[1]), answer: c[2], q_type: sel.some(v => v != null) ? 'MC' : 'SA', c: sel };
});

async function paper(irecord, pid, warn, tag) {
  const note = parseNote(await post('/retrieveWrongAnswerNoteList.ajax', { irecord, paperId: pid, isCorrect: '' }));
  const top = Object.fromEntries(parseWrongRate(await post('/retrieveWrongAnswerRateList.ajax', { paperId: pid })).map(t => [t.q_no, t.wrong_rate]));
  const uh = await post('/retrieveAnlyEaClsfnList.ajax', { order: 'odrStqestCo', paperId: pid }), units = parseUnits(uh);
  if (!note.length) warn(`${tag}: 오답노트 표 비어 있음`);
  const miss = note.filter(n => !units[n.q_no]).map(n => n.q_no);
  if (miss.length) warn(`${tag}: 단원 분류 없음 ${miss.length}/${note.length}문항` + (uh.includes('분류 작업이 진행 중') ? ' (EBSi: 분류 작업 진행 중)' : ` (${miss.join(',')}번)`));
  return note.map(n => {
    let wr = top[n.q_no] ?? null;
    if (n.q_type === 'MC' && /^[1-5]$/.test(n.answer) && n.c[n.answer - 1] != null) {
      const calc = Math.round((100 - n.c[n.answer - 1]) * 10) / 10;
      if (wr != null && Math.abs(wr - calc) > 0.15) warn(`${tag} ${n.q_no}번: 오답률 TOP15 ${wr} ≠ 계산 ${calc}`);
      wr = calc;
    }
    const [major, ...rest] = (units[n.q_no] ?? '').split(' > ');
    return { q_no: n.q_no, q_type: n.q_type, answer: n.answer, points: n.points, wrong_rate: wr,
      c1: n.c[0], c2: n.c[1], c3: n.c[2], c4: n.c[3], c5: n.c[4], unit_major: major || null, unit_minor: rest.join(' > ') || null };
  });
}

// 회차 하나 → 행 목록. code = YYYYMMDD + 학년.
async function exam(code, month, warn) {
  const year = +code.slice(0, 4), grade = +code[8];
  const meta = { curriculum: year - grade + 1 >= 2025 ? '2022' : '2015', exam_date: `${code.slice(0, 4)}-${code.slice(4, 6)}-${code.slice(6, 8)}`,
    exam_month: +month, exam_type: grade === 3 && +month === 11 ? '수능' : grade === 3 && [6, 9].includes(+month) ? '모평' : '학평', grade };
  const rows = [];
  for (const [ar, area] of Object.entries(AREA2SUBJ)) {
    const subs = await list('/retrieveWrongAnswerRateSubjList.ajax', { year, targetCd: `D${grade}00`, irecord: code, arOrd: ar });
    const papers = [];
    for (const s of subs) {
      const tag = `${code} ${s.value}`, items = await paper(code, s.code, warn, tag);
      const sum = items.reduce((a, r) => a + (r.points ?? 0), 0);
      if (sum !== TOTAL[area]) warn(`${tag}: 배점 합 ${sum} (기대 ${TOTAL[area]})`);
      papers.push({ subject: s.value, items });
    }
    const end = papers.length > 1 ? COMMON[area] ?? 0 : 0;
    const same = r => JSON.stringify({ ...r, wrong_rate: undefined });
    for (let q = 1; q <= end; q++) {   // 공통 문항: 시험지끼리 같으면 한 행으로 (단답형 오답률은 TOP15에 든 시험지 것)
      const its = papers.map(p => p.items.find(r => r.q_no === q));
      if (its.some(r => !r) || new Set(its.map(same)).size > 1) { warn(`${code} ${area} ${q}번: 공통 문항인데 선택과목별로 다름 → 따로 저장`); continue; }
      rows.push({ ...meta, area, subject: '공통', ...its[0], wrong_rate: its.map(r => r.wrong_rate).find(v => v != null) ?? null });
      for (const p of papers) p.items = p.items.filter(r => r.q_no !== q);
    }
    for (const p of papers) rows.push(...p.items.map(r => ({ ...meta, area, subject: p.subject, ...r })));
  }
  return rows;
}

const COLS = ['curriculum', 'exam_date', 'exam_month', 'exam_type', 'grade', 'area', 'subject', 'q_no', 'q_type', 'answer', 'points',
  'wrong_rate', 'c1', 'c2', 'c3', 'c4', 'c5', 'unit_major', 'unit_minor'];
const SCHEMA = `create table if not exists items (
  curriculum text not null,   -- '2015' | '2022' 개정 교육과정
  exam_date  text not null,   -- 시행일 YYYY-MM-DD
  exam_month int  not null,   -- 회차 이름의 월 (10월 학평이 11월에 치러지기도 한다)
  exam_type  text not null,   -- 학평 | 모평 | 수능
  grade      int  not null,
  area       text not null,   -- 국어 수학 영어 한국사 사회 과학
  subject    text not null,   -- '공통'(2015 고3 국어 1~34·수학 1~22) | 선택과목명 | 영역 과목명
  q_no       int  not null,
  q_type     text not null,   -- MC 객관식 | SA 단답형
  answer     text,            -- 객관식 1~5, 단답형 숫자
  points     int,
  wrong_rate real,            -- %. 객관식 = 100 − 정답 선택률, 단답형은 오답률 TOP15에 든 문항만
  c1 real, c2 real, c3 real, c4 real, c5 real,   -- ①~⑤ 선택률 %
  unit_major text,            -- 분류별 분석 대분류
  unit_minor text,            -- 소분류
  primary key (exam_date, grade, area, subject, q_no)   -- area 필수: 국어·수학 둘 다 subject='공통'
);
create index if not exists items_by_subject on items (curriculum, grade, area, subject);`;
const lit = v => v == null ? 'null' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`;

const [out, ...only] = process.argv.slice(2);
if (!out) { console.error('사용: node tools/ebsi_db.mjs <out.sql> [irecord ...]'); process.exit(1); }
const warnings = [], warn = m => { warnings.push(m); console.warn('  ! ' + m); };
const all = [];
for (let year = 2024; year <= new Date().getFullYear(); year++)
  for (const grade of [1, 2, 3]) {
    if (year - grade + 1 < 2025 && grade !== 3) continue;   // 2015 개정은 고3만
    for (const m of (await list('/retrieveWrongAnswerRateMonthList.ajax', { year, targetCd: `D${grade}00` })).reverse()) {
      if (only.length && !only.includes(m.code)) continue;
      const rows = await exam(m.code, m.value, warn);
      console.log(`${m.code} 고${grade} ${m.value}월: ${rows.length}행`);
      all.push(...rows);
    }
  }
const sql = [SCHEMA];
for (let i = 0; i < all.length; i += 100)
  sql.push(`insert or replace into items (${COLS}) values\n${all.slice(i, i + 100).map(r => `(${COLS.map(c => lit(r[c])).join(',')})`).join(',\n')};`);
fs.writeFileSync(out, sql.join('\n') + '\n');
console.log(`\n${all.length}행 → ${out}  · 경고 ${warnings.length}건`);
