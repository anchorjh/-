// 신춘문예 단편 심사·개고 기준 반영 점검(가짜 Claude)
const fs = require('fs'), os = require('os'), path = require('path');
const JSZip = require('jszip');
const { serve, newPage, chromium, withMockClaude } = require('./e2e-helpers.js');
let pass = 0, fail = 0; const failures = [];
const ok = (c, name, extra) => { if (c) { pass++; console.log('  ✓ ' + name); } else { fail++; failures.push(name); console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 300) : '')); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, { actual: a, expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-sc-'));
  // 한글 서식 파일(가짜): 들여쓰기 1100
  const z = new JSZip(); z.file('mimetype', 'application/hwp+zip', { compression: 'STORE' });
  z.file('Contents/header.xml', '<hh:head><hh:paraPr id="0"><hh:margin><hc:intent value="1100" unit="HWPUNIT"/></hh:margin></hh:paraPr></hh:head>');
  z.file('Contents/section0.xml', '<hs:sec><hp:p id="1" paraPrIDRef="0"><hp:run charPrIDRef="3"><hp:secPr/><hp:t>옛 제목</hp:t></hp:run></hp:p><hp:p id="2" paraPrIDRef="0"><hp:run charPrIDRef="9"><hp:t>옛 본문</hp:t></hp:run></hp:p></hs:sec>');
  fs.writeFileSync(path.join(TMP, 'tpl.hwpx'), await z.generateAsync({ type: 'nodebuffer' }));

  const { srv, url } = await serve(); const browser = await chromium.launch();
  const { ctx, page, errors } = await newPage(browser); await withMockClaude(ctx);
  // 파일 저장 기능 흉내: .hwpx 는 확장자 거절 → .hwpx.zip 으로 다시 저장되는지 본다
  await ctx.addInitScript(() => { window.__saved = []; const orig = window.claude.use; window.claude.use = async (n) => (n === 'downloads' ? { save: async ({ filename, data }) => { if (/\.hwpx$/.test(filename)) throw { code: 'rejected_extension', message: 'x' }; window.__saved.push({ filename, data }); return { status: 'saved' }; } } : orig(n)); });
  const S = (fn, a) => page.evaluate(fn, a);
  const nav = (t) => page.locator('nav button', { hasText: t }).first().click();
  let r0 = 0; const mark = async () => { r0 = await S(() => (window.__NSAI && window.__NSAI.U.runs) || 0); };
  const start = async () => { await mark(); await page.locator('.modal').first().waitFor(); const ack = page.locator('.modal').getByRole('button', { name: '이해했습니다' }); if (await ack.count()) { await ack.click(); await page.locator('.modal').getByRole('button', { name: '시작', exact: true }).waitFor(); } await page.locator('.modal').getByRole('button', { name: '시작', exact: true }).click(); };
  const waitJob = () => page.waitForFunction((r0) => { const U = window.__NSAI.U; return (U.runs || 0) > r0 && !U.running; }, r0, { timeout: 60000 });

  await page.goto(url); await page.waitForSelector('.tbl');
  const wid = await S(async () => {
    const C = window.NSCore, st = window.__NS.S.storage; const w = window.NSApp.defaultWork({ title: '외상장부' });
    const v = C.makeVersion({ workId: w.id, label: '작업본 1', kind: '작업본', chapters: [C.newChapter('1', '외상은 5만 원이었다. 그녀가 웃었다. 그것이 사랑이라는 것을 알았다.\n편지를 꺼내 보지 않았다.'), C.newChapter('2', '모자란 돈은 5만 원이었다. 그게 더 부끄러웠다는 것을 알았다.')] });
    w.currentVersionId = v.id; await st.putVersion(v); await st.putWork(w); return w.id;
  });
  await page.reload(); await page.waitForSelector('.tbl'); await page.locator('.tbl .title', { hasText: '외상장부' }).click(); await page.waitForSelector('#editor');

  console.log('● 분량: 한글 문서정보 매수 추정');
  ok(/한글 추정 빈줄판 [\d.]+매 · 들여쓰기판 [\d.]+매/.test(await page.locator('#statusbar').textContent()), '상태 표시줄에 판본별 한글 추정 매수');

  console.log('● 개고 제안: 심사기준 통합 패스(원고 전체)');
  await nav('AI 작업실'); await page.waitForSelector('text=개고 제안');
  ok(await page.locator('label:has-text("심사기준") input').isChecked() && !(await page.locator('label:has-text("해설 —") input').isChecked()), '기본 패스는 “심사기준”(개별 패스는 선택)');
  await S(() => { window.__mock.mock.editsHook = (pass, t) => (pass === '심사기준' ? { edits: [
    { old: '외상은 5만 원이었다.', new: '외상은 3만 원이었다.', tag: '정합', why: '돈 셈을 맞춤' },
    { old: '그것이 사랑이라는 것을 알았다.', new: '', tag: '해설', why: '자기 해설 꼬리' },
    { old: '그게 더 부끄러웠다는 것을 알았다.', new: '', tag: '해설', why: '자기 해설 꼬리' } ], notes: ['기능인물: 없음'] } : null); });
  await page.getByRole('button', { name: '제안 만들기' }).click(); await start(); await waitJob();
  const steps = await S(() => window.__NSAI.U.job.steps.map((s) => s.label));
  ok(steps.some((l) => /원고 전체 · 심사기준 패스/.test(l)), '심사기준 패스는 원고 전체를 한 번에', steps);
  const ep = await S(() => window.__mock.mock.calls.filter((c) => c.kind === 'edits').find((c) => /\[이번 패스\] 심사기준/.test(c.prompt)).prompt);
  ok(/【1장 1】/.test(ep) && /【2장 2】/.test(ep) && /돈 셈, 나이, 날짜/.test(ep) && /씨와 거둠의 짝이 깨지면 빼지 않는다/.test(ep), '프롬프트: 원고 전체·감점 8항목·씨와 거둠');
  await page.locator('[data-jobslot] button', { hasText: /제안 검토/ }).click(); await page.waitForSelector('textarea[aria-label="수정안"]');
  eq(await page.locator('main .card:has(textarea[aria-label="수정안"])').count(), 3, '세 제안(정합 1, 해설 2)');
  for (let i = 0; i < 3; i++) { await page.locator('main .card:has(textarea[aria-label="수정안"])').nth(i).getByRole('button', { name: '수락', exact: true }).click(); await wait(80); }
  await page.locator('#applybtn').click(); await page.waitForSelector('text=적용했습니다');
  const mt = await page.locator('.modal').textContent();
  ok(/고친 것/.test(mt) && /\[해설\] 2곳/.test(mt) && /\[정합\] 1곳/.test(mt), '마무리 보고: 분류별 번호 목록', mt.slice(0, 200));
  ok(/공백 포함 [\d,]+자 · 공백 제외 [\d,]+자 · 한글 추정 빈줄판/.test(mt), '마무리 보고: 분량(공백 포함·제외, 판본별 매수)');
  ok(/숫자 연쇄 점검: 바꾼 숫자가 다른 곳에 남아 있습니다 — 5만 원/.test(mt), '바꾼 돈(5만 원)이 2장에 남은 것을 잡아낸다');
  ok(/보내기 전에 한글 맞춤법 검사를 한 번 돌리세요/.test(mt), '맞춤법 검사 안내');
  await page.locator('.modal').getByRole('button', { name: '이번 적용분 대조표 내보내기' }).click(); await wait(400);
  const tbl = await S(() => window.__saved.find((x) => /개고 대조표/.test(x.filename)));
  ok(tbl && /\[해설\]\n  원문: 그것이 사랑이라는 것을 알았다\.\n  고침: \(삭제\)/.test(tbl.data) && /\[정합\]\n  원문: 외상은 5만 원이었다\.\n  고침: 외상은 3만 원이었다\./.test(tbl.data), '대조표 형식: [분류] / 원문: / 고침: (삭제)', tbl && tbl.data);
  ok(tbl && /외상장부_개고 대조표/.test(tbl.filename), '대조표 파일 이름');
  await page.locator('.modal').getByRole('button', { name: '계속 검토' }).click();

  console.log('● 심사: 100점 눈금·보정·등수·감점 번호');
  await nav('AI 작업실'); await page.getByRole('button', { name: '진단 시작' }).click(); await start(); await waitJob();
  await page.waitForSelector('text=심사위원 보고서'); await wait(400); const jt = await page.locator('.modal').textContent();
  ok(/종합 판정: 당선 경쟁권 \(A\+\)|종합 판정: 낼 만함 \(A\)/.test(jt), '100점 눈금 판정', jt.slice(0, 120));
  ok(/원점수 86 → 보정 8[45] \(-[12]점\)/.test(jt), '원점수 → 보정 점수와 이유');
  ok(/버티는 것/.test(jt) && /감점 \(1\)/.test(jt) && /1\. 해설/.test(jt), '버티는 것 → 감점(번호·분류) 순서, 지어낸 인용은 빠짐');
  ok(/보관함 작품/.test(jt) || /비교할 다른 작품/.test(jt), '보관함 작품 대비 등수 줄');
  ok(/올해 요강/.test(jt), '지면: 요강 미확인 전제');
  await page.locator('.modal').getByRole('button', { name: '닫기', exact: true }).last().click();

  console.log('● 한글(HWPX) 빈줄판·들여쓰기판');
  await nav('집필 공간'); await page.getByRole('button', { name: '내보내기', exact: true }).click();
  await page.locator('.modal input[value=hwpx]').check(); await page.waitForSelector('text=서식 파일이 아직 없습니다');
  const fc = page.waitForEvent('filechooser'); await page.getByRole('button', { name: '서식 파일 올리기(.hwpx)' }).click(); await (await fc).setFiles(path.join(TMP, 'tpl.hwpx'));
  await page.waitForSelector('text=서식 파일: tpl.hwpx'); ok(/예상 분량: 약 [\d.]+매/.test(await page.locator('.modal').textContent()), '내보내기 전에 판본별 예상 매수');
  await page.locator('.modal').getByRole('button', { name: '내보내기', exact: true }).click(); await wait(800);
  const hw = await S(async () => { const x = window.__saved.find((s) => /\.hwpx\.zip$/.test(s.filename)); if (!x) return null; const z = await JSZip.loadAsync(x.data); return { name: x.filename, sec: await z.file('Contents/section0.xml').async('string'), head: await z.file('Contents/header.xml').async('string') }; });
  ok(hw && /외상장부_빈줄\.hwpx\.zip$/.test(hw.name), '.hwpx 를 막는 환경에서는 .hwpx.zip 으로 저장', hw && hw.name);
  ok(hw && /<hp:t>외상장부<\/hp:t>/.test(hw.sec) && /<hp:t>-끝-<\/hp:t>/.test(hw.sec) && /<hp:secPr\/>/.test(hw.sec), '첫 문단=제목, 끝은 “-끝-”, 서식 설정 보존');
  ok(hw && /intent value="0"/.test(hw.head), '빈줄판이라 문단 들여쓰기를 0으로 맞춤');
  ok(await page.waitForSelector('.toast:has-text("검증 통과")', { timeout: 3000 }).then(() => true, () => false), '검증 통과 알림(문단 글자 일치·들여쓰기)');

  console.log('● 공모전: 한글 매수 범위·요강 확인·배치 규칙');
  await nav('공모전'); await page.getByRole('button', { name: '공모전 추가' }).click();
  await page.getByLabel('신문사·문학상 이름').fill('가 일보'); await page.getByLabel('분량 유형', { exact: true }).selectOption('80매형');
  eq([await page.getByLabel('분량 하한(숫자, 선택)').inputValue(), await page.getByLabel('분량 상한(숫자, 선택)').inputValue(), await page.getByLabel('분량 단위').inputValue()], ['72', '88', 'hwp_blank'], '80매형 → 72~88매, 한글 추정 빈줄판');
  await page.getByRole('button', { name: '저장' }).click(); await page.waitForSelector('text=가 일보');
  ok((await page.locator('main').textContent()).includes('올해 요강 미확인'), '올해 요강을 확인하지 않았으면 표시');
  await page.getByRole('button', { name: '응모 작품 추가' }).click(); await page.locator('.modal').getByLabel('작품').selectOption({ label: '외상장부' }); await page.locator('.modal').getByRole('button', { name: '추가' }).click(); await page.waitForSelector('table.tbl');
  const row = await page.locator('table.tbl tbody tr').first().textContent();
  ok(/분량 미달/.test(row) && /제 추정/.test(row), '분량 판정(한글 추정, 제 추정 표시)', row);
  ok(/8\d점/.test(row), '심사 점수 열', row);
  ok((await page.locator('main').textContent()).includes('응모처 배치 제안'), '응모처 배치 제안(규칙 기반)');
  await page.getByRole('button', { name: '공모전 추가' }).click(); await page.getByLabel('신문사·문학상 이름').fill('나 일보'); await page.getByRole('button', { name: '저장' }).click(); await page.waitForSelector('text=나 일보');
  await page.locator('.card', { hasText: '나 일보' }).getByRole('button', { name: '응모 작품 추가' }).click(); await page.locator('.modal').getByLabel('작품').selectOption({ label: '외상장부' }); await page.locator('.modal').getByRole('button', { name: '추가' }).click(); await wait(500);
  ok(/한쪽에서 당선되면 다른 쪽은 철회해야/.test(await page.locator('main').textContent()), '같은 작품을 두 신문에 내면 철회 경고');

  console.log('● 교열·집필 기준');
  await nav('AI 작업실'); await page.waitForSelector('text=AI 자동 교열'); ok((await page.locator('main').textContent()).includes('따옴표 모양·한자 병기·사투리 표기는 원문대로'), '교열 카드: 원문대로 둘 것과 고증 분리 안내');
  await nav('AI로 새 작품'); await page.waitForSelector('text=재료'); eq(await page.getByLabel('분량', { exact: true }).inputValue(), '70', '단편 기본 분량 70매(약 14,000자)');
  ok(!/\bnull\b|undefined|\[object/.test(await page.locator('main').textContent()), '깨진 글자 없음');
  eq(errors, [], '콘솔 오류·예외 없음');
  await browser.close(); srv.close();
  console.log(`\n결과: 통과 ${pass} / 실패 ${fail}`); if (fail) { console.log('실패:', failures); process.exit(1); }
})().catch((e) => { console.error('E2E 중단:', e); process.exit(2); });
