/* 소설 작업실 — docx.js
 * DOCX 만들기/읽기, HWPX 읽기. JSZip을 인자로 받는다(브라우저는 CDN 전역, 테스트는 npm). */
(function (root, factory) {
  const m = factory(typeof self !== 'undefined' && self.NSCore ? self.NSCore : require('./core.js'));
  if (typeof module !== 'undefined' && module.exports) module.exports = m;
  else root.NSDocx = m;
})(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const para = (text, style) =>
    '<w:p>' + (style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : '') +
    (text === '' ? '' : `<w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`) + '</w:p>';

  // 원고를 DOCX(ArrayBuffer/Blob용 Uint8Array)로 만든다. 장 제목은 제목 1 스타일.
  async function buildDocx(JSZip, ver, workTitle) {
    const body = [];
    if (workTitle) body.push(para(workTitle, 'Title'));
    for (const ch of ver.chapters) {
      if (ch.title) body.push(para(ch.title, 'Heading1'));
      for (const p of ch.paragraphs) body.push(para(p.text));
    }
    const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
    const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${ns}><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${ns}>` +
      `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Batang" w:hAnsi="Batang" w:eastAsia="바탕" w:cs="Batang"/><w:sz w:val="22"/><w:lang w:eastAsia="ko-KR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
      `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
      `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:spacing w:after="480"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>` +
      `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="480" w:after="240"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style></w:styles>`;
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
    zip.file('word/document.xml', doc);
    zip.file('word/styles.xml', styles);
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  }

  async function readDocx(JSZip, buf) {
    const zip = await JSZip.loadAsync(buf);
    const f = zip.file('word/document.xml');
    if (!f) throw new Error('DOCX 안에서 word/document.xml을 찾지 못했습니다. 파일이 손상되었거나 .doc(구형)일 수 있습니다.');
    return C.docxXmlToParas(await f.async('string'));
  }
  async function readHwpx(JSZip, buf) {
    const zip = await JSZip.loadAsync(buf);
    const names = Object.keys(zip.files).filter((n) => /^Contents\/section\d+\.xml$/i.test(n)).sort((a, b) => parseInt(a.match(/\d+/)[0]) - parseInt(b.match(/\d+/)[0]));
    if (!names.length) throw new Error('HWPX 안에서 본문(Contents/section*.xml)을 찾지 못했습니다.');
    let out = [];
    for (const n of names) out = out.concat(C.hwpxXmlToParas(await zip.file(n).async('string')));
    return out;
  }
  /* 한글(HWPX) 출력: 작가가 올린 서식 파일(같은 판본의 기존 응모 파일)의 첫 문단을 제목으로 쓰고, 본문 문단을 갈아 끼운다.
   * 검증 세 가지: 문단 글자가 입력과 정확히 같다 / 압축이 정상이다 / 판본과 문단 들여쓰기(hc:intent)가 맞다(빈줄판 0, 들여쓰기판 1100). */
  const xesc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const unesc = (t) => C.decodeXmlEntities(t);
  async function buildHwpx(JSZip, templateBuf, lines, layout, opts) {
    opts = opts || {};
    const zin = await JSZip.loadAsync(templateBuf);
    const secFile = zin.file('Contents/section0.xml');
    if (!secFile) throw new Error('서식 파일에 Contents/section0.xml이 없습니다. 한글에서 저장한 .hwpx 파일인지 확인하세요.');
    const x = await secFile.async('string');
    const ps = [...x.matchAll(/<hp:p [^>]*>[\s\S]*?<\/hp:p>/g)];
    if (!ps.length) throw new Error('서식 파일에서 문단을 찾지 못했습니다.');
    let first = ps[0][0];
    const head = x.slice(0, ps[0].index), last = ps[ps.length - 1], tail = x.slice(last.index + last[0].length);
    if (/<hp:t>[\s\S]*?<\/hp:t>/.test(first)) first = first.replace(/<hp:t>[\s\S]*?<\/hp:t>/, '<hp:t>' + xesc(lines[0]) + '</hp:t>');
    else if (/<hp:t\/>/.test(first)) first = first.replace('<hp:t/>', '<hp:t>' + xesc(lines[0]) + '</hp:t>');
    else throw new Error('서식 파일의 첫 문단(제목 자리)에 글자 칸이 없습니다. 제목이 들어 있는 응모 파일을 서식으로 쓰세요.');
    const cm = ps[1] && /<hp:run [^>]*charPrIDRef="(\d+)"/.exec(ps[1][0]);
    const charPr = cm ? cm[1] : '7';
    const used = new Set();
    const pid = () => { for (;;) { const n = 100000000 + Math.floor(Math.random() * 3900000000); if (!used.has(n)) { used.add(n); return n; } } };
    const body = lines.slice(1).map((l) => `<hp:p id="${pid()}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">` + (l.trim() ? `<hp:run charPrIDRef="${charPr}"><hp:t>${xesc(l)}</hp:t></hp:run>` : `<hp:run charPrIDRef="${charPr}"/>`) + '</hp:p>').join('');
    zin.file('Contents/section0.xml', head + first + body + tail);
    if (zin.file('Preview/PrvText.txt')) zin.file('Preview/PrvText.txt', lines.slice(0, 30).join('\n'));
    // 문단 들여쓰기(hc:intent): 판본과 다르면 opts.fixIntent 일 때 맞춘다
    const want = layout === 'indent' ? 1100 : 0;
    let intent = null, fixedIntent = false;
    const hf = zin.file('Contents/header.xml');
    if (hf) {
      let hx = await hf.async('string');
      const m = /<hh:paraPr\b[^>]*\bid="0"[^>]*>[\s\S]*?<\/hh:paraPr>/.exec(hx);
      if (m) {
        const im = /<hc:intent\b[^>]*\bvalue="(-?\d+)"/.exec(m[0]);
        intent = im ? +im[1] : null;
        if (im && intent !== want && opts.fixIntent) { const blk = m[0].replace(/(<hc:intent\b[^>]*\bvalue=")(-?\d+)(")/g, `$1${want}$3`); hx = hx.slice(0, m.index) + blk + hx.slice(m.index + m[0].length); zin.file('Contents/header.xml', hx); intent = want; fixedIntent = true; }
      }
    }
    const mt = zin.file('mimetype');
    if (mt) zin.file('mimetype', await mt.async('string'), { compression: 'STORE' });
    const out = await zin.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    // 검증: 다시 열어 문단 글자를 꺼내 입력과 비교
    const z2 = await JSZip.loadAsync(out);
    const y = await z2.file('Contents/section0.xml').async('string');
    const texts = [...y.matchAll(/<hp:p [^>]*>[\s\S]*?<\/hp:p>/g)].map((p) => unesc([...p[0].matchAll(/<hp:t>([\s\S]*?)<\/hp:t>/g)].map((t) => t[1]).join('')));
    const match = texts.length === lines.length && texts.every((t, i) => t === lines[i]);
    return { bytes: out, check: { match, paras: texts.length, zipOk: true, intent, intentWanted: want, intentOk: intent === null ? null : intent === want, fixedIntent } };
  }
  return { buildDocx, readDocx, readHwpx, buildHwpx };
});
