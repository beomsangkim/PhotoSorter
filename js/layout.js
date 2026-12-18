// 분류 규칙: 날짜를 폴더 경로로 바꿉니다.
// 새 규칙(예: "2023년 5월")을 추가하려면 LAYOUTS에 항목을 하나 더 넣으면
// 화면의 선택지에도 자동으로 나타납니다.
var PS = globalThis.PS || (globalThis.PS = {});

(function () {
  const pad = (n) => String(n).padStart(2, '0');

  const LAYOUTS = {
    year:  { label: '년도',     folders: (d) => [String(d.year)] },
    month: { label: '년/월',    folders: (d) => [String(d.year), pad(d.month)] },
    day:   { label: '년/월/일', folders: (d) => [String(d.year), pad(d.month), pad(d.day)] },
  };

  // 날짜를 알 수 없는 사진이 들어갈 폴더
  const UNKNOWN_FOLDER = '날짜없음';

  // 반환값: 폴더 이름 배열. 예) ['2023', '05']
  function folderFor(date, layoutKey) {
    if (!date) return [UNKNOWN_FOLDER];
    const layout = LAYOUTS[layoutKey];
    if (!layout) throw new Error('알 수 없는 분류 규칙: ' + layoutKey);
    return layout.folders(date);
  }

  PS.layout = { LAYOUTS, UNKNOWN_FOLDER, folderFor };
})();

if (typeof module === 'object') module.exports = PS.layout;
