const test = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');
const C = require('../src/core.js');
const D = require('../src/docx.js');

test('DOCX 내보내기 → 가져오기 왕복: 제목·문단·특수문자 보존', async () => {
  const ver = C.makeVersion({ workId: 'w', chapters: [C.newChapter('제1장', '첫 문단 & <기호>\n\n둘째 “대화”.'), C.newChapter('제2장', '셋째')] });
  const bytes = await D.buildDocx(JSZip, ver, '작품명');
  const paras = await D.readDocx(JSZip, bytes);
  assert.deepEqual(paras.map((p) => p.text), ['작품명', '제1장', '첫 문단 & <기호>', '', '둘째 “대화”.', '제2장', '셋째']);
  assert.deepEqual(paras.filter((p) => p.heading).map((p) => p.text), ['작품명', '제1장', '제2장']);
});
test('DOCX 구조: 필수 파트가 모두 있다', async () => {
  const bytes = await D.buildDocx(JSZip, C.makeVersion({ workId: 'w', chapters: [C.newChapter('a', 'b')] }), '');
  const z = await JSZip.loadAsync(bytes);
  for (const n of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/_rels/document.xml.rels']) assert.ok(z.file(n), n);
});
test('HWPX 읽기(합성 파일): 섹션 순서대로', async () => {
  const z = new JSZip();
  z.file('Contents/section1.xml', '<hs:sec><hp:p><hp:run><hp:t>둘째 섹션</hp:t></hp:run></hp:p></hs:sec>');
  z.file('Contents/section0.xml', '<hs:sec><hp:p><hp:run><hp:t>첫 섹션</hp:t></hp:run></hp:p></hs:sec>');
  const paras = await D.readHwpx(JSZip, await z.generateAsync({ type: 'uint8array' }));
  assert.deepEqual(paras.map((p) => p.text), ['첫 섹션', '둘째 섹션']);
});
test('DOCX가 아닌 파일은 이해할 수 있는 오류를 낸다', async () => {
  const z = new JSZip(); z.file('a.txt', 'x');
  await assert.rejects(() => D.readDocx(JSZip, z.generateAsync({ type: 'uint8array' }).then((b) => b)), /word\/document\.xml/);
});

/* 한글(HWPX) 빈줄판·들여쓰기판 */
async function fakeTemplate(intent) {
  const z = new JSZip();
  z.file('mimetype', 'application/hwp+zip', { compression: 'STORE' });
  z.file('Contents/header.xml', `<hh:head><hh:paraProperties><hh:paraPr id="0" align="JUSTIFY"><hh:margin><hc:intent value="${intent}" unit="HWPUNIT"/><hc:left value="0"/></hh:margin></hh:paraPr><hh:paraPr id="1"><hc:intent value="0"/></hh:paraPr></hh:paraProperties></hh:head>`);
  z.file('Contents/section0.xml', '<hs:sec xmlns:hs="x"><hp:p id="1" paraPrIDRef="0"><hp:run charPrIDRef="3"><hp:secPr/><hp:t>옛 제목</hp:t></hp:run></hp:p><hp:p id="2" paraPrIDRef="0"><hp:run charPrIDRef="9"><hp:t>옛 본문</hp:t></hp:run></hp:p></hs:sec>');
  z.file('Preview/PrvText.txt', '옛');
  return z.generateAsync({ type: 'uint8array' });
}
test('HWPX: 서식의 첫 문단을 제목으로, 본문 글자 모양은 서식 둘째 문단을 따른다, 글자 일치 검증', async () => {
  const lines = C.hwpLayoutLines('새 제목', [C.newChapter('1', '첫 문단 & <기호>\n둘째 문단')], 'indent');
  const r = await D.buildHwpx(JSZip, await fakeTemplate(1100), lines, 'indent');
  assert.equal(r.check.match, true); assert.equal(r.check.intentOk, true); assert.equal(r.check.paras, lines.length);
  const z = await JSZip.loadAsync(r.bytes); const sec = await z.file('Contents/section0.xml').async('string');
  assert.match(sec, /<hp:t>새 제목<\/hp:t>/); assert.match(sec, /<hp:secPr\/>/, '서식의 첫 문단 설정(쪽 설정)은 보존'); assert.match(sec, /charPrIDRef="9"><hp:t>첫 문단 &amp; &lt;기호&gt;/);
  assert.equal(lines[lines.length - 1], '-끝-');
  const b = r.bytes; assert.equal(new TextDecoder().decode(b.subarray(30, 38)), 'mimetype', 'mimetype이 첫 항목'); assert.equal(b[8] | (b[9] << 8), 0, 'mimetype은 압축하지 않음');
});
test('HWPX: 판본과 들여쓰기 값이 다르면 알리고, 원하면 맞춘다', async () => {
  const lines = C.hwpLayoutLines('제목', [C.newChapter('1', '가')], 'blank');
  const r = await D.buildHwpx(JSZip, await fakeTemplate(1100), lines, 'blank');
  assert.equal(r.check.intentOk, false); assert.equal(r.check.intent, 1100);
  const r2 = await D.buildHwpx(JSZip, await fakeTemplate(1100), lines, 'blank', { fixIntent: true });
  assert.equal(r2.check.intentOk, true); assert.equal(r2.check.fixedIntent, true);
  const hx = await (await JSZip.loadAsync(r2.bytes)).file('Contents/header.xml').async('string');
  assert.match(hx, /paraPr id="0"[^]*?intent value="0"/); assert.match(hx, /paraPr id="1"><hc:intent value="0"/, '다른 문단 모양은 그대로');
});
test('HWPX: 서식이 아니면 이해할 수 있는 오류', async () => {
  const z = new JSZip(); z.file('a.txt', 'x');
  await assert.rejects(() => z.generateAsync({ type: 'uint8array' }).then((b) => D.buildHwpx(JSZip, b, ['t'], 'blank')), /section0\.xml/);
});
