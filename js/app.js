// 화면과 로직을 연결합니다. 실제 분류 로직은 planner.js / executor.js에 있습니다.
(function () {
  const $ = (id) => document.getElementById(id);

  const state = {
    src: null,      // 원본 폴더 핸들
    dest: null,     // 대상 폴더 핸들
    plan: null,     // 미리보기로 만든 계획
    planKey: null,  // 계획을 만들 때의 설정 (설정이 바뀌면 다시 만듦)
    lastLog: null,  // 되돌리기용 기록
    same: false,    // 가져올 폴더와 저장할 폴더가 같은지 (제자리 정리)
    busy: false,
    stop: null,     // 멈추기 버튼용 AbortController (멈출 수 있는 작업 중에만)
  };

  // ---- 설정 읽기 -------------------------------------------------------
  const getRadio = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
  const getLayout = () => getRadio('layout');
  const getFormat = () => getRadio('format');
  const getMode = () => (state.same ? 'move' : getRadio('mode'));
  const getRecursive = () => $('recursive').checked;
  const getVideos = () => $('videos').checked;
  const settingsKey = () => [getLayout(), getFormat(), getRecursive(), getVideos()].join('|');
  const n = (count) => count.toLocaleString();

  // ---- 화면 갱신 -------------------------------------------------------
  function setStatus(text, isError = false) {
    $('status').textContent = text;
    $('status').style.color = isError ? 'var(--error)' : '';
  }

  function setProgress(done, total) {
    $('bar').value = total ? done / total : 0;
  }

  // 진행 상황 알림. 글자는 0.25초에 한 번만 바꿉니다.
  // (화면 낭독기가 파일마다 읽지 않게 하고, 파일이 많을 때 화면 갱신도 줄임)
  function reporter(label) {
    let last = 0;
    return (done, total) => {
      setProgress(done, total);
      const now = Date.now();
      if (done === total || now - last > 250) {
        last = now;
        setStatus(`${label} ${n(done)} / ${n(total)}`);
      }
    };
  }

  function refreshButtons() {
    const ready = state.src && state.dest && !state.busy;
    $('preview').disabled = !ready;
    $('run').disabled = !ready;
    $('pickSrc').disabled = state.busy;
    $('pickDest').disabled = state.busy;
    $('undo').disabled = state.busy || !state.lastLog || state.lastLog.length === 0;
    $('cancel').hidden = !state.stop;
    $('cancel').disabled = !!state.stop && state.stop.signal.aborted;
  }

  function cell(text, className) {
    const span = document.createElement('span');
    span.textContent = text;
    if (className) span.className = className;
    if (className === 'arrow') span.setAttribute('aria-hidden', 'true');
    return span;
  }

  function makeRow(className, ...cells) {
    const row = document.createElement('li');
    row.className = 'row' + (className ? ' ' + className : '');
    row.append(...cells);
    return row;
  }

  function showPlan(plan) {
    const summary = $('summary');
    summary.replaceChildren();
    const chip = (text, warn) => {
      const c = cell(text, 'chip' + (warn ? ' warn' : ''));
      summary.append(c);
    };
    const videoCount = plan.filter((item) => PS.dateReader.mediaKind(item.name) === 'video').length;
    chip(`사진 ${n(plan.length - videoCount)}장`);
    if (videoCount) chip(`동영상 ${n(videoCount)}개`);

    // 날짜를 어디서 알아냈는지. '찍은 날짜'처럼 화면 이름이 같은 것은 합쳐서 셉니다.
    const byLabel = new Map();
    for (const [source, count] of Object.entries(PS.planner.summarize(plan))) {
      const label = PS.dateReader.labelOf(source);
      const prev = byLabel.get(label) || { count: 0, warn: false };
      byLabel.set(label, { count: prev.count + count, warn: !PS.dateReader.isReliable(source) });
    }
    for (const [label, { count, warn }] of byLabel) chip(`${label} ${n(count)}`, warn);

    const stayCount = plan.filter((item) => item.stay).length;
    if (stayCount) chip(`이미 제자리 ${n(stayCount)}`);
    const errorCount = plan.filter((item) => item.error).length;
    if (errorCount) chip(`읽지 못함 ${n(errorCount)}`, true);

    const results = $('results');
    results.replaceChildren();
    const limit = PS.config.previewRowLimit;
    for (const item of plan.slice(0, limit)) {
      results.append(makeRow(
        item.error ? 'error' : item.stay ? 'stay' : PS.dateReader.isReliable(item.source) ? '' : 'warn',
        cell([...item.path, item.name].join('/')),
        cell('→', 'arrow'),
        cell(item.error ? '건너뜀' : item.stay ? '그대로' : item.folders.join('/') + '/'),
        cell(item.error ? '읽지 못함' : PS.dateReader.labelOf(item.source), 'source'),
      ));
    }
    if (plan.length > limit) {
      const more = document.createElement('li');
      more.className = 'more';
      more.textContent = `그 밖에 ${n(plan.length - limit)}개 더`;
      results.append(more);
    }
  }

  function showErrors(errors) {
    for (const e of errors) {
      $('results').prepend(makeRow('error', cell(e.name), cell('✕', 'arrow'), cell(e.message), cell('실패', 'source')));
    }
  }

  function showEmptyDirs(paths) {
    for (const path of paths) {
      $('results').append(makeRow('stay', cell(path + '/'), cell('', 'arrow'), cell('남겨 둠'), cell('빈 폴더', 'source')));
    }
  }

  // 같은 폴더를 골랐으면 이동만 되게 막습니다. 같은 폴더 안에서 복사하면 사진이 두 벌이 되기 때문입니다.
  async function updateSameFolder() {
    const wasSame = state.same;
    state.same = !!(state.src && state.dest) && await state.src.isSameEntry(state.dest);
    const copy = document.querySelector('input[name="mode"][value="copy"]');
    copy.disabled = state.same;
    $('modeHint').hidden = !state.same;
    if (state.same) document.querySelector('input[name="mode"][value="move"]').checked = true;
    else if (wasSame) copy.checked = true; // 다른 폴더로 바꾸면 다시 안전한 복사로
  }

  // ---- 폴더 선택 -------------------------------------------------------
  function setFolder(which, handle) {
    state[which] = handle;
    const label = $(which + 'Name');
    label.textContent = handle.name;
    label.classList.remove('empty');
  }

  async function pickFolder(which) {
    try {
      const handle = await window.showDirectoryPicker({ id: which, mode: which === 'dest' ? 'readwrite' : 'read' });
      setFolder(which, handle);
      saveFolder(which, handle);
      await updateSameFolder();
      invalidatePlan();
      if (state.same) setStatus('같은 폴더 안에서 정리해요. 이미 맞는 자리에 있는 파일은 건드리지 않아요.');
      else if (state.src && state.dest) setStatus('미리보기로 먼저 확인해 볼 수 있어요.');
    } catch (e) {
      if (e.name !== 'AbortError') setStatus('폴더를 열지 못했어요. ' + e.message, true);
    }
  }

  // ---- 폴더 기억 (IndexedDB) -------------------------------------------
  // 고른 폴더를 브라우저에 기억해 두고 다음에 열 때 다시 씁니다.
  // 다시 열었을 때는 브라우저가 접근을 한 번 더 묻습니다. 저장이 안 돼도 동작에는 문제 없습니다.
  function folderStore(mode, use) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('photoSorter', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('folders');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const request = use(open.result.transaction('folders', mode).objectStore('folders'));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      };
    });
  }

  const isRealFolder = (handle) => window.FileSystemHandle && handle instanceof FileSystemHandle;

  function saveFolder(which, handle) {
    if (isRealFolder(handle)) folderStore('readwrite', (store) => store.put(handle, which)).catch(() => {});
  }

  async function loadFolders() {
    try {
      let found = false;
      for (const which of ['src', 'dest']) {
        const handle = await folderStore('readonly', (store) => store.get(which));
        // 불러오는 사이에 사용자가 직접 고른 폴더는 덮어쓰지 않음
        if (isRealFolder(handle) && !state[which]) {
          setFolder(which, handle);
          found = true;
        }
      }
      if (!found) return;
      await updateSameFolder();
      refreshButtons();
      setStatus('지난번에 고른 폴더예요. 다른 폴더를 쓰려면 고르기를 누르세요.');
    } catch (e) { /* 기억한 폴더가 없거나 지워졌음. 새로 고르면 됨 */ }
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

  // 필요한 권한을 차례로 묻습니다. needs: [[핸들, 'read' | 'readwrite', 거절됐을 때 문구], ...]
  // 브라우저가 한 번 클릭에 허락 창을 하나만 띄울 때가 있어서, 못 띄우면 다시 눌러 달라고 합니다.
  async function allow(needs) {
    for (const [handle, mode, refused] of needs) {
      try {
        if (await ensurePermission(handle, mode)) continue;
        setStatus(refused, true);
      } catch (e) {
        setStatus('허락 창을 띄우지 못했어요. 버튼을 한 번 더 눌러 주세요.', true);
      }
      return false;
    }
    return true;
  }

  const SRC_REFUSED = '가져올 폴더를 읽을 수 있게 허용해 주세요.';
  const DEST_REFUSED = '저장할 폴더에 쓰기를 허용해 주세요.';

  // ---- 작업 ------------------------------------------------------------
  async function makePlan(signal) {
    // 설정은 시작할 때 한 번만 읽습니다. 도중에 바꿔도 이번 계획에는 섞이지 않습니다.
    const key = settingsKey();
    const videos = getVideos();
    const options = { layout: getLayout(), format: getFormat(), inPlace: state.same, dest: state.dest };
    setStatus('파일 찾는 중…');
    setProgress(0, 0);
    const photos = await PS.planner.scanPhotos(state.src, { recursive: getRecursive(), videos, skipDir: state.dest });
    if (photos.length === 0) {
      setStatus(videos ? '가져올 폴더에 사진이나 동영상이 없어요.' : '가져올 폴더에 사진이 없어요.', true);
      return null;
    }
    const plan = await PS.planner.buildPlan(photos, options, reporter('날짜 읽는 중…'), signal);
    if (!plan) {
      setStatus('멈췄어요. 아직 아무 파일도 옮기지 않았어요.');
      return null;
    }
    state.plan = plan;
    state.planKey = key;
    showPlan(plan);
    return plan;
  }

  // cancellable이면 작업 중에 멈추기 버튼을 보여 주고, task에 AbortSignal을 넘깁니다.
  async function runTask(task, cancellable = false) {
    state.busy = true;
    if (cancellable) state.stop = new AbortController();
    $('results').setAttribute('aria-busy', 'true');
    refreshButtons();
    try {
      await task(state.stop && state.stop.signal);
    } catch (e) {
      setStatus('문제가 생겼어요. ' + e.message, true);
    } finally {
      state.busy = false;
      state.stop = null;
      $('results').removeAttribute('aria-busy');
      refreshButtons();
    }
  }

  function onPreview() {
    runTask(async (signal) => {
      if (!await allow([[state.src, 'read', SRC_REFUSED], [state.dest, 'readwrite', DEST_REFUSED]])) return;
      const plan = await makePlan(signal);
      if (!plan) return;
      // 복사하거나 다른 드라이브로 옮기면 파일의 수정한 날짜가 오늘로 바뀝니다.
      const byMtime = plan.filter((item) => item.source === '수정일').length;
      setStatus('이렇게 정리돼요. 아직 아무 파일도 옮기지 않았어요.' +
        (byMtime ? ` ${n(byMtime)}개는 수정한 날짜로 정했는데, 복사하면 그 날짜가 오늘로 바뀌어요.` : ''));
    }, true);
  }

  function onRun() {
    runTask(async (signal) => {
      const mode = getMode();
      // 가져올 폴더 권한을 먼저 묻습니다. 이동할 때는 원본을 지워야 해서 쓰기 권한도 필요합니다.
      const ok = await allow([
        mode === 'move' ? [state.src, 'readwrite', '이동하려면 가져올 폴더에도 쓰기를 허용해 주세요.'] : [state.src, 'read', SRC_REFUSED],
        [state.dest, 'readwrite', DEST_REFUSED],
      ]);
      if (!ok) return;

      const plan = state.plan && state.planKey === settingsKey() ? state.plan : await makePlan(signal);
      if (!plan) return;

      const { log, errors, stayed, skipped, cancelled } = await PS.executor.executePlan(plan, state.dest, mode,
        reporter(mode === 'move' ? '옮기는 중…' : '복사하는 중…'), signal);
      state.lastLog = log;
      invalidatePlan(); // 파일이 바뀌었으니 다음 작업 때 다시 읽음
      showErrors(errors);

      // 이동하고 나면 빈 폴더가 생길 수 있어요. 지우지 않고 알려만 줍니다.
      const emptyDirs = mode === 'move' ? await PS.planner.findEmptyDirs(state.src) : [];
      showEmptyDirs(emptyDirs);

      const parts = [log.length ? `${n(log.length)}개 ${mode === 'move' ? '옮겼어요' : '복사했어요'}.` : '새로 정리할 파일이 없어요.'];
      if (cancelled) parts.unshift('멈췄어요.');
      if (stayed) parts.push(`${n(stayed)}개는 이미 제자리라 그대로 뒀어요.`);
      if (skipped) parts.push(`${n(skipped)}개는 같은 파일이 이미 있어서 건너뛰었어요.`);
      if (errors.length) parts.push(`${n(errors.length)}개는 실패했어요.`);
      if (emptyDirs.length) parts.push(`빈 폴더 ${n(emptyDirs.length)}개가 남아 있어요.`);
      setStatus(parts.join(' '), errors.length > 0);
    }, true);
  }

  function onCancel() {
    if (!state.stop) return;
    state.stop.abort();
    refreshButtons();
    setStatus('멈추는 중… 지금 처리하던 파일까지만 마칠게요.');
  }

  function onUndo() {
    const count = n(state.lastLog.length);
    const question = state.lastLog[0].mode === 'move'
      ? `방금 옮긴 ${count}개를 원래 자리로 돌려놓을까요?`
      : `방금 복사한 ${count}개를 지울까요? 원본은 그대로 있어요.`;
    if (!confirm(question)) return;
    runTask(async () => {
      const { errors } = await PS.executor.undo(state.lastLog, reporter('되돌리는 중…'));
      state.lastLog = null;
      $('summary').replaceChildren();
      $('results').replaceChildren();
      showErrors(errors);
      setStatus(errors.length ? `되돌렸어요. ${n(errors.length)}개는 실패했어요.` : '되돌렸어요.', errors.length > 0);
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
    $('cancel').onclick = onCancel;
    document.querySelectorAll('.options input').forEach((el) => el.addEventListener('change', () => {
      saveSettings();
      if (state.plan && state.planKey !== settingsKey()) setStatus('설정을 바꿨어요. 정리할 때 새 설정으로 다시 계산해요.');
    }));
    refreshButtons();
    loadFolders();
  }

  init();
})();
