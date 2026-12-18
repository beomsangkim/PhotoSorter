// 계획 실행: planner.js가 만든 계획대로 파일을 복사하거나 이동합니다.
// 같은 이름의 파일이 이미 있으면 덮어쓰지 않고 "이름 (1).jpg"로 저장합니다.
// 실행한 내용은 log에 남겨서 undo()로 되돌릴 수 있습니다.
var PS = globalThis.PS || (globalThis.PS = {});

(function () {
  async function getSubDir(root, folders) {
    let dir = root;
    for (const name of folders) dir = await dir.getDirectoryHandle(name, { create: true });
    return dir;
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
  async function uniqueName(dir, name) {
    if (!await exists(dir, name)) return name;
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let n = 1; ; n++) {
      const candidate = `${base} (${n})${ext}`;
      if (!await exists(dir, candidate)) return candidate;
    }
  }

  async function copyFile(fileHandle, destDir, destName) {
    const file = await fileHandle.getFile();
    const target = await destDir.getFileHandle(destName, { create: true });
    const writable = await target.createWritable();
    await writable.write(file);
    await writable.close();
    return target;
  }

  // 브라우저가 move()를 지원하면 그대로 옮깁니다(수정일 유지).
  // 지원하지 않으면 복사한 뒤 원본을 지웁니다.
  async function moveFile(fileHandle, srcDir, destDir, destName) {
    if (typeof fileHandle.move === 'function') {
      try {
        await fileHandle.move(destDir, destName);
        return;
      } catch (e) {
        // 다른 드라이브 간 이동 등으로 실패하면 복사 방식으로 진행
      }
    }
    await copyFile(fileHandle, destDir, destName);
    await srcDir.removeEntry(fileHandle.name);
  }

  // mode: 'copy' | 'move'
  // stay가 true인 항목(이미 맞는 자리에 있는 파일)은 건너뜁니다.
  // 반환값: { log, errors, stayed }
  async function executePlan(plan, destRoot, mode, onProgress = () => {}) {
    const log = [];
    const errors = [];
    let stayed = 0;
    for (let i = 0; i < plan.length; i++) {
      const item = plan[i];
      if (item.stay) {
        stayed++;
        onProgress(i + 1, plan.length);
        continue;
      }
      try {
        const destDir = await getSubDir(destRoot, item.folders);
        const destName = await uniqueName(destDir, item.name);
        if (mode === 'move') {
          await moveFile(item.handle, item.parent, destDir, destName);
        } else {
          await copyFile(item.handle, destDir, destName);
        }
        log.push({ mode, srcDir: item.parent, srcName: item.name, destDir, destName });
      } catch (e) {
        errors.push({ name: item.name, message: e.message });
      }
      onProgress(i + 1, plan.length);
    }
    return { log, errors, stayed };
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
