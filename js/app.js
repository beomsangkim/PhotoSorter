// 화면과 로직을 연결합니다. 실제 분류 로직은 planner.js / executor.js에 있습니다.
(function () {
  const $ = (id) => document.getElementById(id);

  const state = {
    src: null,      // 원본 폴더 핸들
    dest: null,     // 대상 폴더 핸들
    plan: null,     // 미리보기로 만든 계획
    planKey: null,  // 계획을 만들 때의 설정 (설정이 바뀌면 다시 만듦)
    lastLog: null,  // 되돌리기용 기록
    busy: false,
  };

  // ---- 설정 읽기 -------------------------------------------------------
  const getRadio = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
  const getLayout = () => getRadio('layout');
  const getFormat = () => getRadio('format');
  const getMode = () => getRadio('mode');
  const getRecursive = () => $('recursive').checked;
  const getVideos = () => $('videos').checked;
  const settingsKey = () => [getLayout(), getFormat(), getRecursive(), getVideos()].join('|');

  // ---- 화면 갱신 -------------------------------------------------------
  function setStatus(text, isError = false) {
    $('status').textContent = text;
    $('status').style.color = isError ? 'var(--error)' : '';
  }

  function setProgress(done, total) {
    $('bar').style.width = total ? `${(done / total) * 100}%` : '0';
  }

  function refreshButtons() {
    const ready = state.src && state.dest && !state.busy;
    $('preview').disabled = !ready;
    $('run').disabled = !ready;
    $('pickSrc').disabled = state.busy;
    $('pickDest').disabled = state.busy;
    $('undo').disabled = state.busy || !state.lastLog || state.lastLog.length === 0;
  }

  function cell(text, className) {
    const span = document.createElement('span');
    span.textContent = text;
    if (className) span.className = className;
    return span;
  }

  function showPlan(plan) {
    const summary = $('summary');
    summary.replaceChildren();
    const chip = (text, warn) => {
      const c = cell(text, 'chip' + (warn ? ' warn' : ''));
      summary.append(c);
    };
    const videoCount = plan.filter((item) => PS.dateReader.mediaKind(item.name) === 'video').length;
    chip(`사진 ${(plan.length - videoCount).toLocaleString()}장`);
    if (videoCount) chip(`동영상 ${videoCount.toLocaleString()}개`);
    for (const [source, count] of Object.entries(PS.planner.summarize(plan))) {
      chip(`${source} ${count.toLocaleString()}`, !PS.dateReader.isReliable(source));
    }

    const results = $('results');
    results.replaceChildren();
    const limit = PS.config.previewRowLimit;
    for (const item of plan.slice(0, limit)) {
      const row = document.createElement('div');
      row.className = 'row' + (PS.dateReader.isReliable(item.source) ? '' : ' warn');
      row.append(
        cell([...item.path, item.name].join('/')),
        cell('→', 'arrow'),
        cell(item.folders.join('/') + '/'),
        cell(item.source || '날짜없음', 'source'),
      );
      results.append(row);
    }
    if (plan.length > limit) {
      results.append(cell(`… 외 ${(plan.length - limit).toLocaleString()}개`, 'more'));
    }
  }

  function showErrors(errors) {
    for (const e of errors) {
      const row = document.createElement('div');
      row.className = 'row error';
      row.append(cell(e.name), cell('✕', 'arrow'), cell(e.message), cell('실패', 'source'));
      $('results').prepend(row);
    }
  }

  // ---- 폴더 선택 -------------------------------------------------------
  async function pickFolder(which) {
    try {
      const handle = await window.showDirectoryPicker({ id: which, mode: which === 'dest' ? 'readwrite' : 'read' });
      state[which] = handle;
      const label = $(which + 'Name');
      label.textContent = handle.name;
      label.classList.remove('empty');
      invalidatePlan();
      if (state.src && state.dest) setStatus('미리보기로 확인하거나 바로 정리를 시작하세요.');
    } catch (e) {
      if (e.name !== 'AbortError') setStatus('폴더를 열 수 없습니다: ' + e.message, true);
    }
  }

  function invalidatePlan() {
    state.plan = null;
    state.planKey = null;
    refreshButtons();
  }

  async function ensurePermission(handle, mode) {
    if (await handle.queryPermission({ mode }) === 'granted') return true;
    return (await handle.requestPermission({ mode })) === 'granted';
  }

  // ---- 작업 ------------------------------------------------------------
  async function makePlan() {
    setStatus('파일을 찾는 중…');
    setProgress(0, 0);
    const photos = await PS.planner.scanPhotos(state.src, { recursive: getRecursive(), videos: getVideos(), skipDir: state.dest });
    if (photos.length === 0) {
      setStatus(getVideos() ? '원본 폴더에 사진이나 동영상이 없습니다.' : '원본 폴더에 사진이 없습니다.', true);
      return null;
    }
    const plan = await PS.planner.buildPlan(photos, { layout: getLayout(), format: getFormat() }, (done, total) => {
      setProgress(done, total);
      setStatus(`날짜 읽는 중… ${done.toLocaleString()} / ${total.toLocaleString()}`);
    });
    state.plan = plan;
    state.planKey = settingsKey();
    showPlan(plan);
    return plan;
  }

  async function runTask(task) {
    state.busy = true;
    refreshButtons();
    try {
      await task();
    } catch (e) {
      setStatus('오류: ' + e.message, true);
    } finally {
      state.busy = false;
      refreshButtons();
    }
  }

  function onPreview() {
    runTask(async () => {
      const plan = await makePlan();
      if (plan) setStatus(`미리보기 완료. 아래 내용대로 정리합니다. (아직 파일은 바뀌지 않았습니다)`);
    });
  }

  function onRun() {
    runTask(async () => {
      const mode = getMode();
      if (!await ensurePermission(state.dest, 'readwrite')) return setStatus('대상 폴더에 쓰기 권한이 필요합니다.', true);
      if (mode === 'move' && !await ensurePermission(state.src, 'readwrite')) {
        return setStatus('이동하려면 원본 폴더에 쓰기 권한이 필요합니다.', true);
      }

      const plan = state.plan && state.planKey === settingsKey() ? state.plan : await makePlan();
      if (!plan) return;

      const verb = mode === 'move' ? '이동' : '복사';
      const { log, errors } = await PS.executor.executePlan(plan, state.dest, mode, (done, total) => {
        setProgress(done, total);
        setStatus(`${verb} 중… ${done.toLocaleString()} / ${total.toLocaleString()}`);
      });
      state.lastLog = log;
      invalidatePlan(); // 파일이 바뀌었으니 다음 작업 때 다시 읽음
      showErrors(errors);
      const failText = errors.length ? `, 실패 ${errors.length}개 (위 목록 참고)` : '';
      setStatus(`완료! ${log.length.toLocaleString()}개 ${verb}${failText}`, errors.length > 0);
    });
  }

  function onUndo() {
    const count = state.lastLog.length;
    if (!confirm(`마지막 작업(${count.toLocaleString()}개)을 되돌릴까요?`)) return;
    runTask(async () => {
      const { errors } = await PS.executor.undo(state.lastLog, (done, total) => {
        setProgress(done, total);
        setStatus(`되돌리는 중… ${done.toLocaleString()} / ${total.toLocaleString()}`);
      });
      state.lastLog = null;
      $('summary').replaceChildren();
      $('results').replaceChildren();
      showErrors(errors);
      setStatus(errors.length ? `되돌리기 완료, 실패 ${errors.length}개` : '되돌리기 완료', errors.length > 0);
    });
  }

  // ---- 시작 ------------------------------------------------------------
  // 선택한 설정을 브라우저에 기억해서 다음에 열 때 그대로 보여줍니다.
  const SETTINGS_KEY = 'photoSorter.settings';
  // 방식(복사/이동)은 일부러 기억하지 않습니다. 매번 안전한 '복사'로 시작합니다.
  const SAVED_FIELDS = ['layout', 'format'];

  function loadSettings() {
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch (e) { return {}; }
  }

  function saveSettings() {
    const settings = { recursive: getRecursive(), videos: getVideos() };
    for (const name of SAVED_FIELDS) settings[name] = getRadio(name);
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { /* 저장 못 해도 동작에는 문제 없음 */ }
  }

  function buildRadios(boxId, name, options, selected) {
    const box = $(boxId);
    const keys = Object.keys(options);
    if (!keys.includes(selected)) selected = keys[0];
    for (const key of keys) {
      const wrap = document.createElement('label');
      const input = document.createElement('input');
      Object.assign(input, { type: 'radio', name, value: key, checked: key === selected });
      wrap.append(input, ' ' + options[key].label);
      box.append(wrap);
    }
  }

  function applySavedSettings(saved) {
    buildRadios('layoutOptions', 'layout', PS.layout.LAYOUTS, saved.layout || 'month');
    buildRadios('formatOptions', 'format', PS.layout.NAME_FORMATS, saved.format);
    if (typeof saved.recursive === 'boolean') $('recursive').checked = saved.recursive;
    if (typeof saved.videos === 'boolean') $('videos').checked = saved.videos;
  }

  function init() {
    applySavedSettings(loadSettings());
    if (typeof window.showDirectoryPicker !== 'function') {
      $('unsupported').hidden = false;
      $('pickSrc').disabled = $('pickDest').disabled = true;
      setStatus('');
      return;
    }
    $('pickSrc').onclick = () => pickFolder('src');
    $('pickDest').onclick = () => pickFolder('dest');
    $('preview').onclick = onPreview;
    $('run').onclick = onRun;
    $('undo').onclick = onUndo;
    document.querySelectorAll('.options input').forEach((el) => el.addEventListener('change', () => {
      saveSettings();
      if (state.plan && state.planKey !== settingsKey()) setStatus('설정이 바뀌었습니다. 정리할 때 다시 계산합니다.');
    }));
    refreshButtons();
  }

  init();
})();
