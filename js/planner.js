// 계획 만들기: 원본 폴더를 훑어서 "어떤 파일을 어디로" 보낼지 정합니다.
// 여기서는 파일을 절대 건드리지 않습니다. 실제 작업은 executor.js가 합니다.
var PS = globalThis.PS || (globalThis.PS = {});

(function () {
  function isTarget(name, videos) {
    const kind = PS.dateReader.mediaKind(name);
    return kind === 'photo' || (videos && kind === 'video');
  }

  // 원본 폴더 안의 사진(과 동영상)을 모두 찾습니다.
  // 반환값: [{ handle, parent, path: ['하위', '폴더'] }]
  // recursive: 하위 폴더도 읽을지
  // videos: 동영상도 포함할지
  // skipDir: 대상 폴더가 원본 폴더 안에 있을 때 다시 읽지 않도록 건너뜀
  // 이름이 '.'으로 시작하는 숨김 파일과 폴더(Mac의 ._IMG_0001.JPG, .Trashes 등)는 건너뜁니다.
  async function scanPhotos(dirHandle, options = {}, path = [], found = []) {
    const { recursive = true, videos = true, skipDir = null } = options;
    for await (const entry of dirHandle.values()) {
      if (entry.name.startsWith('.')) continue;
      if (entry.kind === 'file') {
        if (isTarget(entry.name, videos)) found.push({ handle: entry, parent: dirHandle, path });
      } else if (recursive) {
        if (skipDir && await entry.isSameEntry(skipDir)) continue;
        await scanPhotos(entry, options, [...path, entry.name], found);
      }
    }
    return found;
  }

  const samePath = (a, b) => a.length === b.length && a.every((name, i) => name === b[i]);

  // 폴더 경로를 저장할 폴더에 이미 있는 이름에 맞춥니다. (layout.js의 matchFolder)
  // 경로마다 한 번씩만, 폴더마다 안의 폴더 목록도 한 번씩만 읽습니다. 폴더는 만들지 않습니다.
  function folderResolver(dest) {
    const subDirs = new Map(); // 경로 → 그 안의 폴더 이름 목록
    const resolved = new Map(); // 날짜로 정한 경로 → 실제로 쓸 경로
    const listDirs = (dir, key) => {
      if (!subDirs.has(key)) {
        subDirs.set(key, (async () => {
          const names = [];
          for await (const entry of dir.values()) if (entry.kind === 'directory') names.push(entry.name);
          return names;
        })());
      }
      return subDirs.get(key);
    };
    const walk = async (folders) => {
      const out = [];
      let dir = dest;
      for (const name of folders) {
        if (!dir) { out.push(name); continue; } // 아직 없는 폴더 아래는 그대로
        const names = await listDirs(dir, out.join('/'));
        const pick = PS.layout.matchFolder(name, names);
        out.push(pick);
        dir = names.includes(pick) ? await dir.getDirectoryHandle(pick) : null;
      }
      return out;
    };
    return (folders) => {
      const key = folders.join('/');
      if (!resolved.has(key)) resolved.set(key, walk(folders));
      return resolved.get(key);
    };
  }

  // 계획 한 줄: { handle, parent, path, name, date, source, folders, stay }
  // options: { layout: 'year' | 'month' | 'day', format: 'korean' | 'number', inPlace, dest }
  // dest: 저장할 폴더. 주면 그 안에 이미 있는 폴더 이름('1일 소풍' 등)에 맞춥니다.
  // inPlace: 원본과 대상이 같은 폴더일 때 true. 이미 맞는 자리에 있는 파일은 stay = true로 두고 건드리지 않습니다.
  // signal로 멈추면 null을 돌려줍니다.
  async function buildPlan(photos, { layout, format, inPlace = false, dest = null }, onProgress = () => {}, signal) {
    const plan = new Array(photos.length);
    const resolve = dest ? folderResolver(dest) : null;
    let done = 0;
    await PS.runPool(photos, 8, async (photo, i) => {
      const name = photo.handle.name;
      try {
        const file = await photo.handle.getFile();
        const { date, source } = await PS.dateReader.getPhotoDate(file);
        let folders = PS.layout.folderFor(date, layout, format);
        if (resolve) folders = await resolve(folders);
        plan[i] = { ...photo, name, date, source, folders, stay: inPlace && samePath(photo.path, folders) };
      } catch (e) {
        // 클라우드에만 있는 파일이나 도중에 지워진 파일 등. 이 파일만 빼고 계속합니다.
        plan[i] = { ...photo, name, date: null, source: null, folders: [], error: e.message };
      }
      onProgress(++done, photos.length);
    }, signal);
    return signal && signal.aborted ? null : plan;
  }

  // 날짜를 어떤 방법으로 알아냈는지 개수를 셉니다. 예) { EXIF: 900, 수정일: 12 }
  // 순서는 날짜 읽는 순서(EXIF → 영상정보 → 파일명 → 수정일 → 날짜없음)를 따릅니다.
  function summarize(plan) {
    const order = [...PS.dateReader.READERS.map((r) => r.name), '날짜없음'];
    const counts = {};
    for (const key of order) {
      const count = plan.filter((item) => !item.error && (item.source || '날짜없음') === key).length;
      if (count) counts[key] = count;
    }
    return counts;
  }

  // 비어 있는 하위 폴더 경로를 모두 찾습니다. 지우지는 않고 알려주기만 합니다.
  // 예) ['2026', '2026/10']  (안에 빈 폴더만 있는 폴더도 빈 폴더로 셉니다)
  async function findEmptyDirs(dirHandle) {
    const found = [];
    // 반환값: 이 폴더가 비었는지
    async function walk(dir, prefix) {
      let empty = true;
      for await (const entry of dir.values()) {
        if (entry.kind === 'file') {
          empty = false;
        } else {
          const path = prefix + entry.name;
          if (await walk(entry, path + '/')) found.push(path);
          else empty = false;
        }
      }
      return empty;
    }
    await walk(dirHandle, '');
    return found.sort();
  }

  PS.planner = { isTarget, scanPhotos, buildPlan, summarize, findEmptyDirs };
})();

if (typeof module === 'object') module.exports = PS.planner;
