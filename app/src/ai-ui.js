/* 소설 작업실 — ai-ui.js
 * AI 화면: 새 작품 마법사, AI 작업실(개고·원클릭·변환·심사), 작업 패널·보고서.
 * 실제 호출은 NSAI(엔진)가 하고, 여기서는 시작 전 확인·진행 표시·결과 보여 주기만 한다. */
(function () {
  'use strict';
  const C = window.NSCore, A = window.NSAI, P = window.NSPrompts;
  let N, h, S, $, fmt, fmtDate, toast, modal, askConfirm;
  const U = { sample: null, avail: null, running: false, ctl: null, job: null, last: 0, timer: null, wiz: { stage: 'form', workId: null, chain: [], form: null }, ui: {} };

  const TIER_LABEL = { quick: '빠름', default: '보통', complex: '정밀' };
  const AUTOS = ['보수적', '균형형', '적극형', '전면형'];
  const AUTO_LEVEL = { 보수적: 2, 균형형: 3, 적극형: 4, 전면형: 5 };
  const MODES = [['원작 충실형', '원작의 사건과 인물, 대사를 최대한 유지'], ['문학적 확장형', '원작의 핵심을 유지하면서 장면과 심리를 확장'], ['상업적 각색형', '서사의 속도와 극적 재미를 강화'], ['자유 각색형', '핵심 소재만 유지하고 구조를 새롭게 구성']];
  const SCRIPT_FORMATS = ['영화 시나리오', '단편영화 시나리오', 'TV 드라마 대본', 'OTT 시리즈 대본', '웹드라마 대본'];
  const STATUS_TXT = { pending: '대기', running: '진행 중', paused: '멈춤', done: '완료', partial: '일부 미처리', failed: '실패', cancelled: '취소' };
  const STEP_TXT = { pending: '대기', running: '진행 중', done: '완료', failed: '실패', refused: '미처리(거부)', skipped: '건너뜀' };

  /* ───────────── 설정 ───────────── */
  function aiPrefs() {
    const p = S.prefs.ai = S.prefs.ai || {};
    p.tiers = Object.assign({}, A.DEFAULT_CONFIG.tiers, p.tiers || {});
    p.chunkChars = p.chunkChars || A.DEFAULT_CONFIG.chunkChars; p.loopMax = p.loopMax || 2; p.automation = p.automation || '균형형';
    return p;
  }
  const savePrefs = () => N.storage.setMeta('prefs', S.prefs).catch(() => {});
  const cfgFromPrefs = () => { const p = aiPrefs(); return { chunkChars: p.chunkChars, reviseChunkChars: Math.round(p.chunkChars * 0.93), tiers: p.tiers }; };

  async function getSample() {
    if (U.avail === null) { try { U.sample = window.claude && window.claude.use ? await window.claude.use('sample') : null; } catch (e) { U.sample = null; } U.avail = !!U.sample; }
    return U.sample;
  }
  const availBanner = () => (U.avail === false ? h('div', { class: 'banner danger', role: 'alert', id: 'aiunavail' }, '이 환경에서는 AI를 쓸 수 없습니다. Claude에 로그인한 상태로 이 페이지를 열었는지, 조직 설정에서 AI 사용이 허용되어 있는지 확인하세요. 편집·비교·통계 같은 기본 기능은 그대로 쓸 수 있습니다.') : h('div', { hidden: true }));

  /* ───────────── 작업 실행 ───────────── */
  async function execJob(job) {
    if (U.running) { toast('이미 진행 중인 AI 작업이 있습니다.', 'err'); return job; }
    const sample = await getSample();
    if (!sample) { toast('이 환경에서는 AI를 사용할 수 없습니다.', 'err'); return job; }
    const engine = A.createEngine({ sample, config: cfgFromPrefs() });
    try { const lim = sample.limits ? await sample.limits() : null; if (lim && lim.modelTiers) engine.setAllowedTiers(lim.modelTiers); } catch (e) { /* 기본 등급 사용 */ }
    const runner = A.createRunner({ engine, storage: N.storage, getWork: async (id) => { const w = await N.getWork(id); w.__profile = profileFor(w); w.__intensity = intensityFor(w); return w; }, updateWork: N.updateWork, onEvent: (e) => { U.job = e.job; refreshJobUI(); } });
    U.running = true; U.runs = (U.runs || 0) + 1; U.ctl = new AbortController(); U.job = job; U.t0 = Date.now(); refreshJobUI(true);
    U.timer = setInterval(() => refreshJobUI(), 1000);
    try { await runner.run(job, { signal: U.ctl.signal }); }
    catch (e) { job.status = 'failed'; job.pausedReason = '예기치 않은 오류: ' + ((e && e.message) || e); try { await N.storage.putJob(job); } catch (_) { /* 저장 실패는 화면에만 표시 */ } }
    finally { U.running = false; U.ctl = null; clearInterval(U.timer); }
    await learnAvg(job);
    if (job.resultVersionId && ['done', 'partial'].includes(job.status) && (job.type === 'draft' || (job.type === 'oneclick' && job.chainTag === 'wizard'))) {
      // 초고를 쓰고도 작품이 빈 "작업본 1"을 가리켜 집필 공간에 아무것도 안 보이던 문제를 막는다.
      await N.adoptVersion(job.workId, job.resultVersionId);
    }
    await N.afterVersionsChanged(); await N.loadWorks();
    refreshJobUI(true); notifyDone(job);
    if (job.status === 'done' && job.chainTag === 'wizard') await continueChain(job);
    return job;
  }
  function notifyDone(job) {
    const label = A.TYPE_LABEL[job.type] || job.type;
    if (job.status === 'done') toast(`${label}이(가) 끝났습니다.`);
    else if (job.status === 'partial') toast(`${label}이(가) 끝났지만 일부는 처리되지 않았습니다. 보고서를 확인하세요.`, 'err');
    else if (job.status === 'paused') toast(job.pausedReason || '작업이 멈췄습니다.', job.pausedReason && /중지/.test(job.pausedReason) ? '' : 'err');
    else if (job.status === 'failed') toast(job.pausedReason || '작업이 실패했습니다.', 'err');
  }
  async function learnAvg(job) {
    try {
      const prev = (await N.storage.getMeta('aiAvg')) || {};
      (job.log || []).forEach((l) => { if (l.ok && l.tier) { const e = prev[l.tier] = prev[l.tier] || { n: 0, ms: 0 }; if (e.n < 200) { e.n++; e.ms += l.ms; } } });
      await N.storage.setMeta('aiAvg', prev);
    } catch (e) { /* 추정만 덜 정확해진다 */ }
  }
  async function avgHistory() { const m = (await N.storage.getMeta('aiAvg')) || {}; const o = {}; Object.keys(m).forEach((k) => { if (m[k].n >= 3) o[k] = m[k].ms / m[k].n; }); return o; }

  /* 시작 전 확인: 예상 호출 수·시간, 전송·사용량 고지, 되돌릴 수 있음 */
  async function confirmRun(job, o) {
    if (!(await N.storage.getMeta('aiNoticeAck'))) {
      const ok = await new Promise((resolve) => modal({ title: 'AI 작업을 쓰기 전에', noBgClose: true, onClose: (v) => resolve(v === 'ok'),
        body: [h('ul', { class: 'stack', style: 'margin:0;padding-left:18px;gap:8px' }, [
          'AI 작업을 실행하면 해당 원고·설정집·메모가 Claude로 전송되어 처리됩니다.',
          '호출은 지금 보고 계신 분의 Claude 사용량을 씁니다. 처음 호출할 때 허용 여부를 묻는 창이 뜹니다.',
          '데이터 보존·학습 활용 정책은 Anthropic의 공식 문서에서 직접 확인하세요. 이 앱이 대신 보증하지 않습니다.',
          '모든 AI 작업은 새 버전으로 저장되고 원본은 바뀌지 않습니다. 결과는 “초고”이며 완성작이 아닙니다.'].map((t) => h('li', {}, t)))],
        actions: (close) => [h('button', { class: 'btn', onclick: () => close(null) }, '취소'), h('button', { class: 'btn primary', onclick: () => close('ok') }, '이해했습니다')] }));
      if (!ok) return false; await N.storage.setMeta('aiNoticeAck', true);
    }
    const est = A.estimateJob(job, cfgFromPrefs(), await avgHistory());
    const tiers = aiPrefs().tiers;
    return new Promise((resolve) => modal({ title: `${o.title} — 시작 전 확인`, noBgClose: true, onClose: (v) => resolve(v === 'ok'),
      body: [
        o.target ? h('div', {}, o.target) : null,
        h('dl', { class: 'kv' }, h('dt', {}, '예상 호출'), h('dd', {}, `약 ${fmt(est.calls)}회`), h('dt', {}, '예상 시간'), h('dd', {}, `약 ${est.minMinutes}~${est.maxMinutes}분 (추정, 실제는 다를 수 있음)`),
          h('dt', {}, '모델 등급'), h('dd', {}, `집필·개고·심사 ${TIER_LABEL[tiers.소설가]}/${TIER_LABEL[tiers.심사위원]}, 요약 ${TIER_LABEL[tiers.요약자]} (설정에서 바꿀 수 있음)`)),
        ...(o.notes || []).map((t) => h('div', { class: 'banner info' }, t)),
        h('div', { class: 'banner' }, '작업 중 이 창을 닫거나 새로고침하면 멈춥니다. 저장된 지점부터 이어서 진행할 수 있습니다. 호출은 보시는 분의 Claude 사용량을 쓰고, 원고가 Claude로 전송됩니다.')],
      actions: (close) => [h('button', { class: 'btn', onclick: () => close(null) }, '취소'), h('button', { class: 'btn primary', onclick: () => close('ok') }, '시작')] }));
  }
  async function launch(job, o) { if (!(await confirmRun(job, o))) return null; await N.storage.putJob(job); return execJob(job); }

  /* ───────────── 진행 표시 ───────────── */
  function refreshJobUI(force) {
    const now = Date.now(); if (!force && now - U.last < 400) return; U.last = now;
    updateStrip();
    document.querySelectorAll('[data-jobslot]').forEach((el) => { const j = jobForSlot(el); el.replaceChildren(...(j ? [jobPanel(j)] : [])); });
  }
  function jobForSlot(el) { const j = U.job; if (!j) return null; const want = el.getAttribute('data-jobslot'); return want === 'any' || want === j.workId ? j : null; }
  function updateStrip() {
    const el = $('#aistatus'); if (!el) return; el.replaceChildren();
    const j = U.job; if (!j) return;
    if (U.running) { const done = j.steps.filter((s) => ['done', 'refused', 'skipped'].includes(s.status)).length; el.append(h('div', { class: 'savestate', style: 'gap:8px' }, h('span', { class: 'dot', style: 'background:var(--accent)' }), `AI 작업 중 ${done}/${j.steps.length}`, h('button', { class: 'btn sm', onclick: () => { N.go(j.type === 'draft' || j.type === 'phase' ? 'wizard' : 'ai'); } }, '보기'), h('button', { class: 'btn sm', onclick: () => U.ctl && U.ctl.abort() }, '중지'))); }
  }
  const fmtSec = (ms) => { const s = Math.round(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s}초`; };

  function jobPanel(job) {
    const total = job.steps.length, done = job.steps.filter((s) => ['done', 'refused', 'skipped'].includes(s.status)).length;
    const live = U.running && U.job && U.job.id === job.id;
    const cur = job.steps.find((s) => s.status === 'running') || job.steps.find((s) => s.status === 'pending' || s.status === 'failed');
    const failed = job.steps.find((s) => s.status === 'failed');
    const pct = total ? Math.round((done / total) * 100) : 0;
    const st = h('span', { class: 'pill ' + (job.status === 'done' ? 'accent' : job.status === 'failed' || job.status === 'partial' ? 'warn' : ''), style: 'margin-left:6px' }, live ? '진행 중' : STATUS_TXT[job.status] || job.status);
    const unp = (job.report && job.report.unprocessed) || [];
    return h('div', { class: 'card stack', style: 'gap:10px;border-color:var(--accent)', 'data-jobid': job.id },
      h('div', { class: 'btn-row', style: 'justify-content:space-between' }, h('div', {}, h('b', {}, A.TYPE_LABEL[job.type] || job.type), st, h('span', { class: 'small muted', style: 'margin-left:8px' }, fmtDate(job.createdAt))),
        h('div', { class: 'small muted mono' }, `호출 ${job.stats ? job.stats.calls : 0}회` + (live ? ` · 경과 ${fmtSec(Date.now() - U.t0)}` : ''))),
      h('div', { style: 'height:8px;background:var(--surface-2);border-radius:99px;overflow:hidden' }, h('div', { style: `height:100%;width:${pct}%;background:var(--accent)` })),
      h('div', { class: 'small' }, live && cur ? `지금: ${cur.label} (${done}/${total} 단계 완료)` : `${done}/${total} 단계 완료` + (job.status === 'done' ? ' — 모든 단계를 마쳤습니다' : '')),
      job.pausedReason && !live ? h('div', { class: 'banner' + (job.status === 'failed' ? ' danger' : '') }, job.pausedReason) : null,
      unp.length ? h('div', { class: 'banner danger' }, `처리하지 못한 곳 ${unp.length}곳: ` + unp.slice(0, 6).map((u) => u.step).join(', ')) : null,
      job.status === 'done' && (job.report.warnings || []).length ? h('div', { class: 'banner' }, `주의 ${(job.report.warnings || []).length}건 — 보고서에서 확인하세요.`) : null,
      h('div', { class: 'btn-row' },
        live ? h('button', { class: 'btn danger', onclick: () => U.ctl && U.ctl.abort() }, '중지') : null,
        !live && ['paused', 'failed', 'pending'].includes(job.status) ? h('button', { class: 'btn primary', onclick: () => execJob(job) }, '이어서 진행') : null,
        !live && failed ? h('button', { class: 'btn', onclick: async () => { failed.status = 'skipped'; await N.storage.putJob(job); execJob(job); } }, '이 단계 건너뛰고 계속') : null,
        (job.state && job.state.proposals && job.state.proposals.length) ? h('button', { class: 'btn primary', onclick: () => openReview(job) }, `제안 검토 (${job.state.proposals.filter((p) => p.status === 'pending').length}개 대기)`) : null,
        ['done', 'partial'].includes(job.status) || job.report && job.resultVersionId ? h('button', { class: 'btn', onclick: () => showReport(job) }, '결과 보고서') : null,
        job.resultVersionId && !live ? h('button', { class: 'btn', onclick: () => openResult(job) }, job.type === 'convert' ? '변환본 열기' : '결과 버전 열기') : null),
      h('details', {}, h('summary', { class: 'small muted', style: 'cursor:pointer' }, '단계와 호출 기록'),
        h('div', { class: 'list', style: 'margin-top:8px;max-height:260px;overflow:auto' }, job.steps.map((s) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { class: 't' }, s.label), s.error ? h('div', { class: 'small', style: 'color:var(--danger)' }, s.error) : null), h('span', { class: 'small muted' }, STEP_TXT[s.status] || s.status)))),
        job.log && job.log.length ? h('div', { class: 'tbl-wrap', style: 'margin-top:8px;max-height:240px;overflow:auto' }, h('table', { class: 'tbl', style: 'min-width:0;font-size:12px' }, h('thead', {}, h('tr', {}, ['역할', '작업', '등급', '입력자', '출력자', '시간', '결과'].map((t) => h('th', {}, t)))), h('tbody', {}, job.log.slice(-60).map((l) => h('tr', {}, h('td', {}, l.role), h('td', {}, l.label || l.task), h('td', {}, TIER_LABEL[l.tier] || l.tier), h('td', { class: 'num' }, fmt(l.inChars)), h('td', { class: 'num' }, fmt(l.outChars)), h('td', { class: 'num' }, fmtSec(l.ms)), h('td', {}, l.ok ? '성공' : l.code || '실패')))))) : null));
  }
  async function openResult(job) {
    const v = await N.storage.getVersion(job.resultVersionId); if (!v) { toast('결과 버전을 찾을 수 없습니다.', 'err'); return; }
    if (v.workId !== (S.work && S.work.id)) { await N.openWork(v.workId, null, 'write', v.id); return; }
    await N.openVersion(v.id); N.go('write');
  }

  /* ───────────── 설정 카드 ───────────── */
  function settingsCard() {
    const p = aiPrefs();
    const sel = (role) => h('label', { class: 'fld' }, role, h('select', { onchange: (e) => { p.tiers[role] = e.target.value; savePrefs(); } }, ['quick', 'default', 'complex'].map((t) => h('option', { value: t, selected: p.tiers[role] === t }, TIER_LABEL[t]))));
    return h('div', { class: 'card stack' }, h('h2', {}, 'AI 설정'),
      h('div', { class: 'small muted' }, '역할마다 쓸 모델 등급을 정합니다. 정밀할수록 느리고 사용량이 많습니다. 집필·개고·심사는 정밀, 요약은 빠름이 기본입니다. 이 환경에서 지원하지 않는 등급은 자동으로 보통으로 바뀝니다.'),
      h('div', { class: 'grid2' }, Object.keys(P.ROLES).map(sel)),
      h('div', { class: 'grid2' },
        h('label', { class: 'fld' }, '한 번에 쓰게 할 장면 길이(자)', h('input', { type: 'number', min: 800, max: 6000, step: 100, value: p.chunkChars, onchange: (e) => { p.chunkChars = Math.min(6000, Math.max(800, +e.target.value || 2800)); savePrefs(); } })),
        h('label', { class: 'fld' }, '자기 교정 최대 반복', h('select', { onchange: (e) => { p.loopMax = +e.target.value; savePrefs(); } }, [1, 2, 3].map((n) => h('option', { value: n, selected: p.loopMax === n }, n + '회'))))),
      h('div', { class: 'card', style: 'padding:12px' }, intensityEditor(intensityDefaults(), savePrefs, '새 작품의 기본 정서 강도·수위')),
      h('label', { class: 'fld' }, '기본 자동화 정도', h('select', { onchange: (e) => { p.automation = e.target.value; savePrefs(); } }, AUTOS.map((a) => h('option', { value: a, selected: p.automation === a }, a + ' — ' + P.AUTOMATION[a])))),
      h('div', { class: 'small muted' }, `프롬프트 버전 ${P.PROMPT_VERSION}. 출력 길이에는 상한이 있어 긴 글은 장면·묶음 단위로 나눠 호출합니다. 호출이 너무 잦으면 한도에 걸려 작업이 멈출 수 있고, 그때는 “이어서 진행”을 누르면 됩니다.`));
  }

  /* ───────────── 작업 준비 도구 ───────────── */
  const stamp = () => { const d = new Date(); return `${d.getMonth() + 1}/${d.getDate()} ${N.pad(d.getHours())}:${N.pad(d.getMinutes())}`; };
  // 자동 작업 전에 기준 버전을 고정(스냅숏)한다. 작업 중 버전이면 지금 상태 그대로 고정.
  async function ensureFrozen(versionId) {
    await N.flushAndSave();
    if (S.ver.id === versionId) {
      if (!S.ver.frozen) { S.ver.frozen = true; S.ver.kind = '기타'; S.ver.label = `자동 작업 전 (${stamp()})`; S.ver.note = 'AI 작업 직전 상태를 자동으로 고정함'; S.dirty = true; await N.saveNow(); N.render(); }
      return S.ver;
    }
    const v = await N.storage.getVersion(versionId);
    if (!v.frozen) { v.frozen = true; await N.storage.putVersion(v); }
    return v;
  }
  const syncSel = (selEl, obj, key) => { if (![...selEl.options].some((o) => o.value === obj[key])) obj[key] = selEl.value; return selEl; };
  async function versionOptions(sel) {
    const metas = (await N.storage.listVersionMeta(S.work.id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return metas.map((m) => h('option', { value: m.id, selected: m.id === sel }, `${m.label}${m.frozen ? '' : ' (작업 중)'} · ${m.stats ? fmt(m.stats.withSpaces) + '자' : ''}`));
  }
  const chapterChars = (ver) => Object.fromEntries(ver.chapters.map((c, i) => [i, C.countWithSpaces(C.chapterText(c))]));

  /* ───────────── 새 작품 마법사 ───────────── */
  const GENRE_LIST = ['순문학(현실주의)', '역사', '미스터리', '스릴러', '로맨스', 'SF', '판타지', '호러', '무협', '청소년', '동화', '기타'];
  const FORM_PRESET = { 엽편: [8, 1], 단편: [70, 4], 중편: [200, 10], 장편: [500, 12], '연재(회차)': [120, 12] };
  const STYLE_NAMES = Object.keys(P.STYLE_PRESETS);
  const POVS = Object.keys(P.POV_TEXT);
  const defaultForm = () => ({ intensity: Object.assign({}, P.DEFAULT_INTENSITY), title: '', keywords: '', storyline: '', form: '단편', genres: ['순문학(현실주의)'], unit: 'sheets', amount: 70, chapterCount: 4, pov: '3인칭 제한', tense: '과거형', style: '한국적 현실주의', styleFree: '', tone: { weight: 5, humor: 4, tension: 5 }, era: '', place: '', season: '', ending: 'AI에게 맡김', forbidden: '', mode: 'step', polish: false, sampleText: '', fingerprint: '' });
  const saveWiz = () => N.storage.setMeta('wizard', { stage: U.wiz.stage, workId: U.wiz.workId, chain: U.wiz.chain, form: U.wiz.form }).catch(() => {});
  const resetWizard = () => { U.wiz = { stage: 'form', workId: null, chain: [], form: U.wiz.form || defaultForm() }; saveWiz(); };
  function makeBrief(F) {
    const chars = F.unit === 'sheets' ? Math.round(F.amount * 200) : Math.round(F.amount);
    return { keywords: F.keywords.trim(), storyline: F.storyline.trim(), form: F.form, genres: F.genres, target: { unit: F.unit, value: F.amount, chars }, chapterCount: F.chapterCount, pov: F.pov, tense: F.tense, style: F.style, styleFree: F.styleFree, tone: F.tone, setting: { era: F.era, place: F.place, season: F.season }, ending: F.ending === 'AI에게 맡김' ? '' : F.ending, forbidden: F.forbidden, mode: F.mode };
  }
  function chainEstimateJob(F, brief) {
    const n = brief.chapterCount, per = brief.target.chars / n;
    const fake = { id: 'x', bible: { design: { chapters: Array.from({ length: n }, () => ({ title: '', targetChars: per, scenes: [{}, {}] })) } } };
    const job = A.buildJob('draft', fake, { sceneCounts: Object.fromEntries(Array.from({ length: n }, (_, i) => [i, 2])), chapterChars: Object.fromEntries(Array.from({ length: n }, (_, i) => [i, per])) });
    job.steps = [A.step('idea', null, '구상'), A.step('design', null, '설계')].concat(job.steps);
    if (F.polish) { const oc = A.buildJob('oneclick', fake, { level: 4, automation: '적극형', loop: { on: true, max: aiPrefs().loopMax }, chapterChars: job.params.chapterChars }, { chapterCount: n }); job.steps = job.steps.concat(oc.steps); job.params.level = 4; job.params.loop = { on: true, max: aiPrefs().loopMax }; }
    return job;
  }

  async function renderWizard(main) {
    await getSample();
    if (!U.wiz.form) { const m = await N.storage.getMeta('wizard'); if (m) U.wiz = Object.assign(U.wiz, m); if (!U.wiz.form) U.wiz.form = defaultForm(); }
    const wrap = h('div', { class: 'stack' });
    main.append(h('div', { class: 'page-head' }, h('h1', {}, 'AI로 새 작품 쓰기'), h('div', { class: 'small muted' }, '재료 → 구상 → 시놉시스·구조 → 초고. 결과는 “초고”이며, 직접 고치거나 AI 개고로 이어가세요.')), availBanner(), wrap);
    await drawWizard(wrap);
  }
  async function drawWizard(wrap) {
    const W = U.wiz; wrap.replaceChildren();
    let work = W.workId ? await N.storage.getWork(W.workId) : null;
    if (W.workId && !work) { resetWizard(); work = null; }
    const stages = [['form', '① 재료'], ['idea', '② 구상'], ['design', '③ 시놉시스·구조'], ['draft', '④ 초고'], ['done', '완료']];
    const order = stages.map((s) => s[0]);
    wrap.append(h('div', { class: 'btn-row' }, stages.map(([k, t]) => h('span', { class: 'pill' + (W.stage === k ? ' accent' : ''), style: 'padding:4px 12px;font-size:13px' + (order.indexOf(k) < order.indexOf(W.stage) ? ';opacity:.6' : '') }, t)), W.workId ? h('button', { class: 'btn sm', style: 'margin-left:auto', onclick: async () => { if (U.running) { toast('AI 작업이 진행 중입니다. 먼저 중지하세요.', 'err'); return; } if (await askConfirm({ title: '새로 시작', message: '이 마법사를 처음 단계로 되돌립니다. 만들어 둔 작품과 버전은 보관함에 그대로 남습니다.', confirmText: '새로 시작' })) { resetWizard(); N.render(); } } }, '새로 시작') : null));
    wrap.append(h('div', { 'data-jobslot': W.workId || 'none' }, U.job && U.job.workId === W.workId && W.workId ? jobPanel(U.job) : null));
    if (W.stage === 'form' || !work) return wrap.append(wizardForm());
    if (W.stage === 'idea') return wrap.append(ideaStage(work));
    if (W.stage === 'design') return wrap.append(designStage(work));
    if (W.stage === 'draft') return wrap.append(await draftStage(work));
    if (W.stage === 'done') return wrap.append(await doneStage(work));
  }

  function wizardForm() {
    const F = U.wiz.form; let timer;
    const keep = () => { clearTimeout(timer); timer = setTimeout(saveWiz, 500); };
    const inp = (k, label, o) => { o = o || {}; const el = o.rows ? h('textarea', { class: 'field', rows: o.rows, placeholder: o.ph || '' }) : h('input', { type: 'text', placeholder: o.ph || '' }); el.value = F[k] || ''; el.setAttribute('aria-label', label); el.addEventListener('input', () => { F[k] = el.value; keep(); }); return h('label', { class: 'fld' }, label, el); };
    const sel = (k, label, opts, onch) => h('label', { class: 'fld' }, label, h('select', { 'aria-label': label, onchange: (e) => { F[k] = e.target.value; if (onch) onch(); keep(); } }, opts.map((o) => h('option', { value: o, selected: F[k] === o }, o))));
    const amount = h('input', { type: 'number', min: 1, 'aria-label': '분량', value: F.amount, onchange: (e) => { F.amount = Math.max(1, +e.target.value || 1); keep(); update(); } });
    const chapters = h('input', { type: 'number', min: 1, max: 12, 'aria-label': '장 수', value: F.chapterCount, onchange: (e) => { F.chapterCount = Math.min(12, Math.max(1, +e.target.value || 1)); e.target.value = F.chapterCount; keep(); update(); } });
    const unit = h('select', { 'aria-label': '분량 단위', onchange: (e) => { F.unit = e.target.value; keep(); update(); } }, [['sheets', '원고지 매수(200자)'], ['chars', '글자 수(공백 포함)']].map(([v, t]) => h('option', { value: v, selected: F.unit === v }, t)));
    const info = h('div', { class: 'small muted' });
    const update = () => { const chars = F.unit === 'sheets' ? F.amount * 200 : F.amount; info.textContent = `약 ${fmt(Math.round(chars))}자 · 장당 약 ${fmt(Math.round(chars / F.chapterCount))}자. ` + (chars > 60000 ? '긴 작품은 호출이 매우 많아집니다(수십~수백 회). 이번 버전은 최대 12장까지 한 번에 설계합니다.' : ''); };
    update();
    const formSel = h('select', { 'aria-label': '형식', onchange: (e) => { F.form = e.target.value; const p = FORM_PRESET[F.form]; if (p) { F.unit = 'sheets'; F.amount = p[0]; F.chapterCount = p[1]; amount.value = F.amount; chapters.value = F.chapterCount; unit.value = 'sheets'; } keep(); update(); } }, Object.keys(FORM_PRESET).map((k) => h('option', { value: k, selected: F.form === k }, k)));
    const tone = (k, label) => h('label', { class: 'fld' }, `${label}: ${F.tone[k]}`, (() => { const r = h('input', { type: 'range', min: 1, max: 10, value: F.tone[k], 'aria-label': label }); r.addEventListener('input', () => { F.tone[k] = +r.value; r.parentElement.firstChild.textContent = `${label}: ${r.value}`; keep(); }); return r; })());
    const fp = h('div', { class: 'small muted' }, F.fingerprint ? '문체 지문: ' + F.fingerprint : '');
    const startBtn = h('button', { class: 'btn primary', onclick: startWizard }, F.mode === 'auto' ? '완전 자동으로 시작' : '구상 만들기');
    const setMode = (m) => { F.mode = m; startBtn.textContent = m === 'auto' ? '완전 자동으로 시작' : '구상 만들기'; keep(); };
    const sample = h('textarea', { class: 'field', rows: 4, 'aria-label': '내 원고 샘플', placeholder: '내가 쓴 소설 몇 문단(500자 이상 권장)을 붙여 넣으면, 이 기기에서 문장 길이·대화 비율 같은 통계 지문만 뽑아 AI에게 알려 줍니다. 원고 전문은 저장하지 않습니다.' }); sample.value = F.sampleText || '';
    const genreBox = h('div', { class: 'btn-row' }, GENRE_LIST.map((g) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: F.genres.includes(g), onchange: (e) => { F.genres = e.target.checked ? F.genres.concat([g]) : F.genres.filter((x) => x !== g); keep(); } }), g)));
    return h('div', { class: 'card stack' },
      inp('title', '작품명 (비우면 AI 구상 뒤 정하세요)'), inp('keywords', '키워드 (짧게)', { ph: '예: 새벽 시장, 외상장부, 부부' }), inp('storyline', '스토리라인 / 시놉시스 / 트리트먼트 (아무 형태나, 길어도 됩니다)', { rows: 6 }),
      h('div', { class: 'grid2' }, h('label', { class: 'fld' }, '형식', formSel), h('label', { class: 'fld' }, '장 수 (최대 12)', chapters)),
      h('div', { class: 'grid2' }, h('label', { class: 'fld' }, '분량', amount), h('label', { class: 'fld' }, '단위', unit)), info,
      h('div', {}, h('div', { class: 'small muted', style: 'margin-bottom:4px' }, '장르 (복수 선택)'), genreBox),
      h('div', { class: 'grid2' }, sel('pov', '시점', POVS), h('label', { class: 'fld' }, '시제', h('select', { 'aria-label': '시제', onchange: (e) => { F.tense = e.target.value; keep(); } }, ['과거형', '현재형'].map((t) => h('option', { value: t, selected: F.tense === t }, t))))),
      h('div', { class: 'grid2' }, sel('style', '문체 스타일', STYLE_NAMES), inp('styleFree', '문체 추가 설명 (선택)', { ph: '예: 문장은 담담하게, 대화는 길게 이어서' })),
      h('details', {}, h('summary', { class: 'small', style: 'cursor:pointer' }, '내 문체를 AI에게 알리기 (선택)'), h('div', { class: 'stack', style: 'margin-top:8px' }, sample, h('button', { class: 'btn sm', onclick: () => { F.sampleText = sample.value; const r = C.styleFingerprint(sample.value); F.fingerprint = r.text; fp.textContent = r.text ? '문체 지문: ' + r.text : '샘플이 너무 짧거나 비었습니다.'; saveWiz(); } }, '문체 지문 만들기'), fp)),
      h('div', { class: 'grid2' }, tone('weight', '무게감'), tone('humor', '유머 비중')), tone('tension', '긴장도'),
      h('div', { class: 'grid2' }, inp('era', '배경: 시대'), inp('place', '배경: 장소')), inp('season', '배경: 계절'),
      sel('ending', '결말 방향', ['AI에게 맡김', '열린 결말', '닫힌 결말', '반전']), inp('forbidden', '쓰지 말아야 할 장치·소재·표현', { rows: 2 }),
      h('div', { class: 'card', style: 'padding:12px' }, intensityEditor(F.intensity || (F.intensity = Object.assign({}, intensityDefaults())), keep, '정서 강도·수위')),
      h('div', { class: 'stack', style: 'gap:6px' }, h('div', { class: 'small muted' }, '진행 방식'),
        h('label', { class: 'chk' }, h('input', { type: 'radio', name: 'wizmode', checked: F.mode === 'step', onchange: () => setMode('step') }), '단계별 확인 — 구상과 시놉시스·구조를 직접 고친 뒤 초고를 씁니다 (권장)'),
        h('label', { class: 'chk' }, h('input', { type: 'radio', name: 'wizmode', checked: F.mode === 'auto', onchange: () => setMode('auto') }), '완전 자동 — 구상부터 초고까지 멈추지 않고 진행'),
        h('label', { class: 'chk', style: 'margin-left:22px' }, h('input', { type: 'checkbox', checked: F.polish, onchange: (e) => { F.polish = e.target.checked; keep(); } }), '완전 자동일 때, 초고 뒤에 “원클릭 AI 완성”까지 이어서 실행')),
      h('div', { class: 'btn-row' }, startBtn));
  }
  async function startWizard() {
    const F = U.wiz.form;
    if (!F.storyline.trim() && !F.keywords.trim()) { toast('키워드나 스토리라인 중 하나는 적어 주세요.', 'err'); return; }
    if (U.running) { toast('AI 작업이 진행 중입니다.', 'err'); return; }
    const brief = makeBrief(F);
    const work = N.defaultWork({ title: F.title.trim() || '제목 없음 (AI 구상)', genre: F.genres.includes('역사') ? '역사소설' : F.form === '중편' ? '중편' : F.form === '장편' || F.form === '연재(회차)' ? '장편' : '단편', status: '구상', brief, aiGenerated: true, automation: '적극형', styleFingerprint: F.fingerprint, bible: {}, intensity: Object.assign({}, intensityDefaults(), F.intensity || {}), memo: 'AI 새 작품 마법사로 만든 작품입니다.' });
    const job = A.buildJob('phase', work, { phases: ['idea'] });
    const chain = F.mode === 'auto' ? ['design', 'draft'].concat(F.polish ? ['oneclick'] : []) : [];
    const est = F.mode === 'auto' ? chainEstimateJob(F, brief) : job;
    if (!(await confirmRun(est, { title: F.mode === 'auto' ? '완전 자동 집필' : 'AI 구상', target: `목표 분량 약 ${fmt(brief.target.chars)}자 · ${brief.chapterCount}개 장` + (F.mode === 'auto' ? ' · 구상부터' + (F.polish ? ' 원클릭 완성까지' : ' 초고까지') + ' 멈추지 않고 진행' : ''), notes: F.mode === 'auto' ? ['완전 자동에서도 결과는 “초고”입니다. 중간에 오류가 나면 그 지점에서 멈추고, 이어서 진행할 수 있습니다.'] : [] }))) return;
    const v = C.makeVersion({ workId: work.id, label: '작업본 1', kind: '작업본', chapters: [C.newChapter('제1장', '')] }); work.currentVersionId = v.id;
    await N.storage.putVersion(v); await N.storage.putWork(work); await N.loadWorks();
    U.wiz.workId = work.id; U.wiz.stage = 'idea'; U.wiz.chain = chain; saveWiz();
    if (chain.length) job.chainTag = 'wizard';
    await N.openWork(work.id, null, 'wizard'); await N.storage.putJob(job); await execJob(job); N.render();
  }
  async function continueChain(prev) {
    const W = U.wiz; if (W.workId !== prev.workId) return;
    if (!W.chain.length) { if (prev.type === 'oneclick' || prev.type === 'draft') { W.stage = 'done'; saveWiz(); if (S.view === 'wizard') N.render(); } return; }
    const next = W.chain.shift(); const work = await N.storage.getWork(W.workId); let job;
    if (next === 'design') { W.stage = 'design'; job = A.buildJob('phase', work, { phases: ['design'] }); }
    else if (next === 'draft') { W.stage = 'draft'; job = buildDraftJob(work); }
    else { const dj = (await N.storage.listJobs(W.workId)).filter((j) => j.type === 'draft').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]; const base = await N.storage.getVersion(dj.resultVersionId); job = A.buildJob('oneclick', work, { level: 4, automation: '적극형', baseVersionId: base.id, loop: { on: true, max: aiPrefs().loopMax }, chapterChars: chapterChars(base) }, { chapterCount: base.chapters.length }); W.stage = 'draft'; }
    job.chainTag = 'wizard'; saveWiz(); await N.storage.putJob(job); if (S.view === 'wizard') N.render();
    await execJob(job); if (S.view === 'wizard') N.render();
  }
  function buildDraftJob(work) {
    const chs = work.bible.design.chapters;
    return A.buildJob('draft', work, { sceneCounts: Object.fromEntries(chs.map((c, i) => [i, c.scenes.length])), chapterChars: Object.fromEntries(chs.map((c, i) => [i, c.targetChars])) });
  }

  /* 구상 단계 */
  const dbSave = (() => { let t; return (fn) => { clearTimeout(t); t = setTimeout(fn, 500); }; })();
  function ideaStage(work) {
    const idea = (work.bible && work.bible.idea) || null;
    if (!idea) return h('div', { class: 'card stack' }, h('div', {}, U.running ? '구상을 만드는 중입니다…' : '아직 구상이 없습니다.'), !U.running ? h('button', { class: 'btn primary', onclick: () => runIdea(work) }, '구상 만들기') : null);
    const edit = (k, label, rows) => { const el = h('textarea', { class: 'field', rows: rows || 2, 'aria-label': label }); el.value = idea[k] || ''; el.addEventListener('input', () => { idea[k] = el.value; dbSave(() => N.updateWork(work.id, (w) => { w.bible.idea[k] = el.value; })); }); return h('label', { class: 'fld' }, label, el); };
    const diff = h('textarea', { class: 'field', rows: 3, 'aria-label': '차별점' }); diff.value = (idea.differentiators || []).join('\n'); diff.addEventListener('input', () => { dbSave(() => N.updateWork(work.id, (w) => { w.bible.idea.differentiators = diff.value.split('\n').map((s) => s.trim()).filter(Boolean); })); });
    return h('div', { class: 'card stack' }, h('h2', {}, '구상'),
      idea.similar && idea.similar.length ? h('div', { class: 'banner' }, h('div', {}, h('b', {}, '알려진 작품과 닮은 점이 있다고 AI가 밝혔습니다. '), '이 점검은 완전하지 않으며 표절 검사기가 아닙니다.', h('ul', { style: 'margin:6px 0 0;padding-left:18px' }, idea.similar.map((s) => h('li', {}, `${s.title}: ${s.overlap}` + (s.differentiate ? ` → 차별화: ${s.differentiate}` : '')))))) : h('div', { class: 'small muted' }, 'AI가 닮은 작품을 찾지 못했다고 답했습니다(완전한 검사는 아닙니다).'),
      idea.assumed && idea.assumed.length ? h('div', { class: 'banner info' }, 'AI가 임의로 정한 값: ' + idea.assumed.join(' / ')) : null,
      edit('logline', '로그라인'), edit('coreIdea', '핵심 발상', 3), h('div', { class: 'grid2' }, edit('protagonistDesire', '주인공의 욕망', 3), edit('mainConflict', '주요 갈등', 3)), h('div', { class: 'grid2' }, edit('cause', '사건의 발생 원인', 3), edit('expectedEnding', '예상 결말', 3)),
      h('label', { class: 'fld' }, '작품의 차별점 (한 줄에 하나)', diff),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn', disabled: U.running, onclick: () => runIdea(work) }, '구상 다시 만들기'), h('button', { class: 'btn primary', disabled: U.running, onclick: () => runDesign(work, '') }, '이 구상으로 시놉시스·구조 만들기')));
  }
  async function runIdea(work) {
    if (U.running) return;
    if (work.bible && work.bible.idea && !(await askConfirm({ title: '구상 다시 만들기', message: '지금의 구상(직접 고친 내용 포함)이 새 결과로 바뀝니다. 계속할까요?', confirmText: '다시 만들기' }))) return;
    const job = A.buildJob('phase', work, { phases: ['idea'] }); if (!(await confirmRun(job, { title: 'AI 구상' }))) return;
    await N.storage.putJob(job); N.render(); await execJob(job); N.render();
  }
  async function runDesign(work, feedback) {
    if (U.running) return;
    const fresh = await N.storage.getWork(work.id);
    const job = A.buildJob('phase', fresh, { phases: ['design'], authorEdits: feedback }); if (!(await confirmRun(job, { title: 'AI 시놉시스·구조 설계', notes: feedback ? ['입력한 수정 요청을 반영해 다시 설계합니다. 지금 화면에서 직접 고친 내용은 새 결과로 바뀝니다.'] : [] }))) return;
    U.wiz.stage = 'design'; saveWiz(); await N.storage.putJob(job); N.render(); await execJob(job); N.render();
  }

  /* 시놉시스·구조 단계 */
  function designStage(work) {
    const d = work.bible && work.bible.design;
    if (!d) return h('div', { class: 'card stack' }, h('div', {}, U.running ? '시놉시스와 구조를 만드는 중입니다…' : '아직 설계안이 없습니다.'), !U.running ? h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', onclick: () => runDesign(work, '') }, '시놉시스·구조 만들기'), h('button', { class: 'btn', onclick: () => { U.wiz.stage = 'idea'; saveWiz(); N.render(); } }, '구상으로 돌아가기')) : null);
    const target = work.brief.target.chars; const total = d.chapters.reduce((a, c) => a + c.targetChars, 0);
    const upd = (fn) => { dbSave(() => N.updateWork(work.id, (w) => fn(w.bible.design, w))); };
    const syn = h('textarea', { class: 'field', rows: 5, 'aria-label': '시놉시스' }); syn.value = d.synopsis; syn.addEventListener('input', () => { d.synopsis = syn.value; upd((dd) => { dd.synopsis = syn.value; }); });
    const sumLine = h('div', { class: 'small' });
    const drawSum = () => { const t = d.chapters.reduce((a, c) => a + (+c.targetChars || 0), 0); sumLine.textContent = `장별 목표 합계 ${fmt(t)}자 / 전체 목표 ${fmt(target)}자` + (Math.abs(t - target) / target > 0.1 ? ' — 10% 넘게 다릅니다. 장별 분량을 조정하세요.' : ''); sumLine.style.color = Math.abs(t - target) / target > 0.1 ? 'var(--warn-fg)' : ''; }; drawSum();
    const charRows = d.characters.map((c, i) => h('div', { class: 'card stack', style: 'gap:6px;padding:10px' }, h('div', { class: 'grid2' }, ...['name', 'age', 'role', 'desire'].map((k) => { const el = h('input', { type: 'text', 'aria-label': `인물 ${i + 1} ${k}`, placeholder: { name: '이름', age: '나이', role: '역할', desire: '욕망' }[k] }); el.value = c[k] || ''; el.addEventListener('input', () => { c[k] = el.value; upd((dd) => { dd.characters[i][k] = el.value; }); }); return el; })), (() => { const el = h('input', { type: 'text', 'aria-label': `인물 ${i + 1} 말투`, placeholder: '말투' }); el.value = c.speech || ''; el.addEventListener('input', () => { c.speech = el.value; upd((dd) => { dd.characters[i].speech = el.value; }); }); return el; })()));
    const chRows = d.chapters.map((c, i) => h('div', { class: 'card stack', style: 'gap:6px;padding:10px' },
      h('div', { class: 'btn-row' }, h('b', {}, `${i + 1}장`), (() => { const el = h('input', { type: 'text', style: 'flex:1;min-width:160px', 'aria-label': `${i + 1}장 제목` }); el.value = c.title; el.addEventListener('input', () => { c.title = el.value; upd((dd) => { dd.chapters[i].title = el.value; }); }); return el; })(),
        (() => { const el = h('input', { type: 'number', min: 100, style: 'width:110px', 'aria-label': `${i + 1}장 목표 글자 수` }); el.value = c.targetChars; el.addEventListener('change', () => { const v = Math.max(100, +el.value || 100), k = v / (c.targetChars || v); c.targetChars = v; c.scenes.forEach((s) => { s.targetChars = Math.round(s.targetChars * k); }); drawSum(); upd((dd) => { dd.chapters[i].targetChars = v; dd.chapters[i].scenes.forEach((s) => { s.targetChars = Math.round(s.targetChars * k); }); }); }); return el; })(), h('span', { class: 'small muted' }, '자')),
      (() => { const el = h('textarea', { class: 'field', rows: 2, 'aria-label': `${i + 1}장 요약` }); el.value = c.summary; el.addEventListener('input', () => { c.summary = el.value; upd((dd, w) => { dd.chapters[i].summary = el.value; w.bible.chapterSummaries[i] = el.value; }); }); return el; })(),
      h('div', { class: 'small muted' }, `시점 ${c.pov || '-'} · 핵심 사건: ${(c.keyEvents || []).join(', ') || '-'} · 장면 ${c.scenes.length}개: ` + c.scenes.map((s) => `${clipS(s.summary, 24)}(${fmt(s.targetChars)}자)`).join(' / '))));
    const fb = h('textarea', { class: 'field', rows: 2, 'aria-label': '수정 요청', placeholder: '예: 2장과 3장의 순서를 바꾸고, 결말은 열어 둬 주세요.' });
    return h('div', { class: 'stack' },
      h('div', { class: 'card stack' }, h('h2', {}, '시놉시스'), syn, d.twists && d.twists.length ? h('div', { class: 'small muted' }, '반전·복선: ' + d.twists.join(' / ')) : null),
      h('div', { class: 'card stack' }, h('h2', {}, '등장인물'), ...charRows, d.relations.length ? h('div', { class: 'small muted' }, '관계: ' + d.relations.map((r) => `${r.a}↔${r.b} ${r.relation}`).join(', ')) : null),
      h('div', { class: 'card stack' }, h('h2', {}, '장별 구성'), sumLine, ...chRows),
      h('div', { class: 'card stack' }, h('label', { class: 'fld' }, 'AI에게 구조 수정 요청 (선택) — 직접 고치지 않고 다시 설계하게 할 때', fb),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn', disabled: U.running, onclick: () => runDesign(work, fb.value) }, '다시 설계'), h('button', { class: 'btn', onclick: () => { U.wiz.stage = 'idea'; saveWiz(); N.render(); } }, '구상으로 돌아가기'),
          h('button', { class: 'btn primary', disabled: U.running, onclick: () => runDraft(work) }, '확정하고 초고 집필'))));
  }
  const clipS = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };
  async function runDraft(work) {
    if (U.running) return;
    await N.flushAndSave(); const fresh = await N.storage.getWork(work.id);
    const job = buildDraftJob(fresh); const chars = fresh.bible.design.chapters.reduce((a, c) => a + c.targetChars, 0);
    if (!(await confirmRun(job, { title: 'AI 초고 집필', target: `${fresh.bible.design.chapters.length}개 장 · 목표 약 ${fmt(chars)}자`, notes: ['장마다 장면 단위로 쓰고, 끝나면 AI가 다시 읽어 문제를 고칩니다. 분량이 목표와 크게 어긋나면 그 사실을 보고서에 적습니다.'] }))) return;
    U.wiz.stage = 'draft'; saveWiz(); await N.storage.putJob(job); N.render(); await execJob(job);
    if (job.status === 'done' || job.status === 'partial') { U.wiz.stage = 'done'; saveWiz(); }
    N.render();
  }
  async function draftJobOf(work) { return (await N.storage.listJobs(work.id)).filter((j) => j.type === 'draft').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]; }
  async function draftStage(work) {
    const j = await draftJobOf(work);
    return h('div', { class: 'stack' }, !j && !U.running ? h('div', { class: 'card' }, '아직 집필을 시작하지 않았습니다.', h('div', { class: 'btn-row', style: 'margin-top:8px' }, h('button', { class: 'btn primary', onclick: () => runDraft(work) }, '초고 집필 시작'), h('button', { class: 'btn', onclick: () => { U.wiz.stage = 'design'; saveWiz(); N.render(); } }, '구조로 돌아가기'))) : null,
      j && !(U.job && U.job.id === j.id) ? jobPanel(j) : null);
  }
  async function doneStage(work) {
    const j = await draftJobOf(work); const oc = (await N.storage.listJobs(work.id)).filter((x) => x.type === 'oneclick').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const lengths = j && j.report && j.report.lengths;
    const finalId = () => (oc && oc.resultVersionId && ['done', 'partial'].includes(oc.status) ? oc.resultVersionId : j && j.resultVersionId) || null;
    return h('div', { class: 'card stack' }, h('h2', {}, '초고가 만들어졌습니다'),
      h('div', { class: 'muted' }, '이것은 “초고”입니다. 자동 검토를 거쳤지만 완성작이 아니므로, 직접 읽고 고치거나 AI 개고·원클릭 완성으로 이어가세요.'),
      lengths ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl', style: 'min-width:0' }, h('thead', {}, h('tr', {}, h('th', {}, '장'), h('th', { class: 'num' }, '목표'), h('th', { class: 'num' }, '실제'))), h('tbody', {}, lengths.map((l) => h('tr', {}, h('td', {}, l.chapter + '장'), h('td', { class: 'num' }, fmt(l.target)), h('td', { class: 'num', style: l.actual < l.target * 0.7 || l.actual > l.target * 1.4 ? 'color:var(--warn-fg);font-weight:600' : '' }, fmt(l.actual))))))) : null,
      j && j.report.final && j.report.target ? h('div', { class: 'small' }, `전체 ${fmt(j.report.final.chars)}자 / 목표 ${fmt(j.report.target)}자 (${Math.round(j.report.final.ratio * 100)}%)`) : null,
      j && j.report.unprocessed.length ? h('div', { class: 'banner danger' }, '처리되지 못한 장: ' + j.report.unprocessed.map((u) => u.step).join(', ')) : null,
      oc ? h('div', { class: 'banner info' }, `원클릭 AI 완성(${STATUS_TXT[oc.status]})까지 실행했습니다. 완성본은 “AI 작업실”의 작업 목록에서 열 수 있습니다.`) : null,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn primary', onclick: async () => { const t = finalId(); if (t) await N.adoptVersion(work.id, t); await N.openWork(work.id, null, 'write', t); } }, oc && oc.resultVersionId ? '완성본을 집필 공간에서 열기' : '초고를 집필 공간에서 열기'),
        oc && oc.resultVersionId && j && j.resultVersionId ? h('button', { class: 'btn', onclick: () => N.openWork(work.id, null, 'write', j.resultVersionId) }, '원래 초고 열기') : null,
        h('button', { class: 'btn', onclick: async () => { const t = finalId(); if (t) await N.adoptVersion(work.id, t); await N.openWork(work.id, null, 'ai', t); } }, 'AI 개고·원클릭 완성으로 이어가기'), j ? h('button', { class: 'btn', onclick: () => showReport(j) }, '집필 보고서') : null));
  }

  /* ───────────── AI 작업실 (작품을 연 상태) ───────────── */
  function uiState() {
    if (U.ui.workId !== S.work.id) {
      const p = aiPrefs(), ai = !!S.work.aiGenerated; const auto = ai ? '적극형' : p.automation;
      U.ui = { workId: S.work.id, rev: { level: AUTO_LEVEL[auto], automation: auto, loop: true, loopMax: p.loopMax, extra: '', scopeAll: true, scope: new Set(), base: S.ver.id }, one: { automation: auto, loop: true, loopMax: p.loopMax, base: S.ver.id }, conv: { dir: S.work.format === 'script' ? 'script2novel' : 'novel2script', format: SCRIPT_FORMATS[1], mode: MODES[0][0], minutes: 20, scenes: 12, chars: 0, title: '', base: S.ver.id, genre: '스릴러', keep: new Set(['인물', '핵심 사건', '결말', '배경']) }, judge: { base: S.ver.id, chance: false }, edits: { base: S.ver.id, passes: new Set(Object.keys(P.PASSES).filter((k) => P.PASSES[k].default)), maxEdits: 8, scopeAll: true, scope: new Set() }, proof: { base: S.ver.id }, period: { base: S.ver.id, era: (S.work.brief && S.work.brief.setting && [S.work.brief.setting.era, S.work.brief.setting.place].filter(Boolean).join(' / ')) || '' } };
    }
    return U.ui;
  }
  async function renderAI(main) {
    await getSample(); await N.flushAndSave();
    const w = S.work, ui = uiState();
    const jobsEl = h('div', { class: 'stack' }), slot = h('div', { 'data-jobslot': w.id }, U.job && U.job.workId === w.id ? jobPanel(U.job) : null);
    main.append(h('div', { class: 'page-head' }, h('h1', {}, 'AI 작업실'), h('div', { class: 'small muted' }, `${w.title} · 현재 버전 ${S.ver.label}${S.ver.frozen ? '(고정)' : ''}`)), availBanner(),
      h('div', { class: 'banner info' }, 'AI 작업은 모두 새 버전으로 저장되고 원본은 바뀌지 않습니다. 작업 직전에 기준 버전을 자동으로 고정합니다. 잠금한 단락은 바꾸지 않습니다.'), slot,
      h('div', { class: 'cols', style: 'margin-top:12px;align-items:start' }, await editsCard(ui), await reviseCard(ui), await proofCard(ui), await oneclickCard(ui), await convertCard(ui), await judgeCard(ui), await periodCard(ui)),
      h('div', { class: 'card stack', style: 'margin-top:14px' }, h('h2', {}, '작업 목록'), jobsEl),
      h('p', { class: 'small muted' }, '장면별 AI 작업은 “집필 공간”의 [장면 AI 작업] 버튼에서 실행합니다. 결말 재구성은 [장면 AI 작업]의 “장면 재구성/전체 재작성”을 마지막 장면에 쓰세요.'));
    await drawJobs(jobsEl);
  }
  async function drawJobs(el) {
    const jobs = (await N.storage.listJobs(S.work.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    el.replaceChildren(...(jobs.length ? jobs.map((j) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { class: 't' }, (A.TYPE_LABEL[j.type] || j.type) + ' ', h('span', { class: 'pill' }, STATUS_TXT[j.status] || j.status)), h('div', { class: 'small muted' }, `${fmtDate(j.createdAt)} · 호출 ${j.stats ? j.stats.calls : 0}회` + (j.pausedReason ? ' · ' + j.pausedReason : ''))),
      h('div', { class: 'btn-row', style: 'flex-wrap:nowrap' }, ['paused', 'failed', 'pending'].includes(j.status) && !(U.running) ? h('button', { class: 'btn sm primary', onclick: async () => { const r = await execJob(j); if (S.view === 'ai') N.render(); } }, '이어서') : null,
        h('button', { class: 'btn sm', onclick: () => showReport(j) }, '보고서'),
        h('button', { class: 'btn sm danger', disabled: U.running && U.job && U.job.id === j.id, onclick: async () => { if (await askConfirm({ title: '작업 기록 삭제', message: '이 작업의 기록(보고서·호출 기록)만 지웁니다. 결과로 만들어진 버전은 지워지지 않습니다.', confirmText: '기록 삭제', danger: true })) { await N.storage.deleteJob(j.id); if (U.job && U.job.id === j.id) U.job = null; N.render(); } } }, '삭제')))) : [h('div', { class: 'muted' }, '아직 실행한 AI 작업이 없습니다.')]));
  }
  const lockCount = (ver) => ver.chapters.reduce((a, c) => a + c.paragraphs.filter((p) => p.locked).length, 0);

  async function reviseCard(ui) {
    const R = ui.rev, base = h('select', { 'aria-label': '기준 버전', onchange: (e) => { R.base = e.target.value; } }, await versionOptions(R.base)); syncSel(base, R, 'base');
    const autoSel = h('select', { 'aria-label': '자동화 정도', onchange: (e) => { R.automation = e.target.value; R.level = AUTO_LEVEL[R.automation]; N.render(); } }, AUTOS.map((a) => h('option', { value: a, selected: R.automation === a }, `${a} — ${P.AUTOMATION[a]}`)));
    const chBox = h('div', { class: 'btn-row', hidden: R.scopeAll }, S.ver.chapters.map((c, i) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: R.scope.has(i), onchange: (e) => { e.target.checked ? R.scope.add(i) : R.scope.delete(i); } }), `${i + 1}장`)));
    const extra = h('textarea', { class: 'field', rows: 2, 'aria-label': '추가 지시', placeholder: '예: 2장의 대화를 더 길게 이어서, 설명은 줄여 주세요.' }); extra.value = R.extra; extra.addEventListener('input', () => { R.extra = extra.value; });
    return h('div', { class: 'card stack' }, h('h2', {}, 'AI 자동 개고'),
      h('div', { class: 'small muted' }, '원고를 읽고 문제를 진단한 뒤 실제로 고쳐 쓴 새 버전을 만듭니다. 수정 근거는 보고서에, 변경은 비교 화면에서 단락별로 되돌릴 수 있습니다.'),
      h('label', { class: 'fld' }, '기준 버전', base), intensitySummary(S.work),
      h('div', { class: 'stack', style: 'gap:6px' }, h('div', { class: 'small muted' }, '개고 수준'), ...[1, 2, 3, 4, 5].map((n) => h('label', { class: 'chk', style: 'align-items:flex-start' }, h('input', { type: 'radio', name: 'revlevel', checked: R.level === n, onchange: () => { R.level = n; } }), h('span', {}, h('b', {}, `${n}. ${P.LEVELS[n].name}`), h('span', { class: 'small muted' }, ' — ' + P.LEVELS[n].rule.split('.')[0] + '.'))))),
      h('label', { class: 'fld' }, '자동화 정도', autoSel),
      h('label', { class: 'chk' }, h('input', { type: 'radio', name: 'revscope', checked: R.scopeAll, onchange: () => { R.scopeAll = true; chBox.hidden = true; } }), '작품 전체'), h('label', { class: 'chk' }, h('input', { type: 'radio', name: 'revscope', checked: !R.scopeAll, onchange: () => { R.scopeAll = false; chBox.hidden = false; } }), '선택한 장만'), chBox,
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: R.loop, onchange: (e) => { R.loop = e.target.checked; } }), '자기 교정 루프 — 고친 뒤 독립적으로 다시 진단하고, 나빠지면 그 회차를 버림 (최대 ' + R.loopMax + '회)'),
      h('label', { class: 'fld' }, '추가 지시 (선택)', extra),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', disabled: U.running, onclick: runRevise }, '개고 시작')));
  }
  async function runRevise() {
    const ui = uiState(), R = ui.rev, w = S.work;
    if (U.running) return;
    if (!R.scopeAll && !R.scope.size) { toast('개고할 장을 하나 이상 고르세요.', 'err'); return; }
    const base = await ensureFrozen(R.base || S.ver.id);
    const scope = R.scopeAll ? base.chapters.map((_, i) => i) : [...R.scope].sort((a, b) => a - b);
    const params = { level: R.level, automation: R.automation, baseVersionId: base.id, scope, loop: { on: R.loop, max: R.loopMax }, extra: R.extra.trim(), levelFixed: true, chapterChars: chapterChars(base) };
    const job = A.buildJob('revise', w, params, { chapterCount: base.chapters.length });
    const lk = lockCount(base);
    await launch(job, { title: 'AI 자동 개고', target: `기준 “${base.label}” · ${scope.length}개 장 · ${P.LEVELS[R.level].name} · ${R.automation}`, notes: [`기준 버전 “${base.label}”은(는) 고정되어 그대로 보존됩니다. 결과는 새 버전으로 저장됩니다.`, lk ? `잠금한 단락 ${lk}개는 바뀌지 않습니다.` : null, R.level >= 4 ? '이 수준에서는 장면이 삭제·추가·재배치될 수 있습니다. 결과는 비교 화면에서 단락별로 되돌릴 수 있습니다.' : null].filter(Boolean) });
    if (S.view === 'ai') N.render();
  }

  async function oneclickCard(ui) {
    const O = ui.one, base = h('select', { 'aria-label': '기준 버전(원클릭)', onchange: (e) => { O.base = e.target.value; } }, await versionOptions(O.base)); syncSel(base, O, 'base');
    const autoSel = h('select', { 'aria-label': '자동화 정도(원클릭)', onchange: (e) => { O.automation = e.target.value; } }, AUTOS.map((a) => h('option', { value: a, selected: O.automation === a }, `${a} — ${P.AUTOMATION[a]}`)));
    return h('div', { class: 'card stack' }, h('h2', {}, '원클릭 AI 완성'),
      h('div', { class: 'small muted' }, '읽기·구조 분석 → 결함·개연성 분석 → 개고 전략 → 개고 → 문장·대화 재검토 → 문체 일관성 → 교열 → 연속성 검증 → 최종 원고 → 최종 심사까지 순서대로 실행합니다. 개고 수준은 전략 단계에서 AI가 정하되 자동화 정도가 허용하는 범위 안에서만 움직입니다.'),
      h('label', { class: 'fld' }, '기준 버전', base), h('label', { class: 'fld' }, '자동화 정도', autoSel),
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: O.loop, onchange: (e) => { O.loop = e.target.checked; } }), `자기 교정 루프 (최대 ${O.loopMax}회)`),
      h('div', { class: 'small muted' }, '교열은 AI의 판단이라 오류가 있을 수 있습니다. 명백한 오류만 반영하고 나머지는 목록으로 남깁니다. 응모 전에는 사람이나 전문 검사기로 한 번 더 확인하세요.'),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', disabled: U.running, onclick: runOneclick }, '원클릭 완성 시작')));
  }
  async function runOneclick() {
    const ui = uiState(), O = ui.one, w = S.work; if (U.running) return;
    const base = await ensureFrozen(O.base || S.ver.id);
    const params = { level: AUTO_LEVEL[O.automation], automation: O.automation, baseVersionId: base.id, loop: { on: O.loop, max: O.loopMax }, chapterChars: chapterChars(base) };
    const job = A.buildJob('oneclick', w, params, { chapterCount: base.chapters.length });
    const lk = lockCount(base);
    await launch(job, { title: '원클릭 AI 완성', target: `기준 “${base.label}” · ${base.chapters.length}개 장 · ${O.automation}`, notes: [`기준 버전 “${base.label}”은(는) 그대로 보존됩니다. 결과는 새 버전, 심사 결과는 별도 기록으로 남습니다.`, lk ? `잠금한 단락 ${lk}개는 바뀌지 않습니다.` : null, '일부 단계에서 모델이 처리를 거부하거나 오류가 나면 그 부분은 원문을 유지하고 보고서에 “미처리”로 표시합니다.'].filter(Boolean) });
    if (S.view === 'ai') N.render();
  }

  async function convertCard(ui) {
    const V = ui.conv, base = h('select', { 'aria-label': '원작 버전', onchange: (e) => { V.base = e.target.value; } }, await versionOptions(V.base)); syncSel(base, V, 'base');
    const box = h('div', { class: 'stack' });
    const draw = () => {
      const n2s = V.dir === 'novel2script', gen = V.dir === 'genre';
      box.replaceChildren(
        gen ? h('label', { class: 'fld' }, '목표 장르', h('select', { 'aria-label': '목표 장르', onchange: (e) => { V.genre = e.target.value; } }, Object.keys(P.GENRE_CONVENTIONS).map((g) => h('option', { value: g, selected: V.genre === g }, g)))) : null,
        gen ? h('div', {}, h('div', { class: 'small muted', style: 'margin-bottom:4px' }, '유지할 요소 (체크하지 않은 요소는 목표 장르에 맞게 바뀔 수 있습니다)'), h('div', { class: 'btn-row' }, ['인물', '핵심 사건', '결말', '배경', '시점', '문체'].map((k) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: V.keep.has(k), onchange: (e) => { e.target.checked ? V.keep.add(k) : V.keep.delete(k); } }), k)))) : null,
        n2s ? h('label', { class: 'fld' }, '시나리오 형식', h('select', { 'aria-label': '시나리오 형식', onchange: (e) => { V.format = e.target.value; } }, SCRIPT_FORMATS.map((f) => h('option', { value: f, selected: V.format === f }, f)))) : null,
        gen ? null : n2s ? h('div', { class: 'grid2' }, h('label', { class: 'fld' }, '목표 러닝타임(분)', h('input', { type: 'number', min: 1, value: V.minutes, 'aria-label': '러닝타임', onchange: (e) => { V.minutes = Math.max(1, +e.target.value || 20); } })), h('label', { class: 'fld' }, '목표 장면 수', h('input', { type: 'number', min: 1, value: V.scenes, 'aria-label': '장면 수', onchange: (e) => { V.scenes = Math.max(1, +e.target.value || 10); } }))) : h('label', { class: 'fld' }, '목표 분량(글자, 0이면 원작에 맞춤)', h('input', { type: 'number', min: 0, value: V.chars, 'aria-label': '목표 글자 수', onchange: (e) => { V.chars = Math.max(0, +e.target.value || 0); } })),
        h('div', { class: 'stack', style: 'gap:4px' }, h('div', { class: 'small muted' }, '변환 방식'), ...MODES.map(([k, d]) => h('label', { class: 'chk' }, h('input', { type: 'radio', name: 'convmode', checked: V.mode === k, onchange: () => { V.mode = k; } }), h('span', {}, h('b', {}, k), h('span', { class: 'small muted' }, ' — ' + d))))));
    };
    draw();
    const dirRad = (v, t) => h('label', { class: 'chk' }, h('input', { type: 'radio', name: 'convdir', checked: V.dir === v, onchange: () => { V.dir = v; draw(); } }), t);
    const title = h('input', { type: 'text', 'aria-label': '새 작품 이름', placeholder: `${S.work.title} — ${V.dir === 'novel2script' ? '시나리오' : '소설'}` }); title.value = V.title; title.addEventListener('input', () => { V.title = title.value; });
    return h('div', { class: 'card stack' }, h('h2', {}, '시나리오 ↔ 소설 · 장르 전환'),
      h('div', { class: 'small muted' }, '원작은 그대로 두고 새 작품(파생)으로 저장합니다. 원작과 변환본의 장면 대응표와, 핵심 사건·인물 관계를 바꾼 곳의 표시가 보고서에 나옵니다.'),
      h('div', { class: 'btn-row' }, dirRad('novel2script', '소설 → 시나리오'), dirRad('script2novel', '시나리오 → 소설'), dirRad('genre', '장르 전환')),
      h('label', { class: 'fld' }, '원작 버전', base), box, h('label', { class: 'fld' }, '새 작품 이름 (비우면 자동)', title),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', disabled: U.running, onclick: runConvert }, '변환 시작')));
  }
  async function runConvert() {
    const ui = uiState(), V = ui.conv, w = S.work; if (U.running) return;
    const base = await ensureFrozen(V.base || S.ver.id);
    const n2s = V.dir === 'novel2script', gen = V.dir === 'genre', srcChars = C.countWithSpaces(C.versionText(base));
    const nw = N.defaultWork({ title: V.title.trim() || `${w.title} — ${n2s ? '시나리오' : gen ? V.genre : '소설'}`, genre: '기타', status: '초고', format: n2s ? 'script' : 'novel', derivedFrom: { workId: w.id, versionId: base.id, kind: V.dir, title: w.title }, brief: w.brief, styleGuide: w.styleGuide, styleFingerprint: w.styleFingerprint, aiGenerated: true, memo: `「${w.title}」(${base.label})에서 AI로 변환한 작품입니다.` });
    const params = { direction: V.dir, targetGenre: gen ? V.genre : '', keep: gen ? [...V.keep] : [], baseVersionId: base.id, format: n2s ? V.format : '', modeText: `${V.mode} — ${MODES.find((m) => m[0] === V.mode)[1]}`, target: n2s ? { minutes: V.minutes, scenes: V.scenes } : { chars: V.chars || Math.round(srcChars * 2.5) }, newWork: nw };
    const chunks = A.convertChunks(base, Math.round(cfgFromPrefs().chunkChars * 1.3)).length;
    if (gen && !V.keep.size) { toast('유지할 요소를 하나 이상 고르세요.', 'err'); return; }
    const job = A.buildJob('convert', w, params, { chunks }); job.params.chapterChars = chapterChars(base);
    await launch(job, { title: n2s ? '소설 → 시나리오' : gen ? `장르 전환 → ${V.genre}` : '시나리오 → 소설', target: `원작 “${base.label}” (${fmt(srcChars)}자) → ${nw.title}`, notes: ['변환 결과는 새 작품으로 저장되고 원작은 바뀌지 않습니다. 핵심 사건이나 인물 관계를 바꾼 곳은 보고서에 따로 표시됩니다.'] });
    await N.loadWorks(); if (S.view === 'ai') N.render();
  }

  async function judgeCard(ui) {
    const J = ui.judge, base = h('select', { 'aria-label': '평가할 버전', onchange: (e) => { J.base = e.target.value; } }, await versionOptions(J.base)); syncSel(base, J, 'base');
    const rv = (S.work.reviews || []).slice().reverse();
    return h('div', { class: 'card stack' }, h('h2', {}, '전체 작품 진단 — 심사위원'),
      h('div', { class: 'small muted' }, '신춘문예 단편 심사 기준(100점 눈금, 감점 8항목)으로 냉정하게 심사합니다. 순서: 점수와 보관함 작품 대비 등수 → 버티는 것 → 감점(번호, 원문 인용, 고칠 방향) → 지면. 방금 읽은 원고는 1점, AI가 고친 원고는 2점 낮춰 보정합니다.'),
      h('label', { class: 'fld' }, '평가할 버전', base),
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: J.chance, onchange: (e) => { J.chance = e.target.checked; } }), '당선 가능성 추정도 보기 (주관적 추정)'),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', disabled: U.running, onclick: runJudge }, '진단 시작')),
      rv.length ? h('div', { class: 'list' }, h('div', { class: 'small muted' }, '지난 심사'), rv.slice(0, 6).map((r) => h('div', { class: 'row hit', onclick: () => showJudge(r, { chance: true }) }, h('div', { class: 'grow' }, h('div', { class: 't' }, r.scale === 100 ? `${r.verdict.score}점 · ${r.verdict.label}` : `${r.verdict.grade} · ${r.verdict.label} (예전 기준 평균 ${r.verdict.avg})`), h('div', { class: 'small muted' }, `${fmtDate(r.createdAt)} · ${r.versionLabel}`))))) : null);
  }
  async function runJudge() {
    const ui = uiState(), J = ui.judge; if (U.running) return;
    const base = await ensureFrozen(J.base || S.ver.id);
    const job = A.buildJob('judge', S.work, { versionId: base.id, chance: J.chance });
    const done = await launch(job, { title: '심사위원 진단', target: `“${base.label}” (${fmt(C.countWithSpaces(C.versionText(base)))}자)`, notes: ['평가는 원고에 근거해 냉정하게 이뤄지고, 등급과 확률은 문학적 추정입니다.'] });
    if (done && done.report && done.report.judge) { showJudge(done.report.judge, { chance: J.chance }); if (S.view === 'ai') N.render(); }
  }

  /* ───────────── 보고서 ───────────── */
  const sec = (t, ...kids) => h('div', { class: 'card stack', style: 'gap:8px' }, h('h2', {}, t), ...kids);
  const textOf = (s) => h('div', { style: 'white-space:pre-wrap;overflow-wrap:anywhere' }, s || '(없음)');
  function showJudge(rec, o) {
    modal({ title: '심사위원 보고서', wide: true, body: judgeEl(rec, o || {}), actions: (close) => h('button', { class: 'btn primary', onclick: () => close() }, '닫기') });
  }
  const DED_NAME = Object.fromEntries(P.DEDUCTIONS.map((d) => [d.no, d.key]));
  const scoreOf = (r) => (r && r.scale === 100 ? r.verdict.score : null);
  // 보관함 작품들의 최근 심사 점수(100점 눈금)로 등수를 매긴다
  async function rankEl(rec) {
    const el = h('div', { class: 'small' }, '보관함 작품 대비 등수 계산 중…');
    (async () => {
      const works = await N.storage.listWorks(); const rows = [];
      works.forEach((w) => { const last = (w.reviews || []).filter((x) => x.scale === 100).slice(-1)[0]; if (last) rows.push({ title: w.title, score: last.verdict.score, id: last.id, workId: w.id }); });
      if (!rows.some((r) => r.id === rec.id)) rows.push({ title: (S.work && S.work.title) || '이 작품', score: rec.verdict.score, id: rec.id });
      rows.sort((x, y) => y.score - x.score);
      const i = rows.findIndex((r) => r.id === rec.id), near = rows.filter((r) => r.id !== rec.id && Math.abs(r.score - rec.verdict.score) <= 3);
      el.textContent = rows.length < 2 ? '아직 비교할 다른 작품의 심사 기록이 없습니다.' : `보관함 작품 ${rows.length}편 가운데 ${i + 1}위 (` + rows.slice(0, 5).map((r) => `${r.title} ${r.score}`).join(' · ') + ')' + (near.length ? ` — ${near.map((r) => r.title).join(', ')}와(과)는 3점 이내라 순서가 바뀔 수 있습니다.` : '');
    })().catch(() => { el.textContent = '등수를 계산하지 못했습니다.'; });
    return el;
  }
  function judgeEl(rec, o) {
    if (rec.scale !== 100) return judgeElOld(rec, o);
    const R = rec.report, v = rec.verdict, c = v.correction || {};
    const prev = (S.work && S.work.reviews || []).filter((x) => x.scale === 100 && x.createdAt < rec.createdAt && x.id !== rec.id).slice(-1)[0];
    const rank = h('div', {}); rankEl(rec).then((el) => rank.replaceChildren(el));
    const rebuttals = h('div', { class: 'stack' }, ...((rec.rebuttals || []).map((r) => h('div', { class: 'card', style: 'padding:10px' }, h('div', { class: 'small muted' }, '작가 반론: ' + r.objection), textOf(r.answer)))));
    const ta = h('textarea', { class: 'field', rows: 3, 'aria-label': '반론', placeholder: '동의하지 않는 감점과 이유를 적으면, 심사위원이 반론을 검토해 평가를 유지하거나 고칩니다.' });
    const items = R.items ? P.DEDUCTIONS && A.JUDGE_KEYS.filter((k) => R.items[k]).map((k) => `${k} ${R.items[k].score}`).join(' · ') : '';
    return h('div', { class: 'stack' },
      h('div', { class: 'card stack' },
        h('div', { style: 'display:flex;gap:16px;align-items:center;flex-wrap:wrap' }, h('div', { style: 'font-size:44px;font-weight:700;line-height:1;color:var(--accent)' }, String(v.score)),
          h('div', {}, h('div', { style: 'font-size:16px;font-weight:600' }, `종합 판정: ${v.label} (${v.grade}) · ${v.submit}`), h('div', { class: 'small muted' }, `100점 눈금 · ${rec.versionLabel} · ${fmtDate(rec.createdAt)}`))),
        h('div', { class: 'small' }, `원점수 ${v.raw} → 보정 ${v.score} (${c.delta}점): ${c.reason || ''}` + (prev ? ` · 직전 심사 ${prev.verdict.score}점 대비 ${v.score - prev.verdict.score >= 0 ? '+' : ''}${v.score - prev.verdict.score}` : '')),
        rec.afterRevision ? h('div', { class: 'banner' }, 'AI가 고친 원고를 AI가 다시 읽고 매긴 “개고 후 점수”입니다. 같은 계열 모델의 평가는 후해지기 쉬워 예상치로만 보세요.') : null,
        R.genrePenalty && R.genrePenalty.applied ? h('div', { class: 'banner' }, '장르물·상업 시대물 감점 반영: ' + R.genrePenalty.reason) : null,
        rank, h('div', { class: 'small muted' }, '눈금: 88 이상 당선권 상단 · 85~87 당선 경쟁권 · 80~84 낼 만함 · 80 미만은 내지 않는 쪽을 권함'),
        h('div', { class: 'banner' + (rec.full ? ' info' : '') }, '읽은 범위: ' + rec.coverage), h('div', { class: 'small muted' }, rec.disclaimer)),
      sec('버티는 것', R.keeps.length ? h('ul', { style: 'margin:0;padding-left:18px' }, R.keeps.map((k) => h('li', {}, h('b', {}, k.what), k.quote ? ' — “' + k.quote + '”' : ''))) : textOf('(원고에서 확인되는 근거를 찾지 못했습니다)')),
      sec(`감점 (${R.deductions.length})`, R.deductions.length ? h('ol', { style: 'margin:0;padding-left:20px', class: 'stack' }, R.deductions.map((d) => h('li', {}, h('div', {}, h('span', { class: 'pill warn' }, `${d.no}. ${DED_NAME[d.no] || ''}`), d.points != null ? h('span', { class: 'small muted', style: 'margin-left:6px' }, `−${d.points}`) : null), h('div', { class: 'ctx', style: 'margin-top:4px' }, '“' + d.quote + '”'), h('div', { class: 'small' }, d.problem), d.fix ? h('div', { class: 'small', style: 'color:var(--accent)' }, '고칠 방향: ' + d.fix) : null))) : textOf('(감점 없음)'),
        R.droppedQuotes ? h('div', { class: 'small muted' }, `원고에서 확인되지 않는 인용이어서 버린 항목 ${R.droppedQuotes}개`) : null),
      sec('지면', textOf(R.venue), h('div', { class: 'small muted' }, '올해 요강(분량, 편수 제한, 마감)은 확인하지 못했습니다. 공모전 화면에서 공식 공고를 확인해 적어 두세요.')),
      R.finalReview ? sec('심사평', textOf(R.finalReview)) : null,
      items ? h('div', { class: 'small muted' }, '참고 항목 점수(10점): ' + items) : null,
      o.chance && R.winChancePercent != null ? h('div', { class: 'banner' }, `당선 가능성 추정: 약 ${R.winChancePercent}% — ${R.winChanceBasis || ''} 실제 통계가 아니라 문학적 판단에 근거한 주관적 추정입니다.`) : null,
      sec('작가 반론', rebuttals, ta, h('div', { class: 'btn-row' }, h('button', { class: 'btn', disabled: U.running, onclick: async (e) => { if (!ta.value.trim()) return; e.target.disabled = true; try { const ans = await rebut(rec, ta.value.trim()); rec.rebuttals = (rec.rebuttals || []).concat([{ objection: ta.value.trim(), answer: ans, at: C.nowIso() }]); await N.updateWork(S.work.id, (w) => { const t = (w.reviews || []).find((x) => x.id === rec.id); if (t) t.rebuttals = rec.rebuttals; }); rebuttals.append(h('div', { class: 'card', style: 'padding:10px' }, h('div', { class: 'small muted' }, '작가 반론: ' + ta.value.trim()), textOf(ans))); ta.value = ''; } catch (err) { toast('반론을 검토하지 못했습니다: ' + (err.message || err.code), 'err'); } e.target.disabled = false; } }, '반론 검토 요청'))));
  }
  function judgeElOld(rec, o) {
    const R = rec.report, v = rec.verdict, prev = (S.work && S.work.reviews || []).filter((x) => x.createdAt < rec.createdAt && x.id !== rec.id).slice(-1)[0];
    const bar = (k) => { const s = R.scores[k]; const pv = prev && prev.report.scores[k]; return h('div', { class: 'stack', style: 'gap:2px' }, h('div', { class: 'bar' }, h('span', {}, k), h('i', { style: `width:${s.score * 10}%` }), h('span', { class: 'mono' }, s.score + (pv ? ` (${s.score - pv.score >= 0 ? '+' : ''}${s.score - pv.score})` : ''))), h('div', { class: 'small' }, s.reason), s.evidence && s.evidence.length ? h('div', { class: 'small muted' }, '근거: ' + s.evidence.join(' / ')) : null); };
    const rebuttals = h('div', { class: 'stack' }, ...((rec.rebuttals || []).map((r) => h('div', { class: 'card', style: 'padding:10px' }, h('div', { class: 'small muted' }, '작가 반론: ' + r.objection), textOf(r.answer)))));
    const ta = h('textarea', { class: 'field', rows: 3, 'aria-label': '반론', placeholder: '동의하지 않는 지적과 이유를 적으면, 심사위원이 반론을 검토해 평가를 유지하거나 고칩니다.' });
    return h('div', { class: 'stack' },
      h('div', { class: 'card stack' }, h('div', { style: 'display:flex;gap:16px;align-items:center;flex-wrap:wrap' }, h('div', { style: 'font-size:44px;font-weight:700;line-height:1;color:var(--accent)' }, v.grade), h('div', {}, h('div', { style: 'font-size:16px;font-weight:600' }, `종합 판정: ${v.label}`), h('div', { class: 'small muted' }, `다섯 항목 평균 ${v.avg}점 · ${rec.versionLabel} · ${fmtDate(rec.createdAt)}`))),
        h('div', { class: 'banner' + (rec.full ? ' info' : '') }, '읽은 범위: ' + rec.coverage), h('div', { class: 'small muted' }, rec.disclaimer + (prev ? ' 괄호는 직전 심사 대비 점수 변화입니다.' : ''))),
      sec('항목별 점수', ...A.JUDGE_KEYS.map(bar)),
      sec('2. 작품의 가장 큰 장점', textOf(R.strengths)), sec('3. 작품의 가장 치명적인 약점', textOf(R.fatalWeakness)), sec('4. 서사 구조 분석', textOf(R.structure)), sec('5. 인물 분석', textOf(R.characters)), sec('6. 문장 분석', textOf(R.prose)), sec('7. 결말 분석', textOf(R.ending)), sec('8. 당선 경쟁에서 불리한 요소', textOf(R.disadvantages)),
      sec('9. 개고가 필요한 부분', R.revisionNeeds.length ? h('ul', { style: 'margin:0;padding-left:18px' }, R.revisionNeeds.map((x) => h('li', {}, `${x.where}: ${x.what}`))) : textOf('')), sec('10. 최종 심사평', textOf(R.finalReview)),
      o.chance && R.winChancePercent != null ? h('div', { class: 'banner' }, `당선 가능성 추정: 약 ${R.winChancePercent}% — ${R.winChanceBasis || ''} 실제 통계가 아니라 문학적 판단에 근거한 주관적 추정입니다.`) : null,
      sec('작가 반론', rebuttals, ta, h('div', { class: 'btn-row' }, h('button', { class: 'btn', disabled: U.running, onclick: async (e) => { if (!ta.value.trim()) return; e.target.disabled = true; try { const ans = await rebut(rec, ta.value.trim()); rec.rebuttals = (rec.rebuttals || []).concat([{ objection: ta.value.trim(), answer: ans, at: C.nowIso() }]); await N.updateWork(S.work.id, (w) => { const t = (w.reviews || []).find((x) => x.id === rec.id); if (t) t.rebuttals = rec.rebuttals; }); rebuttals.append(h('div', { class: 'card', style: 'padding:10px' }, h('div', { class: 'small muted' }, '작가 반론: ' + ta.value.trim()), textOf(ans))); ta.value = ''; } catch (err) { toast('반론을 검토하지 못했습니다: ' + (err.message || err.code), 'err'); } e.target.disabled = false; } }, '반론 검토 요청'))));
  }
  async function rebut(rec, objection) {
    const sample = await getSample(); if (!sample) throw new Error('AI를 사용할 수 없습니다.');
    const engine = A.createEngine({ sample, config: cfgFromPrefs() });
    const base = await N.storage.getVersion(rec.versionId);
    const excerpt = base ? A.buildJudgeInput(base, S.work, 60000).text : '';
    const r = await engine.call({ role: '심사위원', task: 'rebuttal', label: '반론 검토', prompt: P.T.rebuttal({ report: JSON.stringify(rec.report), objection, excerpt }) });
    return r.text;
  }

  function showReport(job) {
    const r = job.report || {}, body = [];
    body.push(h('dl', { class: 'kv' }, h('dt', {}, '작업'), h('dd', {}, A.TYPE_LABEL[job.type] || job.type), h('dt', {}, '상태'), h('dd', {}, STATUS_TXT[job.status] || job.status), h('dt', {}, '호출'), h('dd', {}, `${job.stats ? job.stats.calls : 0}회 · 입력 ${fmt(job.stats ? job.stats.inChars : 0)}자 · 출력 ${fmt(job.stats ? job.stats.outChars : 0)}자`), h('dt', {}, '프롬프트 버전'), h('dd', {}, P.PROMPT_VERSION)));
    if ((r.unprocessed || []).length) body.push(h('div', { class: 'banner danger' }, h('div', {}, h('b', {}, '처리하지 못한 곳 (원문·빈칸 그대로 남아 있음)'), h('ul', { style: 'margin:6px 0 0;padding-left:18px' }, r.unprocessed.map((u) => h('li', {}, `${u.step} — ${u.reason}`))))));
    if ((r.warnings || []).length) body.push(sec('주의', h('ul', { style: 'margin:0;padding-left:18px' }, r.warnings.map((x) => h('li', {}, x)))));
    if (job.type === 'draft') {
      if (r.lengths) body.push(sec('분량', h('div', { class: 'small' }, `목표 ${fmt(r.target)}자 → 실제 ${fmt(r.final.chars)}자 (${Math.round(r.final.ratio * 100)}%)`), h('table', { class: 'tbl', style: 'min-width:0' }, h('thead', {}, h('tr', {}, h('th', {}, '장'), h('th', { class: 'num' }, '목표'), h('th', { class: 'num' }, '실제'))), h('tbody', {}, r.lengths.map((l) => h('tr', {}, h('td', {}, l.chapter + '장'), h('td', { class: 'num' }, fmt(l.target)), h('td', { class: 'num' }, fmt(l.actual))))))));
      if (r.reviews) body.push(sec('자동 검토', h('table', { class: 'tbl', style: 'min-width:0' }, h('thead', {}, h('tr', {}, h('th', {}, '장'), h('th', { class: 'num' }, '지적'), h('th', { class: 'num' }, '중요 이상'), h('th', {}, '반영'))), h('tbody', {}, r.reviews.filter(Boolean).map((x) => h('tr', {}, h('td', {}, x.chapter + '장'), h('td', { class: 'num' }, x.issues), h('td', { class: 'num' }, x.serious), h('td', {}, x.fixed ? '새 판에 반영' : x.serious ? '반영 못함' : '-')))))));
    }
    if (job.type === 'edits') body.push(sec('개고 제안', h('div', {}, r.verifyNote || ''), h('div', { class: 'small muted' }, Object.entries(r.byPass || {}).map(([k, n]) => `${k} ${n}개`).join(' · ')), r.appliedCount ? h('div', { class: 'small' }, `지금까지 적용한 제안 ${r.appliedCount}곳`) : null, h('button', { class: 'btn primary', onclick: () => { document.querySelectorAll('.modal-bg').forEach((e) => e.remove()); openReview(job); } }, '제안 검토 화면으로')));
    if (job.type === 'proofread' && job.state.proposals && job.state.proposals.length) body.push(h('button', { class: 'btn primary', onclick: () => { document.querySelectorAll('.modal-bg').forEach((e) => e.remove()); openReview(job); } }, `권장·작가 확인 제안 ${job.state.proposals.length}개 검토`));
    if ((job.type === 'revise' || job.type === 'oneclick' || job.type === 'proofread') && job.resultVersionId && r.table) body.push(h('div', { class: 'card stack' }, h('h2', {}, '마무리 보고'), h('div', { 'data-wrap': job.id }, '불러오는 중…'), h('button', { class: 'btn sm', onclick: () => exportTable(r.table, A.TYPE_LABEL[job.type]) }, '개고 대조표 내보내기')));
    if (job.type === 'revise' || job.type === 'oneclick' || job.type === 'proofread') reviseSections(job, body);
    if (job.type === 'convert') {
      body.push(sec('결과', h('div', {}, `변환본 ${fmt((r.final || {}).chars)}자` + (r.final && r.final.scenes ? ` · 장면 ${r.final.scenes}개` : '')), job.state && job.state.newWorkId ? h('button', { class: 'btn', onclick: () => N.openWork(job.state.newWorkId) }, '변환본 작품 열기') : null));
      if ((r.coreChanges || []).length) body.push(sec('핵심 사건·인물 관계를 바꾼 곳', h('ul', { style: 'margin:0;padding-left:18px' }, r.coreChanges.map((c) => h('li', {}, `${c.target} ← ${c.source}: ${c.note || '변경'}`)))));
      if ((r.sceneMap || []).length) body.push(sec('원작 ↔ 변환본 장면 대응표', h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl', style: 'min-width:0' }, h('thead', {}, h('tr', {}, ['변환본', '원작', '관계', '비고'].map((t) => h('th', {}, t)))), h('tbody', {}, r.sceneMap.map((s) => h('tr', {}, h('td', {}, s.target), h('td', {}, s.source), h('td', {}, h('span', { class: 'pill ' + (s.relation === '유지' ? '' : s.relation === '신규' ? 'accent' : 'warn') }, s.relation), s.coreChange ? h('span', { class: 'pill warn', style: 'margin-left:4px' }, '핵심 변경') : null), h('td', {}, s.note))))))));
    }
    if (job.type === 'period' && r.period) body.push(periodReportEl(r.period));
    if (job.type === 'continuity' && r.continuity) reviseSections(job, body);
    if (job.type === 'judge' && r.judge) body.push(judgeEl(r.judge, { chance: job.params.chance }));
    if (job.resultVersionId && r.table) N.storage.getVersion(job.resultVersionId).then((ver) => { const el = document.querySelector(`[data-wrap="${job.id}"]`); if (el && ver) el.replaceChildren(wrapReport({ made: `“${ver.label}”을(를) 만들었습니다(기준 버전은 그대로).`, entries: r.table, ver, cascade: r.cascade, extra: (r.unprocessed || []).map((u) => `처리하지 못함: ${u.step} — ${u.reason}`) })); }).catch(() => {});
    modal({ title: `결과 보고서 — ${A.TYPE_LABEL[job.type] || job.type}`, wide: true, body: h('div', { class: 'stack' }, body),
      actions: (close) => [job.resultVersionId && job.params.baseVersionId && job.type !== 'convert' ? h('button', { class: 'btn', onclick: () => { close(); S.cmpA = job.params.baseVersionId; S.cmpB = job.resultVersionId; N.go('compare'); } }, '원본과 비교') : null, job.resultVersionId ? h('button', { class: 'btn', onclick: () => { close(); openResult(job); } }, '결과 버전 열기') : null, h('button', { class: 'btn primary', onclick: () => close() }, '닫기')] });
  }
  function reviseSections(job, body) {
    const r = job.report;
    if (r.diff) body.push(sec('원본 대비 변경', h('div', { class: 'btn-row' }, h('span', { class: 'pill' }, `같음 ${r.diff.same}`), h('span', { class: 'pill warn' }, `수정 ${r.diff.mod}`), h('span', { class: 'pill accent' }, `추가 ${r.diff.add}`), h('span', { class: 'pill', style: 'background:var(--del-bg);color:var(--del-fg)' }, `삭제 ${r.diff.del}`)), r.base && r.final ? h('div', { class: 'small muted' }, `${fmt(r.base.chars)}자 → ${fmt(r.final.chars)}자 (기준 “${r.base.label}”)`) : null));
    if ((r.deleted || []).length) body.push(sec('삭제된 단락', ...r.deleted.slice(0, 15).map((d) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { class: 'small muted' }, d.chapter), h('div', { class: 'ctx' }, clipS(d.text, 160)))))));
    if ((r.added || []).length) body.push(sec('추가된 단락', ...r.added.slice(0, 15).map((d) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { class: 'small muted' }, d.chapter), h('div', { class: 'ctx' }, clipS(d.text, 160)))))));
    if ((r.examples || []).length) body.push(sec('주요 문장 수정 사례', ...r.examples.slice(0, 8).map((e) => h('div', { class: 'diff', style: 'grid-template-columns:1fr 1fr' }, h('div', { class: 'c l del' }, e.before), h('div', { class: 'c r add' }, e.after)))));
    if ((r.loops || []).length) body.push(sec('자기 교정 루프', h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl', style: 'min-width:0' }, h('thead', {}, h('tr', {}, ['장', '회차', '이전 문제', '해결', '악화', '새 문제', '고친 뒤 문제', '결정'].map((t) => h('th', {}, t)))), h('tbody', {}, r.loops.map((l) => h('tr', {}, h('td', {}, l.chapter + '장'), h('td', {}, l.round), h('td', { class: 'num' }, l.before), h('td', { class: 'num' }, l.resolved), h('td', { class: 'num' }, l.worse), h('td', { class: 'num' }, l.newIssues), h('td', { class: 'num' }, l.after), h('td', {}, l.decision))))))));
    if (r.structure && r.structure.issues.length) body.push(sec('구조 진단', h('ul', { style: 'margin:0;padding-left:18px' }, r.structure.issues.map((i) => h('li', {}, `[${i.severity}] ${i.chapters.join(',')}장: ${i.problem} → ${i.fix}`)))));
    if (r.strategy) body.push(sec('개고 전략', h('div', { class: 'small' }, `권장 수준 ${r.strategy.level} (${P.LEVELS[r.strategy.level].name}) · 실제 적용 ${job.params.level}`), r.strategy.global.length ? h('div', { class: 'small' }, r.strategy.global.join(' / ')) : null));
    if (r.proofread) body.push(sec('교열 내역 (AI 판단 — 맞춤법 검사기가 아닙니다)', h('div', { class: 'small' }, `반영한 확정 오류 ${r.proofread.applied.length}건 · 권장 ${r.proofread.recommended.length}건 · 작가 확인 ${r.proofread.confirm.length}건 · 원문에서 못 찾아 버린 항목 ${r.proofread.notFound}건`),
      ...r.proofread.applied.slice(0, 20).map((f) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { class: 'small muted' }, `${f.chapter}장 · ${f.reason}`), h('div', { class: 'ctx' }, h('s', {}, f.orig), ' → ', h('b', {}, f.fixed))))), r.proofread.recommended.length ? h('details', {}, h('summary', { class: 'small', style: 'cursor:pointer' }, '반영하지 않은 권장 표현'), ...r.proofread.recommended.slice(0, 30).map((f) => h('div', { class: 'small' }, `${f.chapter}장: ${f.orig} → ${f.fixed} (${f.reason})`))) : null, r.proofread.confirm.length ? h('details', {}, h('summary', { class: 'small', style: 'cursor:pointer' }, '작가 확인 필요 (임의로 고치지 않음)'), ...r.proofread.confirm.slice(0, 30).map((f) => h('div', { class: 'small' }, `${f.chapter}장: ${f.orig} → ${f.fixed} (${f.reason})`))) : null));
    if (r.continuity) body.push(sec('연속성 검증', r.continuity.fixed.length ? h('div', {}, h('div', { class: 'small muted' }, '고친 설정 충돌'), h('ul', { style: 'margin:0;padding-left:18px' }, r.continuity.fixed.map((c) => h('li', {}, `${c.chapter}장 [${c.kind}] ${c.problem} (확정: ${c.established})`)))) : h('div', { class: 'muted' }, '자동으로 고친 충돌은 없습니다.'), r.continuity.confirm.length ? h('div', {}, h('div', { class: 'small muted' }, '작가 확인이 필요한 곳 (고치지 않음)'), h('ul', { style: 'margin:0;padding-left:18px' }, r.continuity.confirm.map((c) => h('li', {}, `${c.chapter}장 [${c.kind}] ${c.problem}` + (c.question ? ' — ' + c.question : ''))))) : null));
    if (r.style && r.style.inconsistent.length) body.push(sec('문체 일관성', h('ul', { style: 'margin:0;padding-left:18px' }, r.style.inconsistent.map((x) => h('li', {}, `${x.no}장: ${x.problem || ''} ${x.instruction ? '→ ' + x.instruction : ''}`)))));
    if (r.judge) body.push(sec('최종 심사위원 평가', judgeEl(r.judge, { chance: false })));
  }

  /* ───────────── 정서 강도·수위 ───────────── */
  function intensityDefaults() { const p = aiPrefs(); p.intensity = Object.assign({}, P.DEFAULT_INTENSITY, p.intensity || {}); return p.intensity; }
  function intensityFor(w) { return Object.assign({}, intensityDefaults(), (w && w.intensity) || {}); }
  const MATURITY_LABEL = { adult: '성인 문학 — 성·폭력·죽음·중독 등 어두운 장면을 피하거나 순화하지 않음', general: '일반 — 노골적 묘사는 암시로 처리' };
  const intensityNote = () => h('div', { class: 'small muted' }, '“성인 문학”은 이 작품이 어두운 소재를 정면으로 다루는 성인 문학이라는 맥락을 AI에 알려, 불필요한 회피·순화를 줄입니다. Claude 자체의 안전 기준을 끄지는 못합니다(예: 미성년자 관련 성적 묘사, 따라 할 수 있는 자살·무기 제조 방법 등은 쓰지 않음). 모델이 처리하지 않은 대목은 숨기지 않고 표시합니다.');
  // target: 값을 담을 객체(작품의 intensity 또는 기본값), onChange: 저장
  function intensityEditor(target, onChange, title) {
    const emoLabel = (v) => `정서 강도: ${v} / 10 — ${v <= 3 ? '절제' : v <= 6 ? '보통' : v <= 8 ? '높음(감정의 파고를 끝까지)' : '극한(감정의 바닥까지)'}`;
    const lab = h('span', {}, emoLabel(target.emotion));
    const range = h('input', { type: 'range', min: 1, max: 10, value: target.emotion, 'aria-label': '정서 강도' });
    range.addEventListener('input', () => { target.emotion = +range.value; lab.textContent = emoLabel(target.emotion); onChange(); });
    return h('div', { class: 'stack', style: 'gap:8px' }, title ? h('div', { class: 'small muted', style: 'font-weight:600' }, title) : null,
      h('label', { class: 'fld' }, lab, range),
      h('label', { class: 'fld' }, '수위', h('select', { 'aria-label': '수위', onchange: (e) => { target.maturity = e.target.value; onChange(); } }, Object.entries(MATURITY_LABEL).map(([k, t]) => h('option', { value: k, selected: target.maturity === k }, t)))),
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: target.soften !== false, 'aria-label': '거부 시 수위 조정 재시도', onchange: (e) => { target.soften = e.target.checked; onChange(); } }), '모델이 장면 쓰기를 거부하면, 사건은 그대로 두고 그 장면의 수위만 낮춰 한 번 더 시도 (초고가 빈칸으로 끊기지 않게, 보고서에 표시)'),
      intensityNote());
  }
  function intensityControls(w, save) {
    if (!w.intensity) w.intensity = Object.assign({}, intensityFor(w));
    return h('div', { class: 'card stack', style: 'padding:12px;gap:8px' }, intensityEditor(w.intensity, save, '이 작품의 정서 강도·수위 (AI 집필·개고·장면 작업에 적용)'));
  }
  const intensitySummary = (w) => { const it = intensityFor(w); return h('div', { class: 'small', style: 'color:var(--accent)' }, `정서 강도 ${it.emotion}/10 · ${it.maturity === 'adult' ? '성인 문학' : '일반'} 수위 — `, h('button', { class: 'btn ghost sm', style: 'padding:0', onclick: () => { S.panelTab = 'info'; N.go('write'); } }, '작품 정보에서 바꾸기')); };

  /* ───────────── 문체 프로필 ───────────── */
  function profileList() {
    const p = S.prefs;
    if (!p.profiles) { p.profiles = [{ id: 'mine', name: '내 프로필 (작가 기본)', text: P.AUTHOR_PROFILE_DEFAULT }, { id: 'realism', name: '한국적 현실주의 (기본 지침)', text: P.STYLE_PRESETS['한국적 현실주의'], builtin: true }]; p.defaultProfile = 'mine'; }
    return p.profiles;
  }
  function profileFor(work) { const list = profileList(); const id = (work && work.profileId) || S.prefs.defaultProfile; return (list.find((x) => x.id === id) || list[0]).text; }
  function profileSelect(w, save) {
    const list = profileList();
    return h('label', { class: 'fld' }, '이 작품의 작가 프로필 (비우면 기본 프로필)', h('select', { 'aria-label': '작품 프로필', onchange: (e) => { w.profileId = e.target.value || null; save(); } }, [h('option', { value: '' }, '기본 프로필 사용')].concat(list.map((x) => h('option', { value: x.id, selected: w.profileId === x.id }, x.name)))));
  }
  async function renderProfiles(main) {
    const list = profileList(); if (!U.ui.profSel || !list.some((x) => x.id === U.ui.profSel)) U.ui.profSel = S.prefs.defaultProfile || list[0].id;
    const cur = list.find((x) => x.id === U.ui.profSel);
    const name = h('input', { type: 'text', value: cur.name, 'aria-label': '프로필 이름', disabled: !!cur.builtin }), text = h('textarea', { class: 'field', rows: 12, 'aria-label': '프로필 내용' }); text.value = cur.text;
    const save = () => { cur.name = name.value || cur.name; cur.text = text.value; savePrefs(); };
    name.addEventListener('input', save); text.addEventListener('input', save);
    main.append(h('div', { class: 'page-head' }, h('h1', {}, '문체 프로필'), h('div', { class: 'small muted' }, '“어떤 글을 좋아하고 무엇을 싫어하는가”를 적어 두면 AI의 개고 제안·집필에 그대로 들어갑니다.')),
      h('div', { class: 'grid2', style: 'align-items:start' },
        h('div', { class: 'card stack' }, h('h2', {}, '프로필 목록'), h('div', { class: 'list' }, list.map((x) => h('div', { class: 'row hit' + (x.id === cur.id ? ' cur' : ''), onclick: () => { U.ui.profSel = x.id; N.render(); } }, h('div', { class: 'grow' }, h('div', { class: 't' }, x.name), h('div', { class: 'small muted' }, (x.id === S.prefs.defaultProfile ? '기본 프로필 · ' : '') + (x.builtin ? '기본 제공' : '직접 만듦'))))),
          h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => { const id = 'p_' + Date.now().toString(36); list.push({ id, name: '새 프로필', text: '' }); U.ui.profSel = id; savePrefs(); N.render(); } }, '새 프로필'), h('button', { class: 'btn', onclick: () => { const id = 'p_' + Date.now().toString(36); list.push({ id, name: cur.name + ' 복사본', text: cur.text }); U.ui.profSel = id; savePrefs(); N.render(); } }, '복제'))),
          h('div', { class: 'small muted' }, '작품마다 다른 프로필을 쓸 수 있습니다(“작품 정보” 탭). 이 작품에서 평소와 다른 문체를 시도하면 그 작품의 프로필이 우선합니다.')),
        h('div', { class: 'card stack' }, h('h2', {}, '프로필 편집'), h('label', { class: 'fld' }, '이름', name), h('label', { class: 'fld' }, '내용 (한 줄에 하나씩, 구체적으로)', text),
          h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', disabled: S.prefs.defaultProfile === cur.id, onclick: () => { S.prefs.defaultProfile = cur.id; savePrefs(); N.render(); } }, '기본 프로필로 지정'), !cur.builtin && list.length > 1 ? h('button', { class: 'btn danger', onclick: async () => { if (await askConfirm({ title: '프로필 삭제', message: `“${cur.name}”을(를) 삭제합니다.`, confirmText: '삭제', danger: true })) { S.prefs.profiles = list.filter((x) => x.id !== cur.id); if (S.prefs.defaultProfile === cur.id) S.prefs.defaultProfile = S.prefs.profiles[0].id; savePrefs(); N.render(); } } }, '삭제') : null),
          h('details', {}, h('summary', { class: 'small', style: 'cursor:pointer' }, '프로필과 상관없이 항상 적용되는 점검 항목(AI식 문장·서사 10가지)'), h('ol', { class: 'small', style: 'margin:6px 0;padding-left:20px' }, P.AI_TELLS.map((t) => h('li', {}, t))), h('div', { class: 'small muted' }, P.AI_TELLS_NOTE || '이 목록은 무조건 삭제하라는 규칙이 아니라, 그 장치가 작품에서 실제로 기능하는지 따져 보는 기준입니다.')))));
  }

  /* ───────────── 개고 제안 카드 (편집자 모드) ───────────── */
  async function editsCard(ui) {
    const E = ui.edits, base = h('select', { 'aria-label': '기준 버전(제안)', onchange: (e) => { E.base = e.target.value; } }, await versionOptions(E.base)); syncSel(base, E, 'base');
    const prof = profileFor(S.work);
    const chBox = h('div', { class: 'btn-row', hidden: E.scopeAll }, S.ver.chapters.map((c, i) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: E.scope.has(i), onchange: (e) => { e.target.checked ? E.scope.add(i) : E.scope.delete(i); } }), `${i + 1}장`)));
    return h('div', { class: 'card stack', style: 'border-color:var(--accent)' }, h('h2', {}, '개고 제안 — 한 줄씩 수락·거절 (편집자 모드)'),
      h('div', { class: 'small', style: 'color:var(--accent)' }, '기본은 “심사기준” 통합 패스입니다. 신춘문예 단편 심사의 감점 8항목(해설 꼬리, 되풀이, 소품·주저, 논리 구멍, 화자 혼동, 요약 대목, 기능 인물, 식상한 마무리)을 원고 전체를 함께 보며 한 번에 고칩니다(분량 약 4만 5천 자까지). 숫자를 바꾸면 딸린 숫자도 함께 고치게 하고, 씨와 거둠의 짝을 깨는 삭제는 코드가 걸러 냅니다.'),
      h('div', { class: 'small muted' }, 'AI는 원고를 다시 쓰지 않고 “바꿀 문장 / 바꾼 문장 / 이유”만 냅니다. 코드가 원문이 정확히 한 번 나오는지, 잠금 단락을 건드리지 않는지, 문장을 늘리지 않는지 검증하고, 통과한 것만 검토 화면에 올라옵니다. 수락한 것만 새 버전에 적용됩니다.'),
      h('label', { class: 'fld' }, '기준 버전', base), intensitySummary(S.work),
      h('div', { class: 'stack', style: 'gap:6px' }, h('div', { class: 'small muted' }, '패스 (목적마다 따로 돌립니다)'), ...Object.entries(P.PASSES).map(([k, d]) => h('label', { class: 'chk', style: 'align-items:flex-start' }, h('input', { type: 'checkbox', checked: E.passes.has(k), onchange: (e) => { e.target.checked ? E.passes.add(k) : E.passes.delete(k); } }), h('span', {}, h('b', {}, k), h('span', { class: 'small muted' }, ' — ' + d.goal))))),
      h('div', { class: 'grid2' }, h('label', { class: 'fld' }, '한 패스·한 호출당 최대 제안 수', h('input', { type: 'number', min: 1, max: 20, value: E.maxEdits, 'aria-label': '최대 제안 수', onchange: (e) => { E.maxEdits = Math.min(20, Math.max(1, +e.target.value || 8)); } })), h('div', { class: 'small muted' }, '적게 고치는 쪽이 낫습니다. 기본 8곳.')),
      h('label', { class: 'chk' }, h('input', { type: 'radio', name: 'editscope', checked: E.scopeAll, onchange: () => { E.scopeAll = true; chBox.hidden = true; } }), '작품 전체'), h('label', { class: 'chk' }, h('input', { type: 'radio', name: 'editscope', checked: !E.scopeAll, onchange: () => { E.scopeAll = false; chBox.hidden = false; } }), '선택한 장만'), chBox,
      h('details', {}, h('summary', { class: 'small', style: 'cursor:pointer' }, '적용되는 작가 프로필 보기'), h('pre', { class: 'small', style: 'white-space:pre-wrap;margin:6px 0' }, prof), h('button', { class: 'btn sm', onclick: () => N.go('profiles') }, '프로필 편집')),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', disabled: U.running, onclick: runEdits }, '제안 만들기')));
  }
  async function runEdits() {
    const ui = uiState(), E = ui.edits, w = S.work; if (U.running) return;
    if (!E.passes.size) { toast('패스를 하나 이상 고르세요.', 'err'); return; }
    if (!E.scopeAll && !E.scope.size) { toast('점검할 장을 하나 이상 고르세요.', 'err'); return; }
    const base = await ensureFrozen(E.base || S.ver.id);
    const scope = E.scopeAll ? base.chapters.map((_, i) => i) : [...E.scope].sort((a, b) => a - b);
    const passes = Object.keys(P.PASSES).filter((k) => E.passes.has(k));
    const whole = E.scopeAll && C.countWithSpaces(C.versionText(base)) <= 45000;
    const job = A.buildJob('edits', w, { baseVersionId: base.id, passes, maxEdits: E.maxEdits, scope, whole, profile: profileFor(w), chapterChars: chapterChars(base) }, { chapterCount: base.chapters.length });
    await launch(job, { title: '개고 제안', target: `기준 “${base.label}” · ${scope.length}개 장 · 패스 ${passes.join(', ')}`, notes: [passes.includes('심사기준') ? (whole ? '“심사기준” 패스는 원고 전체를 한 번에 보고 고칩니다(장을 넘나드는 숫자·설정도 함께 맞춤).' : '원고가 길거나 일부 장만 골라서 “심사기준” 패스를 장별로 나눠 돌립니다. 장을 넘나드는 숫자 불일치는 놓칠 수 있습니다.') : null, '이 작업은 원고를 바꾸지 않습니다. 검토 화면에서 한 줄씩 수락·거절하고, 수락한 것만 새 버전에 적용합니다.', `기준 버전 “${base.label}”은(는) 고정되어 그대로 보존됩니다.`, lockCount(base) ? `잠금한 단락 ${lockCount(base)}개는 제안 대상에서 제외됩니다.` : null].filter(Boolean) });
    if (S.view === 'ai') N.render();
  }
  async function proofCard(ui) {
    const Pr = ui.proof, base = h('select', { 'aria-label': '기준 버전(교열)', onchange: (e) => { Pr.base = e.target.value; } }, await versionOptions(Pr.base)); syncSel(base, Pr, 'base');
    return h('div', { class: 'card stack' }, h('h2', {}, 'AI 자동 교열'),
      h('div', { class: 'small muted' }, '맞춤법·띄어쓰기·문장부호·조사와 어미·오탈자·표기 일관성을 점검합니다. 명백한 오류(확정)는 새 교열본에 반영하고, 권장 표현과 작가 확인 사항은 한 줄씩 수락할 수 있는 제안으로 남깁니다. 의도적 비문·구어체·사투리·인물 말투는 고치지 않습니다.'),
      h('div', { class: 'banner' }, 'AI의 판단이며 맞춤법 검사기가 아닙니다. 따옴표 모양·한자 병기·사투리 표기는 원문대로 두고, 고증(연도·제도·품계·화폐)은 고치지 않고 확인할 목록으로 따로 냅니다. 원문에서 정확히 한 번만 찾아지는 항목만 반영합니다. 보내기 전에 한글 맞춤법 검사를 한 번 돌리세요.'),
      h('label', { class: 'fld' }, '기준 버전', base), h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', disabled: U.running, onclick: runProof }, '교열 시작')));
  }
  async function runProof() {
    const ui = uiState(), Pr = ui.proof, w = S.work; if (U.running) return;
    const base = await ensureFrozen(Pr.base || S.ver.id);
    const job = A.buildJob('proofread', w, { baseVersionId: base.id, chapterChars: chapterChars(base) }, { chapterCount: base.chapters.length });
    await launch(job, { title: 'AI 자동 교열', target: `기준 “${base.label}” · ${base.chapters.length}개 장`, notes: ['확정 오류는 새 버전(AI 교열)에 반영되고, 원본은 그대로 보존됩니다. 권장·작가 확인 항목은 제안으로 남습니다.'] });
    if (S.view === 'ai') N.render();
  }

  /* ───────────── 대조표·마무리 보고 (신춘문예 개고 형식) ───────────── */
  async function exportTable(entries, label) {
    if (!entries.length) { toast('대조표에 넣을 고침이 없습니다.', 'err'); return; }
    const title = ((S.work && S.work.title) || '작품').replace(/[\\/:*?"<>|]/g, '_');
    await N.saveFile(`${title}_개고 대조표${label ? '_' + label : ''}.txt`, C.changeTable(entries), 'text/plain');
  }
  // 무엇을 만들었는지 → 고친 것(분류별 번호 목록, 원문 인용) → 분량(공백 포함·제외, 판본별 추정 매수) → 확인이 필요한 것
  function wrapReport(o) {
    const byTag = {}; o.entries.forEach((e) => { (byTag[e.tag || '수정'] = byTag[e.tag || '수정'] || []).push(e); });
    const ver = o.ver, t = C.countText(C.versionText(ver), S.work && S.work.sheet);
    const title = (S.work && S.work.title) || '';
    const checks = [];
    (o.cascade || []).forEach((c) => checks.push(`바꾼 숫자 “${c.token}”이(가) 원고의 다른 곳에 ${c.remaining}번 남아 있습니다(${c.from}…). 합계·뒤 장의 언급을 맞췄는지 확인하세요.`));
    (o.failed || []).forEach((f) => checks.push(`적용하지 못함: “${String(f.proposal.old).slice(0, 30)}” — ${f.reason}`));
    (o.extra || []).forEach((x) => checks.push(x));
    checks.push('보내기 전에 한글 맞춤법 검사를 한 번 돌리세요.');
    return h('div', { class: 'stack', style: 'gap:8px' },
      h('div', {}, h('b', {}, o.made)),
      h('div', { class: 'stack', style: 'gap:4px' }, h('div', { class: 'small muted' }, '고친 것'), ...Object.entries(byTag).map(([tag, list]) => h('div', {}, h('div', { class: 'small', style: 'font-weight:600' }, `[${tag}] ${list.length}곳`), h('ol', { class: 'small', style: 'margin:2px 0;padding-left:20px' }, list.slice(0, 12).map((e) => h('li', {}, '“' + String(e.old).trim().slice(0, 50) + '” → ' + (String(e.new).trim() ? '“' + String(e.new).trim().slice(0, 50) + '”' : '(삭제)'))))))),
      h('div', { class: 'small' }, `분량: 공백 포함 ${fmt(t.withSpaces)}자 · 공백 제외 ${fmt(t.noSpaces)}자 · 한글 추정 빈줄판 ${C.hwpSheets(title, ver.chapters, 'blank').sheets}매 / 들여쓰기판 ${C.hwpSheets(title, ver.chapters, 'indent').sheets}매 (제 추정 — 한글 문서정보로 확인)`),
      h('div', {}, h('div', { class: 'small muted' }, '확인이 필요한 것'), h('ul', { class: 'small', style: 'margin:2px 0;padding-left:18px' }, checks.map((c) => h('li', {}, c)))));
  }

  /* ───────────── 제안 검토 화면 ───────────── */
  async function openReview(job) { U.ui.review = { jobId: job.id, pass: '', status: '', sel: new Set() }; N.go('proposals'); }
  const saveJobSoon = (() => { let t; return (job) => { clearTimeout(t); t = setTimeout(() => N.storage.putJob(job).catch(() => toast('제안 상태를 저장하지 못했습니다.', 'err')), 400); }; })();
  async function renderReview(main) {
    const R = U.ui.review; if (!R) { N.go('ai'); return; }
    const job = (U.job && U.job.id === R.jobId) ? U.job : await N.storage.getJob(R.jobId); if (!job) { N.go('ai'); return; }
    const baseId = job.report.proposalsBase || job.params.baseVersionId; const baseVer = await N.storage.getVersion(baseId);
    const props = (job.state && job.state.proposals) || [];
    const cnt = (st) => props.filter((p) => p.status === st).length;
    const rep = job.report || {}, dg = rep.diagnosis;
    const listEl = h('div', { class: 'stack' }), sumEl = h('div', { class: 'btn-row' });
    const setStatus = async (ps, st) => {
      for (const p of ps) {
        const was = p.status; p.status = st;
        if (st === 'rejected' && was !== 'rejected') await N.updateWork(job.workId, (w) => { w.rejectedEdits = (w.rejectedEdits || []).concat([{ old: p.old, new: p.origNew != null ? p.origNew : p.new, at: C.nowIso() }]).slice(-80); });
        if (was === 'rejected' && st !== 'rejected') await N.updateWork(job.workId, (w) => { w.rejectedEdits = (w.rejectedEdits || []).filter((r) => !(r.old === p.old && r.new === (p.origNew != null ? p.origNew : p.new))); });
      }
      saveJobSoon(job); drawList(); drawSum();
    };
    const ctxOf = (p) => { const ch = baseVer && baseVer.chapters[p.chapter], para = ch && ch.paragraphs.find((x) => x.id === p.paraId); if (!para) return null; return { before: para.text.slice(Math.max(0, p.start - 24), p.start), old: para.text.slice(p.start, p.end), after: para.text.slice(p.end, p.end + 24) }; };
    const card = (p, i) => {
      const cx = ctxOf(p), nw = h('textarea', { class: 'field', rows: 2, 'aria-label': '수정안', placeholder: '(삭제)' }); nw.value = p.new;
      nw.addEventListener('input', () => { if (p.origNew == null) p.origNew = p.new; p.new = nw.value; saveJobSoon(job); });
      const st = p.status;
      return h('div', { class: 'card stack', style: `gap:8px;padding:12px;${st === 'accepted' ? 'border-color:var(--ok)' : st === 'rejected' ? 'opacity:.6' : st === 'applied' ? 'opacity:.7' : ''}` },
        h('div', { class: 'btn-row', style: 'justify-content:space-between' }, h('div', { class: 'btn-row' }, h('input', { type: 'checkbox', 'aria-label': '선택', checked: R.sel.has(p.id), disabled: st === 'applied', onchange: (e) => { e.target.checked ? R.sel.add(p.id) : R.sel.delete(p.id); drawSum(); } }), h('span', { class: 'small muted' }, `${p.chapter + 1}장 · ${p.paraIndex + 1}번째 단락`), h('span', { class: 'pill accent' }, p.tag || p.pass), p.level ? h('span', { class: 'pill warn' }, p.level) : null, ...(p.warnings || []).map((wn) => h('span', { class: 'pill warn' }, wn))),
          h('span', { class: 'pill' + (st === 'accepted' ? ' accent' : '') }, { pending: '대기', accepted: '수락', rejected: '거절', applied: '적용됨' }[st])),
        cx ? h('div', { class: 'ctx', style: 'font-family:var(--ed-font);line-height:1.8' }, cx.before, h('s', { style: 'background:var(--del-bg);color:var(--del-fg)' }, cx.old), cx.after) : h('div', { class: 'small muted' }, '(기준 버전에서 원문 위치를 찾을 수 없음)'),
        h('label', { class: 'fld' }, '수정안 (직접 고쳐서 수락할 수 있습니다)', nw), h('div', { class: 'small' }, '이유: ' + (p.why || '(없음)')),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn sm primary', disabled: st === 'applied' || st === 'accepted', onclick: () => { if (nw.value !== p.new) { if (p.origNew == null) p.origNew = p.new; p.new = nw.value; } setStatus([p], 'accepted'); } }, '수락'), h('button', { class: 'btn sm', disabled: st === 'applied' || st === 'rejected', onclick: () => setStatus([p], 'rejected') }, '거절'), st === 'accepted' || st === 'rejected' ? h('button', { class: 'btn sm ghost', onclick: () => setStatus([p], 'pending') }, '대기로') : null));
    };
    const visible = () => props.filter((p) => (!R.pass || p.pass === R.pass) && (!R.status || p.status === R.status));
    function drawList() {
      const v = visible(); let last = -1; const out = [];
      if (!v.length) out.push(h('div', { class: 'empty' }, props.length ? '조건에 맞는 제안이 없습니다.' : '검증을 통과한 제안이 없습니다. 원고가 깨끗하거나, 모델의 제안이 모두 검증에서 걸러졌습니다.'));
      v.forEach((p, i) => { if (p.chapter !== last) { out.push(h('div', { class: 'small muted', style: 'margin-top:6px;font-weight:600' }, `${p.chapter + 1}장 ${(baseVer && baseVer.chapters[p.chapter] && baseVer.chapters[p.chapter].title) || ''}`)); last = p.chapter; } out.push(card(p, i)); });
      listEl.replaceChildren(...out);
    }
    function drawSum() {
      sumEl.replaceChildren(...[h('span', { class: 'pill' }, `대기 ${cnt('pending')}`), h('span', { class: 'pill accent' }, `수락 ${cnt('accepted')}`), h('span', { class: 'pill' }, `거절 ${cnt('rejected')}`), cnt('applied') ? h('span', { class: 'pill' }, `적용됨 ${cnt('applied')}`) : null].filter(Boolean));
      const b = $('#applybtn'); if (b) { b.disabled = !cnt('accepted'); b.textContent = `수락한 ${cnt('accepted')}개를 적용해 새 버전 만들기`; }
      const sb = $('#selinfo'); if (sb) sb.textContent = R.sel.size ? `${R.sel.size}개 선택됨` : '';
    }
    const passes = [...new Set(props.map((p) => p.pass))];
    main.append(
      h('div', { class: 'page-head' }, h('h1', {}, '제안 검토'), h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => exportTable(props.filter((p) => p.status === 'applied' || p.status === 'accepted').map((p) => ({ tag: p.tag || p.pass, old: p.old, new: p.new }))) }, '개고 대조표 내보내기'), h('button', { class: 'btn', onclick: () => N.go('ai') }, 'AI 작업실로'), h('button', { class: 'btn', onclick: () => showReport(job) }, '작업 보고서'))),
      h('div', { class: 'banner info' }, (rep.verifyNote || `제안 ${props.length}개`) + ` 기준 버전: “${baseVer ? baseVer.label : '?'}”. 한꺼번에 수락하도록 강요하지 않습니다. 하나씩 보고 고르세요.`),
      rep.diagnosis || rep.rejectedCounts ? h('details', { class: 'card' }, h('summary', { style: 'cursor:pointer;font-weight:600' }, '진단과 검증 내역 (펼쳐 보기)'),
        h('div', { class: 'stack', style: 'margin-top:10px' },
          dg ? h('div', { class: 'small muted' }, dg.coverage) : null,
          dg && dg.seedMap.length ? h('div', {}, h('div', { class: 'small muted' }, '씨와 거둠 지도 (거둬지지 않은 씨는 주황색)'), h('table', { class: 'tbl', style: 'min-width:0' }, h('thead', {}, h('tr', {}, h('th', {}, '심은 것'), h('th', {}, '거둔 곳'), h('th', {}, '메모'))), h('tbody', {}, dg.seedMap.map((x) => h('tr', { style: x.harvest ? '' : 'background:var(--warn-bg)' }, h('td', {}, x.seed), h('td', {}, x.harvest || '— 거둠 없음 —'), h('td', {}, x.note)))))) : null,
          dg && dg.problems.length ? h('div', {}, h('div', { class: 'small muted' }, `진단된 문제 ${dg.problems.length}개 (인용이 원고에 실제로 있는 것만)`), h('ul', { class: 'small', style: 'margin:4px 0;padding-left:18px' }, dg.problems.slice(0, 40).map((x) => h('li', {}, `[${x.category}] “${x.quote}” ${x.note || ''}${x.count ? ` (${x.count}회)` : ''}`)))) : null,
          rep.droppedQuotes ? h('div', { class: 'small muted' }, `원고에 없는 인용이어서 버린 진단 항목 ${rep.droppedQuotes}개`) : null,
          rep.rejectedCounts ? h('div', {}, h('div', { class: 'small muted' }, `코드 검증에서 걸러진 제안 (모델이 낸 ${rep.modelEdits || 0}개 중)`), h('ul', { class: 'small', style: 'margin:4px 0;padding-left:18px' }, Object.entries(rep.rejectedCounts).map(([k, n]) => h('li', {}, `${k}: ${n}개`)))) : null,
          (rep.notes || []).length ? h('div', {}, h('div', { class: 'small muted' }, '모델이 남긴 메모 (확인 필요 등)'), h('ul', { class: 'small', style: 'margin:4px 0;padding-left:18px' }, rep.notes.map((n) => h('li', {}, `${n.chapter}장 ${n.pass}: ${n.note}`)))) : null)) : null,
      h('div', { class: 'card stack', style: 'position:sticky;top:calc(56px + env(safe-area-inset-top,0px));z-index:4' },
        h('div', { class: 'btn-row', style: 'justify-content:space-between' }, sumEl, h('button', { class: 'btn primary', id: 'applybtn', onclick: () => applyAccepted(job, baseVer, props) }, '적용')),
        h('div', { class: 'btn-row' },
          h('label', { class: 'fld', style: 'flex-direction:row;align-items:center;gap:6px' }, '패스', h('select', { 'aria-label': '패스 필터', style: 'width:auto', onchange: (e) => { R.pass = e.target.value; drawList(); } }, [h('option', { value: '' }, '전체')].concat(passes.map((x) => h('option', { value: x, selected: R.pass === x }, x))))),
          h('label', { class: 'fld', style: 'flex-direction:row;align-items:center;gap:6px' }, '상태', h('select', { 'aria-label': '상태 필터', style: 'width:auto', onchange: (e) => { R.status = e.target.value; drawList(); } }, [['', '전체'], ['pending', '대기'], ['accepted', '수락'], ['rejected', '거절'], ['applied', '적용됨']].map(([v, t]) => h('option', { value: v, selected: R.status === v }, t)))),
          h('button', { class: 'btn sm', onclick: () => { visible().filter((p) => p.status !== 'applied').forEach((p) => R.sel.add(p.id)); drawList(); drawSum(); } }, '보이는 것 전체 선택'), h('button', { class: 'btn sm', onclick: () => { R.sel.clear(); drawList(); drawSum(); } }, '선택 해제'), h('span', { class: 'small muted', id: 'selinfo' }),
          h('button', { class: 'btn sm', onclick: () => setStatus(props.filter((p) => R.sel.has(p.id) && p.status !== 'applied'), 'accepted').then(() => { R.sel.clear(); drawList(); }) }, '선택한 것 수락'), h('button', { class: 'btn sm', onclick: () => setStatus(props.filter((p) => R.sel.has(p.id) && p.status !== 'applied'), 'rejected').then(() => { R.sel.clear(); drawList(); }) }, '선택한 것 거절'))),
      listEl);
    drawList(); drawSum();
  }
  async function applyAccepted(job, baseVer, props) {
    const acc = props.filter((p) => p.status === 'accepted'); if (!acc.length) return;
    await N.flushAndSave();
    let target = job.state.appliedVersionId ? await N.storage.getVersion(job.state.appliedVersionId) : null;
    let src = baseVer, inPlace = false;
    if (target && !target.frozen) { src = target; inPlace = true; }
    if (S.ver && S.ver.id === (target && target.id) && inPlace) src = S.ver;
    const r = C.applyProposals(src, acc.map((p) => ({ paraId: p.paraId, start: p.start, end: p.end, old: p.old, new: p.new })));
    if (!r.applied) { toast('적용할 수 있는 제안이 없습니다. ' + (r.failed[0] ? r.failed[0].reason : ''), 'err'); return; }
    const failedIds = new Set(r.failed.map((f) => acc.find((p) => p.paraId === f.proposal.paraId && p.old === f.proposal.old).id));
    let ver;
    if (inPlace) { src.chapters = r.chapters; ver = src; if (S.ver && S.ver.id === ver.id) { S.cc = new Map(); N.markDirty(); await N.saveNow(); } else { ver.updatedAt = C.nowIso(); await N.storage.putVersion(ver); } }
    else { ver = C.makeVersion({ workId: job.workId, parentId: baseVer.id, label: `제안 적용 (${stampS()})`, kind: '작업본', note: `${A.TYPE_LABEL[job.type]}에서 수락한 ${r.applied}곳을 적용`, chapters: r.chapters }); await N.storage.putVersion(ver); }
    acc.forEach((p) => { if (!failedIds.has(p.id)) p.status = 'applied'; });
    job.state.appliedVersionId = ver.id; job.report.appliedCount = (job.report.appliedCount || 0) + r.applied;
    const done = acc.filter((p) => !failedIds.has(p.id)).map((p) => ({ tag: p.tag || p.pass, old: p.old, new: p.new }));
    const cascade = C.numberCascade(done, C.versionText(ver)); job.report.cascade = cascade;
    await N.storage.putJob(job);
    await N.afterVersionsChanged();
    modal({ title: '적용했습니다', wide: true, body: [wrapReport({ made: `“${ver.label}”에 ${r.applied}곳을 적용했습니다(기준 버전 “${baseVer.label}”은 그대로).`, entries: done, ver, cascade, failed: r.failed }), cascade.length ? h('div', { class: 'banner danger' }, `숫자 연쇄 점검: 바꾼 숫자가 다른 곳에 남아 있습니다 — ${cascade.map((c) => c.token).join(', ')}`) : null, h('button', { class: 'btn sm', onclick: () => exportTable(done, '이번 적용') }, '이번 적용분 대조표 내보내기')],
      actions: (close) => [h('button', { class: 'btn', onclick: () => { close(); N.render(); } }, '계속 검토'), h('button', { class: 'btn', onclick: () => { close(); S.cmpA = baseVer.id; S.cmpB = ver.id; N.go('compare'); } }, '기준과 비교'), h('button', { class: 'btn primary', onclick: async () => { close(); await N.openVersion(ver.id); N.go('write'); } }, '열어서 계속 쓰기')] });
  }
  const stampS = () => { const d = new Date(); return `${d.getMonth() + 1}/${d.getDate()} ${N.pad(d.getHours())}:${N.pad(d.getMinutes())}`; };

  /* ───────────── 장면 AI 작업 (집필 공간에서) ───────────── */
  async function sceneDialog() {
    if (S.view !== 'write') return; if (U.running) { toast('다른 AI 작업이 진행 중입니다.', 'err'); return; }
    await getSample(); if (!U.sample) { toast('이 환경에서는 AI를 사용할 수 없습니다.', 'err'); return; }
    await N.flushAndSave();
    const ta = $('#editor'), ch = S.ver.chapters[S.chIdx];
    const idxOf = (pos) => ta.value.slice(0, pos).split('\n').length - 1;
    let a = idxOf(ta.selectionStart), b = idxOf(ta.selectionEnd);
    if (a === b) { while (a > 0 && !C.isSceneBreak(ch.paragraphs[a - 1].text)) a--; while (b < ch.paragraphs.length - 1 && !C.isSceneBreak(ch.paragraphs[b + 1].text)) b++; }
    let st = { start: a, end: b, action: '', pov: '1인칭 주인공', extra: '', result: null, busy: false };
    const body = h('div', { class: 'stack' }); let ctl = null;
    const preview = () => { const p = ch.paragraphs; return `${st.start + 1}~${st.end + 1}번째 단락 (${fmt(C.countWithSpaces(p.slice(st.start, st.end + 1).map((x) => x.text).join('')))}자): “${(p[st.start] && p[st.start].text || '').slice(0, 30)}…”`; };
    const m = modal({ title: '장면 AI 작업', wide: true, noBgClose: true, onClose: () => { if (ctl) ctl.abort(); }, body, actions: (close) => h('button', { class: 'btn', onclick: () => close() }, '닫기') });
    const draw = () => {
      body.replaceChildren();
      if (st.busy) { body.append(h('div', {}, `“${st.action}” 작업 중입니다… (호출 2회: 다시 쓰기 + 앞뒤 연결 점검)`), h('button', { class: 'btn danger', onclick: () => ctl && ctl.abort() }, '중지')); return; }
      if (st.result) { const r = st.result; body.append(
        h('div', { class: 'small muted' }, `${st.action} · 분량 ${Math.round(r.drift.ratio * 100)}% · 결과는 적용하기 전까지 원고에 반영되지 않습니다.`),
        h('div', { class: 'diff', style: 'grid-template-columns:1fr 1fr' }, h('div', { class: 'h' }, '원래'), h('div', { class: 'h' }, '고친 결과'), h('div', { class: 'c l del' }, r.before), h('div', { class: 'c r add' }, r.after)),
        r.link.ok === true ? h('div', { class: 'banner info' }, '앞뒤 장면과의 연결 점검: 문제를 찾지 못했습니다.') : r.link.ok === null ? h('div', { class: 'banner' }, '앞뒤 연결을 점검하지 못했습니다(' + (r.link.error || '오류') + '). 직접 읽어 확인하세요.') : h('div', { class: 'banner' }, h('div', {}, h('b', {}, '앞뒤 연결에서 걸리는 점')), h('ul', { style: 'margin:4px 0 0;padding-left:18px' }, r.link.issues.map((i) => h('li', {}, `${i.where}: ${i.problem}`)))),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', onclick: () => { apply(r); m.close(); } }, '적용 (작업 되돌리기 가능)'), h('button', { class: 'btn', onclick: () => { st.result = null; draw(); } }, '다른 작업 고르기'), h('button', { class: 'btn', onclick: () => run(st.action) }, '다시 시도'))); return; }
      const num = (k, label) => h('label', { class: 'fld' }, label, h('input', { type: 'number', min: 1, max: ch.paragraphs.length, value: st[k] + 1, 'aria-label': label, onchange: (e) => { st[k] = Math.min(ch.paragraphs.length - 1, Math.max(0, (+e.target.value || 1) - 1)); if (st.start > st.end) st.end = st.start; pv.textContent = preview(); } }));
      const pv = h('div', { class: 'small' }, preview());
      body.append(h('div', { class: 'small muted' }, '커서가 있는 장면(*** 구분선 사이) 또는 선택한 단락이 대상입니다. 범위를 바꿀 수 있습니다.'), h('div', { class: 'grid2' }, num('start', '시작 단락'), num('end', '끝 단락')), pv,
        h('label', { class: 'fld' }, '시점 변경용 목표 시점', h('select', { 'aria-label': '목표 시점', onchange: (e) => { st.pov = e.target.value; } }, POVS.map((x) => h('option', { value: x, selected: st.pov === x }, x)))),
        h('label', { class: 'fld' }, '추가 지시 (선택)', h('input', { type: 'text', value: st.extra, 'aria-label': '추가 지시', placeholder: '예: 용석의 말투를 더 느리게', oninput: (e) => { st.extra = e.target.value; } })),
        h('div', { class: 'btn-row' }, Object.keys(P.SCENE_ACTIONS).map((k) => h('button', { class: 'btn', title: P.SCENE_ACTIONS[k], onclick: () => run(k) }, k))));
    };
    async function run(action) {
      st.action = action; st.busy = true; st.result = null; draw(); ctl = new AbortController();
      try {
        const engine = A.createEngine({ sample: U.sample, config: cfgFromPrefs() });
        const work = await N.getWork(S.work.id); work.__profile = profileFor(work); work.__intensity = intensityFor(work);
        st.result = await A.sceneAction(engine, work, { ver: S.ver, chapterIndex: S.chIdx, start: st.start, end: st.end, action, pov: action === '시점 변경' ? st.pov : '', extra: st.extra, signal: ctl.signal });
      } catch (e) { if (e.code !== 'cancelled') toast('장면 작업에 실패했습니다: ' + (e.message || e.code), 'err'); }
      ctl = null; st.busy = false; draw();
    }
    function apply(r) {
      N.prepEdit(); const c = S.ver.chapters[S.chIdx], old = c.paragraphs.slice(st.start, st.end + 1);
      const fresh = A.applyRevision(old, r.after, 'ai'); c.paragraphs.splice(st.start, old.length, ...fresh); N.afterStructureChange(); toast('장면을 적용했습니다. (작업 되돌리기 가능)');
    }
    draw();
  }

  /* ───────────── 고증 점검 ───────────── */
  async function readVersion(id) { await N.flushAndSave(); return S.ver && S.ver.id === id ? S.ver : N.storage.getVersion(id); }
  async function periodCard(ui) {
    const Pd = ui.period, base = h('select', { 'aria-label': '기준 버전(고증)', onchange: (e) => { Pd.base = e.target.value; } }, await versionOptions(Pd.base)); syncSel(base, Pd, 'base');
    const era = h('input', { type: 'text', value: Pd.era, 'aria-label': '시대·장소', placeholder: '예: 1980년대 서울 시장 / 조선 후기 한양', oninput: (e) => { Pd.era = e.target.value; } });
    return h('div', { class: 'card stack' }, h('h2', {}, '역사·자료 고증 점검'),
      h('div', { class: 'small muted' }, '시대착오 가능성, 제도·관직·화폐·생활·말투 등을 점검해 네 가지로 나눕니다: 확인됨 / 추정 / 미확인 / 시대착오 가능성.'),
      h('div', { class: 'banner danger' }, '웹 검색을 쓰지 않고 출처를 확인하지 못합니다. AI가 아는 범위의 의견일 뿐이므로, “확인됨”도 사료로 검증된 것이 아닙니다. 응모·출간 전에는 공식 사료와 학술 자료로 직접 확인하세요.'),
      h('label', { class: 'fld' }, '기준 버전', base), h('label', { class: 'fld' }, '작품의 시대·장소', era),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', disabled: U.running, onclick: runPeriod }, '고증 점검 시작')));
  }
  async function runPeriod() {
    const ui = uiState(), Pd = ui.period; if (U.running) return;
    const base = await readVersion(Pd.base || S.ver.id); if (!base.frozen && S.ver.id === base.id) { /* 읽기 전용 작업이라 고정하지 않는다 */ }
    const job = A.buildJob('period', S.work, { baseVersionId: base.id, era: Pd.era, chapterChars: chapterChars(base) }, { chapterCount: base.chapters.length });
    const done = await launch(job, { title: '고증 점검', target: `“${base.label}” · ${base.chapters.length}개 장`, notes: ['이 작업은 원고를 바꾸지 않습니다. 결과는 보고서로만 나옵니다.', '웹 검색을 쓰지 않으므로 출처를 확인하지 못합니다.'] });
    if (done && (done.status === 'done' || done.status === 'partial')) showReport(done);
    if (S.view === 'ai') N.render();
  }
  const PERIOD_CATS = [['시대착오', '시대착오 가능성', 'var(--del-bg)'], ['미확인', '아직 확인되지 않음', 'var(--warn-bg)'], ['추정', '정황으로 추정', 'var(--surface-2)'], ['확인됨', '널리 알려진 사실(출처 미확인)', 'var(--ins-bg)']];
  function periodReportEl(rep) {
    return h('div', { class: 'stack' }, h('div', { class: 'banner danger' }, '웹 검색 없이 AI가 아는 범위에서 낸 의견입니다. 출처를 확인하지 못했습니다. 중요한 사실은 반드시 공식 자료로 확인하세요.'),
      rep.dropped ? h('div', { class: 'small muted' }, `원고에 없는 인용이어서 버린 항목 ${rep.dropped}개`) : null,
      ...PERIOD_CATS.map(([k, label, bg]) => { const items = rep.items.filter((i) => i.category === k); return h('div', { class: 'card stack', style: 'gap:6px' }, h('h2', {}, `${label} (${items.length})`), ...(items.length ? items.map((i) => h('div', { class: 'row', style: `background:${bg}` }, h('div', { class: 'grow' }, h('div', { class: 'small muted' }, `${i.chapter}장`), h('div', { class: 'ctx' }, '“' + i.quote + '”'), i.claim ? h('div', { class: 'small' }, '전제: ' + i.claim) : null, i.basis ? h('div', { class: 'small muted' }, '근거: ' + i.basis) : null, i.suggestion ? h('div', { class: 'small' }, '제안: ' + i.suggestion) : null))) : [h('div', { class: 'muted' }, '없습니다.')])); }));
  }

  /* ───────────── 인물·설정·연속성 ───────────── */
  const locate = (ver, ci, quote) => { const ch = ver.chapters[ci]; if (!ch) return null; for (let pi = 0; pi < ch.paragraphs.length; pi++) { const at = ch.paragraphs[pi].text.indexOf(quote); if (at >= 0) return { ci, pi, start: at, end: at + quote.length }; } return null; };
  async function renderBible(main) {
    await N.flushAndSave(); const w = S.work; w.bible = w.bible || {}; const b = w.bible;
    const persist = (() => { let t; return () => { clearTimeout(t); t = setTimeout(() => N.updateWork(w.id, () => {}), 500); }; })();
    const chars = () => (b.design && b.design.characters) || (b.extractedCharacters = b.extractedCharacters || []);
    const field = (obj, k, label, ph) => { const el = h('input', { type: 'text', 'aria-label': label, placeholder: ph || label }); el.value = obj[k] || ''; el.addEventListener('input', () => { obj[k] = el.value; persist(); }); return el; };
    const charsEl = h('div', { class: 'stack' }), factsEl = h('div', { class: 'stack' }), sumEl = h('div', { class: 'stack' }), contEl = h('div', { class: 'stack' });
    const drawChars = () => charsEl.replaceChildren(...chars().map((c, i) => h('div', { class: 'card stack', style: 'gap:6px;padding:10px' },
      h('div', { class: 'grid2' }, field(c, 'name', `인물 ${i + 1} 이름`, '이름'), field(c, 'age', `인물 ${i + 1} 나이`, '나이')),
      h('div', { class: 'grid2' }, field(c, c.role !== undefined ? 'role' : 'traits', `인물 ${i + 1} 역할·특징`, '역할·특징'), field(c, 'desire', `인물 ${i + 1} 욕망·목표`, '욕망·목표')),
      h('div', { class: 'grid2' }, field(c, 'speech', `인물 ${i + 1} 말투`, '말투'), field(c, 'secret', `인물 ${i + 1} 과거·비밀`, '과거·비밀')),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn sm danger', onclick: () => { chars().splice(i, 1); persist(); drawChars(); } }, '삭제')))).concat([h('button', { class: 'btn', onclick: () => { chars().push({ name: '', age: '', role: '', desire: '', speech: '', secret: '' }); persist(); drawChars(); } }, '인물 추가')]));
    const KINDS_F = ['나이', '관계', '직업', '날짜', '장소', '소유', '사건', '기타'];
    const drawFacts = () => { b.facts = b.facts || []; factsEl.replaceChildren(...b.facts.map((f, i) => h('div', { class: 'row' }, h('select', { 'aria-label': '사실 종류', style: 'width:auto', onchange: (e) => { f.kind = e.target.value; persist(); } }, KINDS_F.map((k) => h('option', { value: k, selected: f.kind === k }, k))), h('div', { class: 'grow' }, field(f, 'fact', `사실 ${i + 1}`, '확정된 사실')), h('span', { class: 'small muted' }, f.chapter ? `${f.chapter}장` : ''), h('button', { class: 'btn sm danger', onclick: () => { b.facts.splice(i, 1); persist(); drawFacts(); } }, '삭제'))).concat([h('button', { class: 'btn', onclick: () => { b.facts.push({ fact: '', kind: '기타', chapter: 0 }); persist(); drawFacts(); } }, '사실 추가')])); };
    const drawSum = () => { b.chapterSummaries = b.chapterSummaries || []; sumEl.replaceChildren(...S.ver.chapters.map((c, i) => { const el = h('textarea', { class: 'field', rows: 2, 'aria-label': `${i + 1}장 요약` }); el.value = b.chapterSummaries[i] || ''; el.addEventListener('input', () => { b.chapterSummaries[i] = el.value; persist(); }); return h('label', { class: 'fld' }, `${i + 1}장 ${c.title || ''}`, el); })); };
    const drawCont = async () => {
      const jobs = (await N.storage.listJobs(w.id)).filter((j) => j.type === 'continuity').sort((a, c) => c.createdAt.localeCompare(a.createdAt)); const j = jobs[0];
      const conf = j && j.report && j.report.continuity ? j.report.continuity.confirm : [];
      if (!j) { contEl.replaceChildren(h('div', { class: 'muted' }, '아직 연속성 점검을 하지 않았습니다.')); return; }
      contEl.replaceChildren(h('div', { class: 'small muted' }, `${fmtDate(j.createdAt)} · ${STATUS_TXT[j.status]} · 확인이 필요한 곳 ${conf.length}곳. 의도된 거짓말·기억의 왜곡·인물의 착오일 수 있어 자동으로 고치지 않았습니다.`),
        ...(conf.length ? conf.map((c) => h('div', { class: 'row', style: c.status === 'ok' ? 'opacity:.5' : '' }, h('div', { class: 'grow' }, h('div', { class: 'small muted' }, `${c.chapter}장 · ${c.kind} · ${c.severity}` + (c.maybeIntentional ? ' · 의도일 수 있음' : '')), h('div', { class: 'ctx' }, '“' + c.quote + '”'), c.established ? h('div', { class: 'small' }, '확정된 사실: ' + c.established) : null, h('div', { class: 'small' }, c.problem), c.question ? h('div', { class: 'small muted' }, '작가 확인: ' + c.question) : null),
          h('div', { class: 'btn-row', style: 'flex-wrap:nowrap' }, h('button', { class: 'btn sm', onclick: async () => { const loc = locate(S.ver, c.chapter - 1, c.quote); if (loc) N.jumpTo(loc.ci, loc.pi, loc.start, loc.end); else toast('현재 버전에서 그 문장을 찾지 못했습니다.', 'err'); } }, '원고에서 보기'), h('button', { class: 'btn sm', onclick: async () => { c.status = c.status === 'ok' ? '' : 'ok'; await N.storage.putJob(j); drawCont(); } }, c.status === 'ok' ? '다시 보기' : '문제 없음')))) : [h('div', { class: 'muted' }, '확인이 필요한 충돌이 없습니다.')]));
    };
    main.append(h('div', { class: 'page-head' }, h('h1', {}, '인물·설정·연속성'), h('div', { class: 'small muted' }, `${w.title} · ${S.ver.label}`)), availBanner(), h('div', { 'data-jobslot': w.id }, U.job && U.job.workId === w.id ? jobPanel(U.job) : null),
      h('div', { class: 'card stack', style: 'margin-bottom:14px' }, h('h2', {}, 'AI로 점검'),
        h('div', { class: 'small muted' }, '이 작업들은 원고를 바꾸지 않습니다. “설정 추출”은 원고에서 인물·사실·장별 요약을 뽑아 아래 설정집을 채우고, “연속성 점검”은 설정집과 원고가 충돌하는 곳을 찾아 작가에게 확인할 질문으로 남깁니다.'),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn', disabled: U.running, onclick: () => runBibleJob('analyze') }, '원고에서 설정 추출'), h('button', { class: 'btn primary', disabled: U.running, onclick: () => runBibleJob('continuity') }, '연속성 점검'))),
      h('div', { class: 'cols', style: 'align-items:start' }, h('div', { class: 'card stack' }, h('h2', {}, '등장인물'), charsEl), h('div', { class: 'card stack' }, h('h2', {}, '작품 속에서 확정된 사실'), factsEl)),
      h('div', { class: 'card stack', style: 'margin-top:14px' }, h('h2', {}, '장별 요약'), sumEl), h('div', { class: 'card stack', style: 'margin-top:14px' }, h('h2', {}, '연속성 점검 결과'), contEl));
    drawChars(); drawFacts(); drawSum(); await drawCont();
  }
  async function runBibleJob(type) {
    if (U.running) return; await N.flushAndSave(); const w = S.work, ver = S.ver;
    const facts = (w.bible && w.bible.facts || []).length;
    const params = { baseVersionId: ver.id, noFix: true, analyzeFirst: type === 'continuity' && !facts, chapterChars: chapterChars(ver) };
    const job = A.buildJob(type, w, params, { chapterCount: ver.chapters.length });
    const done = await launch(job, { title: type === 'analyze' ? '설정 추출' : '연속성 점검', target: `현재 버전 “${ver.label}” · ${ver.chapters.length}개 장`, notes: ['이 작업은 원고를 바꾸지 않습니다.', type === 'analyze' ? '추출한 내용은 설정집에 채워지며, 이미 있는 인물·사실은 덮어쓰지 않고 보태기만 합니다.' : (params.analyzeFirst ? '설정집에 확정된 사실이 없어 먼저 설정을 추출한 뒤 점검합니다.' : '설정집의 확정된 사실과 원고를 비교합니다.')] });
    if (done && S.view === 'bible') N.render();
  }

  /* ───────────── 공모전 관리 ───────────── */
  const contests = () => (S.prefs.contests = S.prefs.contests || []);
  const AI_RULES = ['미확인', '금지', '신고 필요', '허용'];
  const UNITS = [['hwp_blank', '한글 추정 매수(빈줄판)'], ['hwp_indent', '한글 추정 매수(들여쓰기판)'], ['chars_with', '글자 수(공백 포함)'], ['chars_without', '글자 수(공백 제외)'], ['sheets_simple', '원고지(단순 환산, 200자)'], ['sheets_grid', '원고지(모사)']];
  const dday = (d) => { if (!d) return null; const d0 = new Date(d + 'T00:00:00'); if (isNaN(d0)) return null; const n = new Date(); return Math.round((d0 - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 86400000); };
  function measure(ver, work, unit) { if (unit === 'hwp_blank' || unit === 'hwp_indent') return C.hwpSheets(work.title, ver.chapters, unit === 'hwp_blank' ? 'blank' : 'indent').sheets; const t = C.countText(C.versionText(ver), work && work.sheet); return { chars_with: t.withSpaces, chars_without: t.noSpaces, sheets_simple: t.simple.withSpaces, sheets_grid: t.grid.sheets }[unit]; }
  const latestScore = (w) => { const r = (w.reviews || []).filter((x) => x.scale === 100).slice(-1)[0]; return r ? r.verdict.score : null; };
  const thisYear = () => new Date().getFullYear();
  function contestDialog(c0) {
    const c = Object.assign({ id: C.uid('ct'), name: '', section: '', unit: 'hwp_blank', min: '', max: '', method: '', deadline: '', resultDate: '', note: '', aiRule: '미확인', url: '', contact: '', checkedYear: null, subs: [] }, c0 || {});
    const inp = (k, label, type) => { const el = h('input', { type: type || 'text', 'aria-label': label }); el.value = c[k] == null ? '' : c[k]; el.addEventListener('input', () => { c[k] = el.value; }); return h('label', { class: 'fld' }, label, el); };
    modal({ title: c0 ? '공모전 수정' : '공모전 추가', wide: true, noBgClose: true, body: [h('div', { class: 'banner' }, '모집 요강은 반드시 해당 기관의 공식 공고에서 확인해 직접 입력하세요. 이 앱은 요강을 찾아보거나 확인하지 않습니다.'),
      h('div', { class: 'grid2' }, inp('name', '신문사·문학상 이름'), inp('section', '모집 부문')),
      h('div', { class: 'grid2' }, h('label', { class: 'fld' }, '분량 기준 단위', h('select', { 'aria-label': '분량 단위', onchange: (e) => { c.unit = e.target.value; } }, UNITS.map(([v, t]) => h('option', { value: v, selected: c.unit === v }, t)))), h('label', { class: 'fld' }, 'AI 사용 규정', h('select', { 'aria-label': 'AI 사용 규정', onchange: (e) => { c.aiRule = e.target.value; } }, AI_RULES.map((v) => h('option', { value: v, selected: c.aiRule === v }, v + (v === '미확인' ? ' (공식 공고 확인 전)' : '')))))),
      h('label', { class: 'fld' }, '분량 유형(한글 추정 매수 범위를 채움)', h('select', { 'aria-label': '분량 유형', onchange: (e) => { const r = C.HWP_RANGES[e.target.value]; if (r) { c.min = r[0]; c.max = r[1]; if (!c.unit.startsWith('hwp')) c.unit = 'hwp_blank'; const box = e.target.closest('.modal'); box.querySelector('[aria-label="분량 하한(숫자, 선택)"]').value = r[0]; box.querySelector('[aria-label="분량 상한(숫자, 선택)"]').value = r[1]; box.querySelector('[aria-label="분량 단위"]').value = c.unit; } } }, [h('option', { value: '' }, '직접 입력')].concat(Object.entries(C.HWP_RANGES).map(([k, r]) => h('option', { value: k }, `${k} (${r[0]}~${r[1]}매)`))))),
      h('div', { class: 'grid2' }, inp('min', '분량 하한(숫자, 선택)', 'number'), inp('max', '분량 상한(숫자, 선택)', 'number')),
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: c.checkedYear === thisYear(), onchange: (e) => { c.checkedYear = e.target.checked ? thisYear() : null; } }), `${thisYear()}년 공식 요강(분량·편수 제한·마감)을 직접 확인했습니다`),
      h('div', { class: 'grid2' }, inp('deadline', '마감일', 'date'), inp('resultDate', '결과 발표일', 'date')), inp('method', '원고 제출 방식'), inp('url', '공식 공고 주소(메모용)'), inp('contact', '표지에 쓸 연락처(응모 파일 표지용)'), h('label', { class: 'fld' }, '심사 기준·특이사항', (() => { const el = h('textarea', { class: 'field', rows: 3, 'aria-label': '특이사항' }); el.value = c.note; el.addEventListener('input', () => { c.note = el.value; }); return el; })())],
      actions: (close) => [h('button', { class: 'btn', onclick: () => close() }, '취소'), h('button', { class: 'btn primary', onclick: () => { if (!c.name.trim()) { toast('이름을 입력하세요.', 'err'); return; } const l = contests(); const i = l.findIndex((x) => x.id === c.id); if (i >= 0) l[i] = c; else l.push(c); savePrefs(); close(); N.render(); } }, '저장')] });
  }
  async function renderContests(main) {
    const list = contests().slice().sort((a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999'));
    main.append(h('div', { class: 'page-head' }, h('h1', {}, '공모전 관리'), h('button', { class: 'btn primary', onclick: () => contestDialog() }, '공모전 추가')),
      h('div', { class: 'banner' }, '이 화면의 요강·마감·규정은 모두 작가가 직접 입력한 것입니다. 앱이 공식 공고를 확인하지 않으므로 응모 전에 반드시 기관의 공식 공고를 확인하세요. AI 사용 규정이 “미확인”이면 아직 확인하지 않았다는 뜻입니다.'));
    if (!list.length) main.append(h('div', { class: 'card empty' }, '등록한 공모전이 없습니다. “공모전 추가”로 시작하세요.'));
    for (const c of list) main.append(await contestCard(c));
    if (list.length) main.append(await placementCard(list));
    main.append(fitCard());
  }
  async function contestCard(c) {
    const dd = dday(c.deadline), subs = c.subs || [];
    const rows = [];
    for (const s of subs) {
      const w = await N.storage.getWork(s.workId), v = w ? await N.storage.getVersion(s.versionId) : null;
      if (!w || !v) { rows.push(h('tr', {}, h('td', { colspan: 7 }, '(작품 또는 버전이 삭제되었습니다)'), h('td', {}, h('button', { class: 'btn sm danger', onclick: () => { c.subs = subs.filter((x) => x !== s); savePrefs(); N.render(); } }, '목록에서 제거')))); continue; }
      const val = measure(v, w, c.unit), min = c.min !== '' && c.min != null ? +c.min : null, max = c.max !== '' && c.max != null ? +c.max : null;
      const lenOk = (min == null || val >= min) && (max == null || val <= max), lenKnown = min != null || max != null;
      const share = C.aiShare(v), priv = C.privacyScan(v, [w.penName, w.realName].filter(Boolean)).length;
      const sc = latestScore(w), dup = contests().filter((x) => x.id !== c.id && (x.subs || []).some((y) => y.workId === s.workId)).map((x) => x.name);
      let alt = '';
      if (!lenOk && lenKnown && c.unit.startsWith('hwp')) { const other = c.unit === 'hwp_blank' ? 'hwp_indent' : 'hwp_blank', ov = measure(v, w, other); if ((min == null || ov >= min) && (max == null || ov <= max)) alt = ` · ${other === 'hwp_blank' ? '빈줄판' : '들여쓰기판'}(${ov}매)으로 바꾸면 범위 안`; }
      const aiWarn = share > 0 && c.aiRule !== '허용';
      rows.push(h('tr', {}, h('td', {}, w.title), h('td', {}, h('span', { class: 'pill' }, v.label), v.kind === '제출본' ? h('span', { class: 'pill accent', style: 'margin-left:4px' }, '제출본 잠금') : null),
        h('td', { class: 'num' }, fmt(val) + (c.unit.startsWith('sheets') ? '매' : '자')), h('td', { style: lenKnown ? (lenOk ? 'color:var(--ok)' : 'color:var(--danger);font-weight:600') : '' }, (lenKnown ? (lenOk ? '분량 적합' : (min != null && val < min ? '분량 미달' : '분량 초과')) : '기준 미입력') + alt + (c.unit.startsWith('hwp') ? ' (제 추정)' : '')),
        h('td', { style: sc != null && sc < 85 ? 'color:var(--warn-fg);font-weight:600' : '' }, sc == null ? '심사 전' : `${sc}점` + (sc < 85 ? ' · 당선권(85) 미만, 내지 않는 쪽을 권함' : '')),
        h('td', { style: aiWarn ? 'color:var(--warn-fg);font-weight:600' : '' }, `AI ${Math.round(share * 100)}%` + (aiWarn ? (c.aiRule === '미확인' ? ' · 공식 요강의 AI 규정을 먼저 확인' : ` · 규정이 “${c.aiRule}”`) : '')),
        h('td', { style: priv ? 'color:var(--danger)' : '' }, priv ? `신상 정보 의심 ${priv}곳` : '신상 정보 없음'),
        h('td', {}, s.submittedAt ? h('span', { class: 'pill accent' }, '제출함 ' + s.submittedAt.slice(0, 10)) : h('span', { class: 'pill' }, '미제출'), dup.length ? h('div', { class: 'small', style: 'color:var(--danger)' }, `같은 작품을 ${dup.join(', ')}에도 냄 — 한쪽에서 당선되면 다른 쪽은 철회해야 합니다`) : null),
        h('td', {}, h('div', { class: 'btn-row', style: 'flex-wrap:nowrap' },
          v.kind !== '제출본' ? h('button', { class: 'btn sm', onclick: () => lockSubmission(c, s, w, v) }, '제출본으로 잠금') : null,
          h('button', { class: 'btn sm', onclick: () => exportSubmission(c, w, v) }, '응모 파일 내보내기'),
          h('button', { class: 'btn sm', onclick: () => { s.submittedAt = s.submittedAt ? '' : C.nowIso(); savePrefs(); N.render(); } }, s.submittedAt ? '제출 취소' : '제출함 표시'),
          h('button', { class: 'btn sm danger', onclick: () => { c.subs = subs.filter((x) => x !== s); savePrefs(); N.render(); } }, '제거')))));
    }
    return h('div', { class: 'card stack', style: 'margin-top:12px' },
      h('div', { class: 'btn-row', style: 'justify-content:space-between' }, h('div', {}, h('b', { style: 'font-size:15px' }, c.name), h('span', { class: 'muted', style: 'margin-left:8px' }, c.section)), h('div', { class: 'btn-row' }, dd != null ? h('span', { class: 'pill ' + (dd < 0 ? '' : dd <= 14 ? 'warn' : 'accent') }, dd < 0 ? `마감 ${-dd}일 지남` : dd === 0 ? '오늘 마감' : `D-${dd}`) : h('span', { class: 'pill' }, '마감일 미입력'), h('span', { class: 'pill ' + (c.aiRule === '허용' ? 'accent' : 'warn') }, 'AI 규정: ' + c.aiRule), h('span', { class: 'pill ' + (c.checkedYear === thisYear() ? 'accent' : 'warn') }, c.checkedYear === thisYear() ? `${thisYear()} 요강 확인함` : '올해 요강 미확인'), h('button', { class: 'btn sm', onclick: () => contestDialog(c) }, '수정'), h('button', { class: 'btn sm danger', onclick: async () => { if (await askConfirm({ title: '공모전 삭제', message: `“${c.name}”과(와) 응모 기록을 목록에서 지웁니다. 작품과 버전은 지워지지 않습니다.`, confirmText: '삭제', danger: true })) { S.prefs.contests = contests().filter((x) => x.id !== c.id); savePrefs(); N.render(); } } }, '삭제'))),
      h('div', { class: 'small muted' }, [c.min !== '' || c.max !== '' ? `분량 ${c.min || '-'} ~ ${c.max || '-'} (${UNITS.find((u) => u[0] === c.unit)[1]})` : '분량 기준 미입력', c.method && '제출: ' + c.method, c.resultDate && '결과 발표 ' + c.resultDate, c.url].filter(Boolean).join(' · ')),
      c.note ? h('div', { class: 'small' }, c.note) : null,
      subs.length > 1 ? h('div', { class: 'banner' }, '한 신문은 한 편만 뽑습니다. 같은 지면에 두 편 이상, 특히 소재가 겹치는 작품(불륜, 임신, 같은 시대의 시대물 등)을 함께 내지 마세요.') : null,
      subs.length ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl', style: 'min-width:1000px' }, h('thead', {}, h('tr', {}, ['작품', '버전', '분량', '분량 판정', '심사 점수', 'AI 기여도', '신상 정보', '제출', ''].map((t) => h('th', {}, t)))), h('tbody', {}, rows))) : h('div', { class: 'muted' }, '응모 작품이 없습니다.'),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => addSubmission(c) }, '응모 작품 추가')));
  }
  // 응모처 배치 규칙: 같은 작품은 두 신문에 넣지 않는다 / 한 신문에는 한 편 / 당선권(85) 미만은 권하지 않는다 /
  // 센 작품은 그 신문의 최고작이 약한 곳으로 / 분량이 범위를 넘으면 판본을 바꾸거나 다른 지면으로.
  async function placementCard(list) {
    const works = (await N.storage.listWorks()).map((w) => ({ w, score: latestScore(w) })).filter((x) => x.score != null).sort((a, b) => b.score - a.score);
    const out = [];
    const best = new Map(list.map((c) => [c.id, null]));
    const taken = new Set();
    for (const { w, score } of works) {
      if (score < 85) { out.push(`${w.title}(${score}점): 당선권(85) 미만이라 내지 않는 쪽을 권합니다.`); continue; }
      const ver = w.currentVersionId ? await N.storage.getVersion(w.currentVersionId) : null;
      const fits = list.filter((c) => { if (!ver) return true; if (c.min === '' && c.max === '') return true; const unit = c.unit, v1 = measure(ver, w, unit); const ok = (x) => (c.min === '' || c.min == null || x >= +c.min) && (c.max === '' || c.max == null || x <= +c.max); if (ok(v1)) return true; if (unit.startsWith('hwp')) return ok(measure(ver, w, unit === 'hwp_blank' ? 'hwp_indent' : 'hwp_blank')); return false; });
      const cand = fits.filter((c) => !taken.has(c.id)).sort((a, b) => (best.get(a.id) == null ? -1 : best.get(a.id)) - (best.get(b.id) == null ? -1 : best.get(b.id)));
      if (!cand.length) { out.push(`${w.title}(${score}점): 분량이 맞거나 비어 있는 지면이 없습니다.`); continue; }
      const c = cand[0]; taken.add(c.id); best.set(c.id, score);
      out.push(`${w.title}(${score}점) → ${c.name}${c.checkedYear === thisYear() ? '' : ' (올해 요강 미확인)'}`);
    }
    return h('div', { class: 'card stack', style: 'margin-top:14px' }, h('h2', {}, '응모처 배치 제안 (규칙 기반, AI 아님)'),
      h('div', { class: 'small muted' }, '각 작품의 최근 심사 점수(100점 눈금)로 배치합니다. 같은 작품은 한 신문에만, 한 신문에는 한 편만, 센 작품은 최고작이 약한 지면으로 보냅니다. 3점 이내 차이는 순서가 바뀔 수 있습니다. 실제로 응모 작품을 추가하는 것은 작가가 직접 합니다.'),
      works.length ? h('ol', { class: 'small', style: 'margin:0;padding-left:20px' }, out.map((t) => h('li', {}, t))) : h('div', { class: 'muted' }, '심사 점수가 있는 작품이 없습니다. AI 작업실에서 “전체 작품 진단”을 먼저 하세요.'));
  }
  async function addSubmission(c) {
    const works = await N.storage.listWorks(); if (!works.length) { toast('작품이 없습니다.', 'err'); return; }
    const wsel = h('select', { 'aria-label': '작품' }, works.map((w) => h('option', { value: w.id, selected: S.work && S.work.id === w.id }, w.title))), vsel = h('select', { 'aria-label': '버전' });
    const fill = async () => { const ms = (await N.storage.listVersionMeta(wsel.value)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); vsel.replaceChildren(...ms.map((m) => h('option', { value: m.id }, `${m.label}${m.frozen ? '' : ' (작업 중)'} · AI ${Math.round((m.aiChars || 0) * 100)}%`))); }; wsel.addEventListener('change', fill); await fill();
    modal({ title: '응모 작품 추가', body: [h('label', { class: 'fld' }, '작품', wsel), h('label', { class: 'fld' }, '버전', vsel), h('div', { class: 'small muted' }, '응모할 버전은 나중에 “제출본으로 잠금”으로 복사·고정해 두세요.')], actions: (close) => [h('button', { class: 'btn', onclick: () => close() }, '취소'), h('button', { class: 'btn primary', onclick: () => { if (!vsel.value) return; c.subs = (c.subs || []).concat([{ workId: wsel.value, versionId: vsel.value, submittedAt: '' }]); savePrefs(); close(); N.render(); } }, '추가')] });
  }
  async function lockSubmission(c, s, w, v) {
    const copy = C.makeVersion({ workId: w.id, parentId: v.id, label: `제출본 · ${c.name}`, kind: '제출본', frozen: true, note: `${fmtDate(C.nowIso())}에 응모용으로 잠금(복사)`, chapters: C.cloneChapters(v.chapters) });
    const t = C.aggregateCounts(copy.chapters.map((x) => C.countText(C.chapterText(x), w.sheet)), w.sheet); copy.stats = { withSpaces: t.withSpaces, noSpaces: t.noSpaces, sheets: t.sheets };
    await N.storage.putVersion(copy); s.versionId = copy.id; savePrefs(); toast('제출본으로 고정했습니다. 이 버전은 더 이상 바뀌지 않습니다.'); N.render();
  }
  async function exportSubmission(c, w, v) {
    const body = C.toTxt(v, { workTitle: '', chapterTitles: true });
    const cover = [`제목: ${w.title}`, `부문: ${c.section || ''}`, `필명: ${w.penName || '(필명 미입력)'}`, `본명: ${w.realName || '(본명 미입력)'}`, `연락처: ${c.contact || '(연락처 미입력)'}`, '', `공모전: ${c.name}`].join('\n') + '\n';
    const safe = (x) => x.replace(/[\\/:*?"<>|]/g, '_');
    await N.saveFile(`${safe(w.title)}_본문(제목·이름 없음).txt`, body, 'text/plain'); await N.saveFile(`${safe(w.title)}_표지.txt`, cover, 'text/plain');
  }
  function fitCard() {
    const out = h('div', { class: 'stack' });
    return h('div', { class: 'card stack', style: 'margin-top:14px' }, h('h2', {}, '어느 공모전에 맞을까 (AI 검토)'),
      h('div', { class: 'small muted' }, '작품의 최근 심사 요약과 위에 입력한 공모전 정보만 근거로 검토합니다. 입력하지 않은 요강은 “확인 필요”로 남기고 추측하지 않으며, 작품의 본질을 바꿔 가며 취향에 맞추라고 권하지 않습니다.'),
      S.work ? h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', disabled: U.running, onclick: async (e) => { e.target.disabled = true; out.replaceChildren(h('div', { class: 'muted' }, '검토 중…')); try { out.replaceChildren(textOf(await fitRun())); } catch (err) { out.replaceChildren(h('div', { class: 'banner danger' }, '검토하지 못했습니다: ' + (err.message || err.code))); } e.target.disabled = false; } }, `“${S.work.title}” 적합도 검토`)) : h('div', { class: 'muted' }, '작품을 먼저 여세요(작품 보관함).'), out);
  }
  async function fitRun() {
    const sample = await getSample(); if (!sample) throw new Error('이 환경에서는 AI를 쓸 수 없습니다.'); const w = S.work; const list = contests(); if (!list.length) throw new Error('공모전을 먼저 등록하세요.');
    const r = (w.reviews || []).slice(-1)[0];
    const summary = r && r.scale === 100 ? `점수 ${r.verdict.score}(${r.verdict.label}). 버티는 것: ${r.report.keeps.map((k) => k.what).join(', ')} / 감점: ${r.report.deductions.map((d) => DED_NAME[d.no] + ' ' + d.problem).join('; ')} / 지면: ${r.report.venue}` : r ? `등급 ${r.verdict.grade}(${r.verdict.label}), 평균 ${r.verdict.avg}. 장점: ${r.report.strengths} / 치명적 약점: ${r.report.fatalWeakness} / 불리한 요소: ${r.report.disadvantages}` : '(아직 심사위원 진단을 하지 않았습니다. 작품 정보만으로 검토합니다.)';
    const info = `제목: ${w.title}\n장르: ${w.genre}\n분량: 공백 포함 ${w.counts.withSpaces}자 / 원고지 ${w.counts.sheets}매\n줄거리: ${w.synopsis || '(없음)'}`;
    const cs = JSON.stringify(list.map((c) => ({ 이름: c.name, 부문: c.section, 분량단위: UNITS.find((u) => u[0] === c.unit)[1], 하한: c.min, 상한: c.max, 제출방식: c.method, 마감: c.deadline, AI규정: c.aiRule, 특이사항: c.note })));
    const engine = A.createEngine({ sample, config: cfgFromPrefs() });
    return (await engine.call({ role: '심사위원', task: 'contestFit', label: '공모전 적합도', prompt: P.T.contestFit({ summary, info, contests: cs }) })).text;
  }

  /* ───────────── 시작 ───────────── */
  async function init(app) {
    N = app; ({ h, S, $, fmt, fmtDate, toast, modal, askConfirm } = app);
    N.views.wizard = renderWizard; N.views.ai = renderAI; N.views.proposals = renderReview; N.views.bible = renderBible; N.views.contests = renderContests; N.views.profiles = renderProfiles; N.sceneDialog = sceneDialog; N.profileSelect = profileSelect; N.intensityControls = intensityControls; N.hooks.settings.push(settingsCard); N.hooks.afterRender = updateStrip;
    const jobs = await N.storage.listJobs();
    for (const j of jobs) if (j.status === 'running') { j.status = 'paused'; j.pausedReason = '창을 닫거나 새로고침해 중단되었습니다. 저장된 지점부터 이어서 진행할 수 있습니다.'; j.steps.forEach((s) => { if (s.status === 'running') s.status = 'pending'; }); await N.storage.putJob(j); }
    // 이전 버전에서 만든 작품 바로잡기: 초고는 써 놓고 작품이 빈 자리표시 버전을 가리키고 있으면 초고로 연결한다.
    for (const j of jobs.filter((x) => x.type === 'draft' && x.resultVersionId && ['done', 'partial'].includes(x.status))) {
      try {
        const w = await N.storage.getWork(j.workId); if (!w || w.currentVersionId === j.resultVersionId) continue;
        const cur = w.currentVersionId ? await N.storage.getVersion(w.currentVersionId) : null;
        if (!cur || (!cur.frozen && cur.chapters.every((c) => c.paragraphs.every((p) => !p.text.trim())))) await N.adoptVersion(j.workId, j.resultVersionId);
      } catch (e) { /* 다음 실행 때 다시 시도 */ }
    }
    const m = await N.storage.getMeta('wizard'); if (m) U.wiz = Object.assign(U.wiz, m);
    if (!U.wiz.form) U.wiz.form = defaultForm();
    const last = jobs.filter((j) => j.status === 'paused').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]; if (last) U.job = last;
    window.__NSAI = { U, execJob, showReport };
  }
  window.NSAIUI = { init };
})();
