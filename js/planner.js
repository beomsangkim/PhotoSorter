// 계획 만들기: 원본 폴더를 훑어서 "어떤 파일을 어디로" 보낼지 정합니다.
// 여기서는 파일을 절대 건드리지 않습니다. 실제 작업은 executor.js가 합니다.
var PS = globalThis.PS || (globalThis.PS = {});

(function () {
  function isPhoto(name) {
    const dot = name.lastIndexOf('.');
    if (dot < 0) return false;
    return PS.config.photoExtensions.includes(name.slice(dot + 1).toLowerCase());
  }

  // 원본 폴더 안의 사진을 모두 찾습니다.
  // 반환값: [{ handle, parent, path: ['하위', '폴더'] }]
  // skipDir: 대상 폴더가 원본 폴더 안에 있을 때 다시 읽지 않도록 건너뜀
  async function scanPhotos(dirHandle, { recursive = true, skipDir = null } = {}, path = []) {
    const found = [];
    for await (const entry of dirHandle.values()) {
      if (entry.kind === 'file') {
        if (isPhoto(entry.name)) found.push({ handle: entry, parent: dirHandle, path });
      } else if (recursive) {
        if (skipDir && await entry.isSameEntry(skipDir)) continue;
        found.push(...await scanPhotos(entry, { recursive, skipDir }, [...path, entry.name]));
      }
    }
    return found;
  }

  // 계획 한 줄: { handle, parent, path, name, date, source, folders }
  // options: { layout: 'year' | 'month' | 'day', format: 'korean' | 'number' }
  async function buildPlan(photos, { layout, format }, onProgress = () => {}) {
    const plan = [];
    for (let i = 0; i < photos.length; i++) {
      const photo = photos[i];
      const file = await photo.handle.getFile();
      const { date, source } = await PS.dateReader.getPhotoDate(file);
      plan.push({
        ...photo,
        name: photo.handle.name,
        date,
        source,
        folders: PS.layout.folderFor(date, layout, format),
      });
      onProgress(i + 1, photos.length);
    }
    return plan;
  }

  // 날짜를 어떤 방법으로 알아냈는지 개수를 셉니다. 예) { EXIF: 900, 수정일: 12 }
  function summarize(plan) {
    const counts = {};
    for (const item of plan) {
      const key = item.source || '날짜없음';
      counts[key] = (counts[key] || 0) + 1;
    }
    return counts;
  }

  PS.planner = { isPhoto, scanPhotos, buildPlan, summarize };
})();

if (typeof module === 'object') module.exports = PS.planner;
