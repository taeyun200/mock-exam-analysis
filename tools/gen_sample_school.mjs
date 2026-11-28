// 가상 학교 응답 생성기 — 리포트의 "우리 학교 vs 전체" 비교를 보려고 두 번째 학교 자료를 만든다 (UI/UX 점검용, 실제 자료 아님).
// 바탕은 실제 학교의 응답: 문항별 정답률 → 난이도 b = -logit(p) + 잡음(0.45), 오답은 그 학교의 오답 선택 분포에서 뽑는다.
// 학생 125명(5반×25): 공통 능력 θ~N(0, 0.9) + 과목별 이동(SHIFT) + 과목 편차(0.5). 정답 확률 = sigmoid(1.2(θ-b)).
// 결시 2%, 무응답 1%(수학 27~30번 단답형은 12%). 시드 고정이라 같은 입력이면 같은 SQL이 나온다.
//
// 입력 1: 실제 학교 응답 덤프 (wrangler --json 출력 그대로)
//   npx wrangler d1 execute mock-exam --remote --json --command "select s.subject, r.class_no, r.student_no, r.q_no, r.marked
//     from responses r join submissions s on s.id = r.submission_id where s.exam_code='2026-10' and s.school_code='ochang' and s.is_active=1" > och.json
// 입력 2: 정답표 덤프
//   npx wrangler d1 execute mock-exam --remote --json --command "select exam_code, subject, q_no, q_type, answer, points from answer_keys where grade=2" > keys.json
// 실행: node tools/gen_sample_school.mjs <회차> <och.json> <keys.json> <out.sql> [학교코드=sample] [학교명=샘플고등학교]
// 적재: npx wrangler d1 execute mock-exam --remote --yes --file out.sql   (지우기: delete from submissions where school_code='sample' — responses는 cascade)
import { readFileSync, writeFileSync } from 'fs';
import { randomUUID } from 'crypto';

const [EXAM, DUMP, KEYS, OUT, SCHOOL = 'sample', NAME = '샘플고등학교'] = process.argv.slice(2);
if (!OUT) { console.error('사용: node tools/gen_sample_school.mjs <회차> <och.json> <keys.json> <out.sql> [학교코드] [학교명]'); process.exit(1); }
const N = { 국어: 45, 수학: 30, 영어: 45, 한국사: 20, 사회: 25, 과학: 25 };
// 과목별 능력 이동(로짓). 실제 학교가 수학·과학·영어는 전체보다 약하게, 국어·사회는 강하게 보이도록
const SHIFT = { 국어: -0.35, 수학: 0.55, 영어: 0.25, 한국사: 0.05, 사회: -0.4, 과학: 0.35 };
let seed = 20261020; const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
const sig = x => 1 / (1 + Math.exp(-x)), logit = p => Math.log(p / (1 - p));
const pick = w => { const tot = w.reduce((a, b) => a + b.w, 0); let r = rnd() * tot; for (const x of w) { r -= x.w; if (r <= 0) return x.v; } return w[w.length - 1].v; };
const q = v => `'${String(v).replace(/'/g, "''")}'`;
const load = f => { const t = readFileSync(f, 'utf8'); return JSON.parse(t.slice(t.indexOf('[')))[0].results; };

const keys = {}; for (const r of load(KEYS)) if (r.exam_code === EXAM) keys[`${r.subject}|${r.q_no}`] = r;
const correct = (m, k) => k.q_type === 'SA' ? /^[0-9]+$/.test(m) && +k.answer === +m : k.answer.split('|').includes(m);

// 실제 학교 응답 → 문항별 정답률·오답 분포, 학생 점수(비교 출력용)
const item = {};   // "과목|문항" → { n, right, wrong: Map(mark → count) }
const stu = {};    // "과목|반-번호" → 점수
for (const r of load(DUMP)) {
  const sub = r.subject, m = r.marked ?? '', k = keys[`${sub}|${r.q_no}`] ?? (() => { throw new Error(`${EXAM} ${sub} ${r.q_no}번 정답 없음`); })();
  const it = item[`${sub}|${r.q_no}`] ??= { n: 0, right: 0, wrong: new Map() };
  const sk = `${sub}|${r.class_no}-${r.student_no}`; stu[sk] ??= 0;
  it.n++;
  if (correct(m, k)) { it.right++; stu[sk] += k.points; } else if (/^[1-5]$/.test(m) || k.q_type === 'SA') it.wrong.set(m, (it.wrong.get(m) ?? 0) + 1);
}
const real = {}; for (const [sk, v] of Object.entries(stu)) (real[sk.split('|')[0]] ??= []).push(v);

// 생성
const students = []; for (let c = 1; c <= 5; c++) for (let n = 1; n <= 25; n++) students.push({ c, n, theta: gauss() * 0.9 });
const sql = [`insert or ignore into schools (school_code, school_name, district) values (${q(SCHOOL)}, ${q(NAME)}, '가상');`];
const report = [];
for (const sub of Object.keys(N).filter(s => item[`${s}|1`])) {
  const b = {}; for (let i = 1; i <= N[sub]; i++) { const it = item[`${sub}|${i}`]; const p = Math.min(0.97, Math.max(0.03, it.right / it.n)); b[i] = -logit(p) + gauss() * 0.45; }
  const rows = [], scores = []; let takers = 0;
  for (const s of students) {
    if (rnd() < 0.02) continue;   // 과목 결시
    takers++;
    const theta = s.theta + SHIFT[sub] + gauss() * 0.5;
    let score = 0;
    for (let i = 1; i <= N[sub]; i++) {
      const k = keys[`${sub}|${i}`], sa = k.q_type === 'SA';
      if (rnd() < (sa && i >= 27 ? 0.12 : 0.01)) continue;   // 무응답
      let m;
      if (rnd() < sig(1.2 * (theta - b[i]))) { m = k.answer.split('|')[0]; score += k.points; }
      else if (sa) { let d = 0; while (!d) d = Math.floor(rnd() * 41) - 20; const w = Math.max(1, +k.answer + d); m = String(w === +k.answer ? +k.answer + 1 : w); }
      else {
        const w = [...item[`${sub}|${i}`].wrong].map(([v, c]) => ({ v, w: c }));
        m = w.length ? pick(w) : String(1 + Math.floor(rnd() * 5));
        if (k.answer.split('|').includes(m)) m = String((+m % 5) + 1);
      }
      rows.push([s.c, s.n, i, m]);
    }
    scores.push(score);
  }
  const id = randomUUID();
  sql.push(`update submissions set is_active = 0 where exam_code = ${q(EXAM)} and school_code = ${q(SCHOOL)} and grade = 2 and subject = ${q(sub)} and is_active = 1;`);
  sql.push(`insert into submissions (id, exam_code, school_code, grade, subject, submitted_by, row_count) values ('${id}', ${q(EXAM)}, ${q(SCHOOL)}, 2, ${q(sub)}, 'admin', ${takers});`);
  for (let i = 0; i < rows.length; i += 250)
    sql.push('insert into responses (submission_id, grade, class_no, student_no, q_no, marked) values ' + rows.slice(i, i + 250).map(([c, n, qn, m]) => `('${id}', 2, ${c}, ${n}, ${qn}, ${q(m)})`).join(',') + ';');
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  report.push(`${sub}: 가상 ${takers}명 평균 ${mean(scores).toFixed(1)} / 실제 ${real[sub].length}명 평균 ${mean(real[sub]).toFixed(1)}`);
}
writeFileSync(OUT, sql.join('\n'));
console.log(report.join('\n'));
