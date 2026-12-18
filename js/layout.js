// 분류 규칙: 날짜를 폴더 경로로 바꿉니다.
//   LAYOUTS      : 어디까지 나눌지 (년 / 년-월 / 년-월-일)
//   NAME_FORMATS : 폴더 이름을 어떻게 쓸지 (2026년 / 2026 ...)
// 둘 다 항목을 하나 추가하면 화면의 선택지에도 자동으로 나타납니다.
var PS = globalThis.PS || (globalThis.PS = {});

(function () {
  const pad = (n) => String(n).padStart(2, '0');

  const LAYOUTS = {
    year:  { label: '연도별', depth: 1 },
    month: { label: '월별',   depth: 2 },
    day:   { label: '일별',   depth: 3 },
  };

  // 첫 번째 항목이 기본값입니다.
  const NAME_FORMATS = {
    korean: { label: '2026년/10월/1일', year: (y) => `${y}년`, month: (m) => `${m}월`, day: (d) => `${d}일` },
    number: { label: '2026/10/01',      year: (y) => String(y), month: pad, day: pad },
  };

  // 날짜를 알 수 없는 사진이 들어갈 폴더
  const UNKNOWN_FOLDER = '날짜없음';

  // 반환값: 폴더 이름 배열. 예) ['2026년', '10월', '1일']
  function folderFor(date, layoutKey, formatKey = 'korean') {
    if (!date) return [UNKNOWN_FOLDER];
    const layout = LAYOUTS[layoutKey];
    const format = NAME_FORMATS[formatKey];
    if (!layout) throw new Error('알 수 없는 분류 단위: ' + layoutKey);
    if (!format) throw new Error('알 수 없는 이름 형식: ' + formatKey);
    const parts = [format.year(date.year), format.month(date.month), format.day(date.day)];
    return parts.slice(0, layout.depth);
  }

  // 저장할 폴더에 이미 있는 폴더 이름에 맞춥니다.
  // '1일'이 없고 '1일 소풍'이나 '01일'이 하나만 있으면 그 폴더를 씁니다.
  // 같은 이름이 있거나, 후보가 없거나 여럿이면 원래 이름(target)을 씁니다.
  // '2026-10-01 여행'처럼 숫자가 이어지는 이름은 연도 폴더로 보지 않습니다.
  function matchFolder(target, names) {
    const want = /^0*(\d+)/.exec(target);
    if (!want || names.includes(target)) return target;
    const found = names.filter((name) => {
      const m = /^0*(\d+)(.*)$/.exec(name);
      return m && m[1] === want[1] && !/^[-._]?\d/.test(m[2]);
    });
    return found.length === 1 ? found[0] : target;
  }

  PS.layout = { LAYOUTS, NAME_FORMATS, UNKNOWN_FOLDER, folderFor, matchFolder };
})();

if (typeof module === 'object') module.exports = PS.layout;
