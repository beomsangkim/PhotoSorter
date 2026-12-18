// 계획 실행: planner.js가 만든 계획대로 파일을 복사하거나 이동합니다.
// 같은 이름의 파일이 이미 있으면, 내용까지 같으면 건너뛰고 다르면 "이름 (1).jpg"로 저장합니다.
// 실행한 내용은 log에 남겨서 undo()로 되돌릴 수 있습니다.
var PS = globalThis.PS || (globalThis.PS = {});

(function () {
  // 한 번 찾은 폴더는 cache에 기억해 두고 다시 씁니다.
  async function getSubDir(root, folders, cache) {
    const key = folders.join('/');
    if (!cache.has(key)) {
      cache.set(key, (async () => {
        let dir = root;
        for (const name of folders) dir = await dir.getDirectoryHandle(name, { create: true });
        return dir;
      })());
    }
    return cache.get(key);
  }

  async function exists(dir, name) {
    try {
      await dir.getFileHandle(name);
      return true;
    } catch (e) {
      if (e.name === 'NotFoundError') return false;
      if (e.name === 'TypeMismatchError') return true; // 같은 이름의 폴더가 있음
      throw e;
    }
  }

  // "photo.jpg", "photo (1).jpg", "photo (2).jpg" ... 순서의 n번째 이름
  function nthName(name, n) {
    if (!n) return name;
    const dot = name.lastIndexOf('.');
    return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
  }

  // 빈 이름을 찾습니다. (되돌리기에서 원래 자리로 돌려놓을 때 씀)
  async function uniqueName(dir, name) {
    for (let n = 0; ; n++) if (!await exists(dir, nthName(name, n))) return nthName(name, n);
  }

  // 같은 파일인지: 크기가 같고 앞뒤 64KB가 같으면 같은 파일로 봅니다.
  // 사진·동영상은 촬영 정보가 앞쪽에 있어서 이 정도로 충분하고, 큰 동영상도 전부 읽지 않습니다.
  const SAMPLE = 64 * 1024;
  async function sameContent(a, b) {
    if (a.size !== b.size) return false;
    const parts = a.size <= SAMPLE * 2 ? [[0, a.size]] : [[0, SAMPLE], [a.size - SAMPLE, a.size]];
    for (const [start, end] of parts) {
      const [x, y] = await Promise.all([a, b].map((f) => f.slice(start, end).arrayBuffer().then((buf) => new Uint8Array(buf))));
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    }
    return true;
  }

  // 저장할 이름 정하기. 같은 파일이 이미 있으면 null(건너뜀)을 돌려줍니다.
  // "photo.jpg", "photo (1).jpg" ... 를 차례로 보면서, 그 자리에 있는 파일(또는 이번 작업에서 그 이름을
  // 먼저 차지한 파일)과 내용이 같으면 건너뛰고, 다르면 다음 이름, 비어 있으면 그 이름을 씁니다.
  // slots: 이 폴더의 이름별 자리 { file: 그 자리 파일(Promise, 비었으면 null), taken }. 동시에 처리하는 파일끼리 나눠 씁니다.
  const diskFile = (dir, name) => dir.getFileHandle(name).then((h) => h.getFile(), (e) => {
    if (e.name === 'NotFoundError') return null;
    if (e.name === 'TypeMismatchError') return { size: -1 }; // 같은 이름의 폴더: 다른 파일로 봄
    throw e;
  });

  async function placeName(dir, name, file, slots) {
    for (let n = 0; ; n++) {
      const candidate = nthName(name, n);
      let slot = slots.get(candidate);
      if (!slot) slots.set(candidate, slot = { file: diskFile(dir, candidate), taken: false });
      let occupant = await slot.file;
      if (!occupant && !slot.taken) { // 비어 있음: 이 파일이 차지
        slot.taken = true;
        slot.file = Promise.resolve(file);
        return candidate;
      }
      if (!occupant) occupant = await slot.file; // 다른 파일이 방금 차지함
      if (await sameContent(file, occupant)) return null;
    }
  }

  async function copyFile(fileHandle, destDir, destName, file) {
    file = file || await fileHandle.getFile();
    const target = await destDir.getFileHandle(destName, { create: true });
    let writable;
    try {
      writable = await target.createWritable();
      await writable.write(file);
      await writable.close();
    } catch (e) {
      // 만들다 만 파일을 남기지 않음. 쓰는 중인 파일은 지울 수 없어서 쓰기를 먼저 취소합니다.
      if (writable) await writable.abort().catch(() => {});
      await destDir.removeEntry(destName).catch(() => {});
      throw e;
    }
    return target;
  }

  // 브라우저가 move()를 지원하면 그대로 옮깁니다(수정일 유지).
  // 지원하지 않으면 복사한 뒤 원본을 지웁니다.
  async function moveFile(fileHandle, srcDir, destDir, destName, file) {
    if (typeof fileHandle.move === 'function') {
      try {
        await fileHandle.move(destDir, destName);
        return;
      } catch (e) {
        // 다른 드라이브 간 이동 등으로 실패하면 복사 방식으로 진행
      }
    }
    await copyFile(fileHandle, destDir, destName, file);
    try {
      await srcDir.removeEntry(fileHandle.name);
    } catch (e) {
      // 복사는 됐는데 원본을 못 지웠음. 되돌리기가 복사본을 지울 수 있게 표시해서 알립니다.
      e.copiedOnly = true;
      throw e;
    }
  }

  // mode: 'copy' | 'move'
  // stay가 true인 항목(이미 맞는 자리에 있는 파일)은 건너뜁니다.
  // 저장할 곳에 같은 파일이 이미 있으면 건너뛰고 원본은 그대로 둡니다.
  // signal로 멈추면 남은 파일은 건드리지 않습니다. 그때까지 한 것은 log에 남아 되돌릴 수 있습니다.
  // 반환값: { log, errors, stayed, skipped, cancelled }
  async function executePlan(plan, destRoot, mode, onProgress = () => {}, signal) {
    const log = [];
    const errors = [];
    let stayed = 0;
    let skipped = 0;
    const dirCache = new Map();
    const slotsByDir = new Map(); // 폴더별 이름 자리 (placeName 참고)
    let done = 0;
    await PS.runPool(plan, 8, async (item) => {
      if (item.stay) {
        stayed++;
      } else if (item.error) {
        errors.push({ name: item.name, message: '파일을 읽지 못했어요. ' + item.error });
      } else {
        let destDir, destName;
        try {
          const key = item.folders.join('/');
          destDir = await getSubDir(destRoot, item.folders, dirCache);
          // 이미 그 폴더에 있는 파일 (저장할 폴더가 가져올 폴더의 상위 폴더일 때 생김)
          if (await destDir.isSameEntry(item.parent)) {
            stayed++;
            onProgress(++done, plan.length);
            return;
          }
          const file = await item.handle.getFile();
          if (!slotsByDir.has(key)) slotsByDir.set(key, new Map());
          destName = await placeName(destDir, item.name, file, slotsByDir.get(key));
          if (!destName) { // 같은 파일이 이미 있음
            skipped++;
            onProgress(++done, plan.length);
            return;
          }
          if (mode === 'move') {
            await moveFile(item.handle, item.parent, destDir, destName, file);
          } else {
            await copyFile(item.handle, destDir, destName, file);
          }
          log.push({ mode, srcDir: item.parent, srcName: item.name, destDir, destName });
        } catch (e) {
          if (e.copiedOnly) {
            log.push({ mode: 'copy', srcDir: item.parent, srcName: item.name, destDir, destName });
            errors.push({ name: item.name, message: '원본을 지우지 못해서 복사만 했어요.' });
          } else {
            errors.push({ name: item.name, message: e.message });
          }
        }
      }
      onProgress(++done, plan.length);
    }, signal);
    return { log, errors, stayed, skipped, cancelled: !!(signal && signal.aborted) };
  }

  // 마지막 작업을 거꾸로 되돌립니다.
  async function undo(log, onProgress = () => {}) {
    const errors = [];
    const items = [...log].reverse();
    for (let i = 0; i < items.length; i++) {
      const { mode, srcDir, srcName, destDir, destName } = items[i];
      try {
        if (mode === 'move') {
          const handle = await destDir.getFileHandle(destName);
          const backName = await uniqueName(srcDir, srcName);
          await moveFile(handle, destDir, srcDir, backName);
        } else {
          await destDir.removeEntry(destName);
        }
      } catch (e) {
        errors.push({ name: destName, message: e.message });
      }
      onProgress(i + 1, items.length);
    }
    return { errors };
  }

  // 되돌리기 전에 물어볼 문구. 이동 중 원본을 못 지운 파일은 복사로 기록되므로 섞일 수 있습니다.
  function undoQuestion(log) {
    const moved = log.filter((item) => item.mode === 'move').length;
    const copied = log.length - moved;
    const n = (count) => count.toLocaleString();
    if (!copied) return `방금 옮긴 ${n(moved)}개를 원래 자리로 돌려놓을까요?`;
    if (!moved) return `방금 복사한 ${n(copied)}개를 지울까요? 원본은 그대로 있어요.`;
    return `방금 옮긴 ${n(moved)}개는 원래 자리로 돌려놓고, 복사만 된 ${n(copied)}개는 지울까요? 원본은 그대로 있어요.`;
  }

  PS.executor = { executePlan, undo, uniqueName, undoQuestion };
})();

if (typeof module === 'object') module.exports = PS.executor;
