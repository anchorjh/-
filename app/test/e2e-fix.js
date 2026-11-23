// 사용자 보고 반영 점검: ① 초고가 집필 공간으로 이어지는지 ② 정서 강도·수위 설정이 AI 호출에 들어가는지
const { serve, newPage, chromium, withMockClaude } = require('./e2e-helpers.js');
let pass = 0, fail = 0; const failures = [];
const ok = (c, name, extra) => { if (c) { pass++; console.log('  ✓ ' + name); } else { fail++; failures.push(name); console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { actual: a, expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const { srv, url } = await serve(); const browser = await chromium.launch();
  const { ctx, page, errors } = await newPage(browser); await withMockClaude(ctx);
  const S = (fn, a) => page.evaluate(fn, a);
  const nav = (t) => page.locator('nav button', { hasText: t }).first().click();
  let r0 = 0; const mark = async () => { r0 = await S(() => (window.__NSAI && window.__NSAI.U.runs) || 0); };
  const start = async () => { await mark(); await page.locator('.modal').first().waitFor(); const ack = page.locator('.modal').getByRole('button', { name: '이해했습니다' }); if (await ack.count()) { await ack.click(); await page.locator('.modal').getByRole('button', { name: '시작', exact: true }).waitFor(); } await page.locator('.modal').getByRole('button', { name: '시작', exact: true }).click(); };
  const waitJob = () => page.waitForFunction((r0) => { const U = window.__NSAI.U; return (U.runs || 0) > r0 && !U.running; }, r0, { timeout: 60000 });

  await page.goto(url); await page.waitForSelector('.tbl');
  console.log('● ① 초고 → 집필 공간 연결 (예시 작품을 열어 둔 상태에서 마법사 사용)');
  await page.locator('.tbl .title').first().click(); await page.waitForSelector('#editor');
  await nav('AI로 새 작품'); await page.waitForSelector('text=재료');
  await page.getByLabel('키워드 (짧게)').fill('연결 시험'); await page.getByLabel('장 수').fill('2'); await page.getByLabel('장 수').dispatchEvent('change');
  ok(await page.getByLabel('정서 강도').count() === 1 && await page.getByLabel('수위', { exact: true }).count() === 1, '마법사에 정서 강도·수위 설정이 있다');
  await page.getByLabel('정서 강도').fill('9'); await page.getByLabel('수위', { exact: true }).selectOption('general');
  await page.getByLabel(/완전 자동 — /).check(); await page.getByRole('button', { name: '완전 자동으로 시작' }).click(); await start();
  await page.waitForFunction(() => window.__NSAI.U.wiz.stage === 'done' && !window.__NSAI.U.running, null, { timeout: 60000 }); await wait(300);
  eq(await S(() => window.__NS.S.work.title), '제목 없음 (AI 구상)', '마법사가 만든 작품이 “열린 작품”이 된다(집필 공간 메뉴가 이 작품을 가리킴)');
  eq(await S(() => window.__NS.S.ver.kind), 'AI 초고', '열린 작품의 현재 버전은 AI 초고');
  const wid = await S(() => window.__NS.S.work.id);
  ok(!(await S(async (id) => (await window.__NS.S.storage.listVersionMeta(id)).map((m) => m.label), wid)).includes('작업본 1'), '비어 있던 자리표시 버전 “작업본 1”은 정리된다');
  await nav('집필 공간'); await page.waitForSelector('#editor'); ok((await page.inputValue('#editor')).length > 300, '“집필 공간” 메뉴를 누르면 바로 초고 본문이 보인다');
  await nav('작품 보관함'); await page.locator('.tbl .title', { hasText: '[예시]' }).click(); await page.waitForSelector('#editor');
  await nav('작품 보관함'); await page.locator('.tbl .title', { hasText: '제목 없음' }).first().click(); await page.waitForSelector('#editor');
  ok((await page.inputValue('#editor')).length > 300 && await S(() => window.__NS.S.ver.kind) === 'AI 초고', '다른 작품을 갔다가 보관함에서 다시 열어도 초고가 열린다');
  await nav('작품 보관함'); await page.locator('.tbl .title', { hasText: '[예시]' }).click(); await page.waitForSelector('#editor');
  await nav('AI로 새 작품'); await page.waitForSelector('text=초고가 만들어졌습니다');
  await page.getByRole('button', { name: 'AI 개고·원클릭 완성으로 이어가기' }).click(); await page.waitForSelector('text=AI 자동 개고');
  eq(await S(() => window.__NS.S.ver.kind), 'AI 초고', '“이어가기”로 연 AI 작업실도 초고를 기준으로 한다');
  await nav('작품 보관함'); await page.locator('.tbl .title', { hasText: '[예시]' }).click(); await page.waitForSelector('#editor');
  await nav('AI로 새 작품'); await page.waitForSelector('text=초고가 만들어졌습니다');
  await page.getByRole('button', { name: '초고를 집필 공간에서 열기' }).click(); await page.waitForSelector('#editor');
  ok((await page.inputValue('#editor')).length > 300, '완료 화면의 “초고를 집필 공간에서 열기”');
  // 작업 패널의 "결과 버전 열기"를 다른 작품을 연 상태에서 누른다
  await nav('작품 보관함'); await page.locator('.tbl .title', { hasText: '[예시]' }).click(); await page.waitForSelector('#editor');
  await S(async (id) => { const j = (await window.__NS.S.storage.listJobs(id)).find((x) => x.type === 'draft'); window.__NSAI.U.job = j; }, wid);
  await nav('AI로 새 작품'); await page.waitForSelector('[data-jobslot] button:has-text("결과 버전 열기")', { timeout: 5000 }).catch(() => {});
  if (await page.locator('[data-jobslot] button', { hasText: '결과 버전 열기' }).count()) { await page.locator('[data-jobslot] button', { hasText: '결과 버전 열기' }).first().click(); await page.waitForSelector('#editor'); eq(await S(() => [window.__NS.S.work.id, window.__NS.S.ver.kind]), [wid, 'AI 초고'], '“결과 버전 열기”는 다른 작품을 열어 두었어도 그 결과 버전을 정확히 연다'); }
  else ok(false, '작업 패널에 결과 버전 열기 버튼이 있다');

  console.log('● ② 정서 강도·수위가 AI 호출에 들어간다');
  const wsp = await S(() => window.__mock.mock.calls.filter((c) => c.kind === 'writeScene').map((c) => c.prompt)[0]);
  ok(/정서 강도 9\/10: 극한/.test(wsp) && /수위: 일반/.test(wsp), '마법사에서 고른 정서 강도 9·일반 수위가 장면 쓰기에 들어간다');
  ok(/정서적 정점: /.test(wsp), '설계안의 장면별 정서적 정점이 들어간다');
  await page.locator('#tabs button', { hasText: '작품 정보' }).click(); await page.waitForSelector('#panelbody input[aria-label="정서 강도"]');
  await page.locator('#panelbody').getByLabel('수위', { exact: true }).selectOption('adult'); await page.locator('#panelbody').getByLabel('정서 강도').fill('8'); await wait(800);
  eq(await S(async (id) => (await window.__NS.S.storage.getWork(id)).intensity, wid), { emotion: 8, maturity: 'adult', soften: true }, '작품 정보에서 바꾼 정서 강도·수위가 저장된다');
  await nav('AI 작업실'); await page.waitForSelector('text=개고 제안'); ok((await page.locator('main').textContent()).includes('정서 강도 8/10 · 성인 문학'), 'AI 작업실에 현재 정서·수위가 표시된다');
  ok(await page.getByLabel('감정', { exact: false }).first().isChecked().catch(() => false) || (await page.locator('main').textContent()).includes('감정 — 사건의 무게에 비해'), '“감정” 패스가 있다');
  await page.getByRole('button', { name: '제안 만들기' }).click(); await start(); await waitJob();
  const ep = await S(() => window.__mock.mock.calls.filter((c) => c.kind === 'edits').pop().prompt);
  ok(/정서 강도 8\/10/.test(ep) && /수위: 성인 문학/.test(ep), '바뀐 설정이 개고 제안 호출에 들어간다');
  ok(await S(() => window.__mock.mock.calls.some((c) => c.kind === 'edits' && /\[이번 패스\] 감정/.test(c.prompt))), '감정 패스가 실제로 실행된다');
  await nav('집필 공간'); await page.getByRole('button', { name: '장면 AI 작업' }).click(); await page.waitForSelector('.modal');
  ok(await page.locator('.modal').getByRole('button', { name: '감정 증폭' }).count() === 1 && await page.locator('.modal').getByRole('button', { name: '건너뛴 장면 펼치기' }).count() === 1, '장면 작업에 “감정 증폭”·“건너뛴 장면 펼치기”가 있다');
  await page.locator('.modal').getByRole('button', { name: '닫기', exact: true }).last().click();
  await nav('설정·백업'); await page.waitForSelector('text=새 작품의 기본 정서 강도·수위'); ok(true, '설정에 기본 정서 강도·수위');
  ok((await page.locator('main').textContent()).includes('안전 기준을 끄지는 못합니다'), '안전 기준은 끌 수 없다는 점을 화면에 정직하게 밝힌다');
  ok(!/\bnull\b|undefined|\[object/.test(await page.locator('main').textContent()), '깨진 글자 없음');
  eq(errors, [], '콘솔 오류·예외 없음');
  await browser.close(); srv.close();
  console.log(`\n결과: 통과 ${pass} / 실패 ${fail}`); if (fail) { console.log('실패:', failures); process.exit(1); }
})().catch((e) => { console.error('E2E 중단:', e); process.exit(2); });
