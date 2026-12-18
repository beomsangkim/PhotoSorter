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
  async function scanPhotos(dirHandle, options = {}, path = []) {
    const { recursive = true, videos = true, skipDir = null } = options;
    const found = [];
    for await (const entry of dirHandle.values()) {
      if (entry.kind === 'file') {
        if (isTarget(entry.name, videos)) found.push({ handle: entry, parent: dirHandle, path });
      } else if (recursive) {
        if (skipDir && await entry.isSameEntry(skipDir)) continue;
        found.push(...await scanPhotos(entry, options, [...path, entry.name]));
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
  // 순서는 날짜 읽는 순서(EXIF → 영상정보 → 파일명 → 수정일 → 날짜없음)를 따릅니다.
  function summarize(plan) {
    const order = [...PS.dateReader.READERS.map((r) => r.name), '날짜없음'];
    const counts = {};
    for (const key of order) {
      const count = plan.filter((item) => (item.source || '날짜없음') === key).length;
      if (count) counts[key] = count;
    }
    return counts;
  }

  PS.planner = { isTarget, scanPhotos, buildPlan, summarize };
})();

if (typeof module === 'object') module.exports = PS.planner;
