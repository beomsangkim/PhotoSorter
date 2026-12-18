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

  // "photo.jpg"가 있으면 "photo (1).jpg", "photo (2).jpg" ... 순서로 빈 이름을 찾습니다.
  // 여러 파일을 동시에 처리하므로, 고른 이름은 reserved에 먼저 적어 두어 두 파일이 같은 이름을 잡지 않게 합니다.
  // nameIsFree: 방금 확인해서 name이 비어 있는 걸 알면 다시 찾지 않습니다.
  async function uniqueName(dir, name, reserved = new Set(), nameIsFree = false) {
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let n = 0; ; n++) {
      const candidate = n ? `${base} (${n})${ext}` : name;
      if (reserved.has(candidate)) continue;
      reserved.add(candidate);
      if ((!n && nameIsFree) || !await exists(dir, candidate)) return candidate;
    }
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

  // 저장할 폴더에 같은 이름의 같은 파일이 이미 있는지. 같으면 true, 이름이 비어 있으면 null
  async function alreadyThere(dir, name, file) {
    try {
      return await sameContent(file, await (await dir.getFileHandle(name)).getFile());
    } catch (e) {
      return e.name === 'NotFoundError' ? null : false; // false: 폴더이거나 읽을 수 없음
    }
  }

  async function copyFile(fileHandle, destDir, destName, file) {
    file = file || await fileHandle.getFile();
    const target = await destDir.getFileHandle(destName, { create: true });
    try {
      const writable = await target.createWritable();
      await writable.write(file);
      await writable.close();
    } catch (e) {
      await destDir.removeEntry(destName).catch(() => {}); // 만들다 만 빈 파일을 남기지 않음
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
    const reservedByDir = new Map(); // 폴더별로 이번 작업에서 이미 고른 이름
    const firstByDir = new Map();    // 폴더별로 이번 작업에서 처음 들어간 파일 (이름 → File)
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
          // 같은 파일이 이미 있거나, 이번 작업에서 같은 파일이 먼저 들어갔으면 건너뜀
          const file = await item.handle.getFile();
          if (!firstByDir.has(key)) firstByDir.set(key, new Map());
          const first = firstByDir.get(key);
          const twin = first.get(item.name);
          if (!twin) first.set(item.name, file);
          const there = twin && await sameContent(file, twin) || await alreadyThere(destDir, item.name, file);
          if (there) {
            skipped++;
            onProgress(++done, plan.length);
            return;
          }
          if (!reservedByDir.has(key)) reservedByDir.set(key, new Set());
          destName = await uniqueName(destDir, item.name, reservedByDir.get(key), there === null);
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

  PS.executor = { executePlan, undo, uniqueName };
})();

if (typeof module === 'object') module.exports = PS.executor;
