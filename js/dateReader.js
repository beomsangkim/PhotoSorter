// 사진의 촬영 날짜를 알아냅니다.
// 날짜는 시간대 문제를 피하려고 Date 대신 { year, month, day } 객체로 다룹니다.
//
// 새로운 날짜 읽기 방법을 추가하려면 아래 READERS 배열에
// { name, read: async (file) => 날짜 또는 null } 을 하나 더 넣으면 됩니다.
// 배열 앞에 있는 방법부터 차례로 시도합니다.
var PS = globalThis.PS || (globalThis.PS = {});

(function () {
  function makeDate(year, month, day) {
    year = Number(year); month = Number(month); day = Number(day);
    if (year < 1900 || year > 2100) return null;
    // 2023-02-30 같은 없는 날짜를 걸러냅니다.
    const check = new Date(year, month - 1, day);
    if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) return null;
    return { year, month, day };
  }

  // ---- 1. EXIF ---------------------------------------------------------
  // JPEG, HEIC 등에 들어 있는 "Exif\0\0" 블록을 찾아 TIFF 구조를 읽습니다.
  const TAG_DATETIME = 0x0132;          // IFD0: 파일 수정 날짜
  const TAG_EXIF_IFD = 0x8769;          // IFD0: Exif IFD 위치
  const TAG_DATETIME_ORIGINAL = 0x9003; // Exif IFD: 촬영 날짜
  const TAG_DATETIME_DIGITIZED = 0x9004;

  function findExifHeader(bytes) {
    // "Exif\0\0" 다음에 "II*\0" 또는 "MM\0*" 가 오는 위치를 찾습니다.
    for (let i = 0; i + 10 < bytes.length; i++) {
      if (bytes[i] === 0x45 && bytes[i + 1] === 0x78 && bytes[i + 2] === 0x69 && bytes[i + 3] === 0x66 &&
          bytes[i + 4] === 0 && bytes[i + 5] === 0) {
        const t = i + 6;
        const le = bytes[t] === 0x49 && bytes[t + 1] === 0x49 && bytes[t + 2] === 0x2a && bytes[t + 3] === 0;
        const be = bytes[t] === 0x4d && bytes[t + 1] === 0x4d && bytes[t + 2] === 0 && bytes[t + 3] === 0x2a;
        if (le || be) return t;
      }
    }
    // DNG/TIFF 파일은 파일 자체가 TIFF 구조입니다.
    if ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a) ||
        (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[3] === 0x2a)) return 0;
    return -1;
  }

  function readIfd(view, tiff, offset, little) {
    const tags = {};
    if (offset + 2 > view.byteLength) return tags;
    const count = view.getUint16(offset, little);
    for (let n = 0; n < count; n++) {
      const e = offset + 2 + n * 12;
      if (e + 12 > view.byteLength) break;
      tags[view.getUint16(e, little)] = {
        type: view.getUint16(e + 2, little),
        count: view.getUint32(e + 4, little),
        valueOffset: e + 8,
      };
    }
    return tags;
  }

  function readAscii(view, tiff, tag, little) {
    if (!tag || tag.type !== 2) return null;
    const start = tag.count <= 4 ? tag.valueOffset : tiff + view.getUint32(tag.valueOffset, little);
    let s = '';
    for (let i = 0; i < tag.count - 1 && start + i < view.byteLength; i++) {
      s += String.fromCharCode(view.getUint8(start + i));
    }
    return s;
  }

  function parseExifDateString(s) {
    // 형식: "2023:05:12 14:30:00"
    const m = s && s.match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})/);
    return m ? makeDate(m[1], m[2], m[3]) : null;
  }

  function readExifDateFromBytes(bytes) {
    const tiff = findExifHeader(bytes);
    if (tiff < 0) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    try {
      const little = bytes[tiff] === 0x49;
      const ifd0 = readIfd(view, tiff, tiff + view.getUint32(tiff + 4, little), little);
      const candidates = [];
      if (ifd0[TAG_EXIF_IFD]) {
        const exif = readIfd(view, tiff, tiff + view.getUint32(ifd0[TAG_EXIF_IFD].valueOffset, little), little);
        candidates.push(exif[TAG_DATETIME_ORIGINAL], exif[TAG_DATETIME_DIGITIZED]);
      }
      candidates.push(ifd0[TAG_DATETIME]);
      for (const tag of candidates) {
        const date = parseExifDateString(readAscii(view, tiff, tag, little));
        if (date) return date;
      }
    } catch (e) {
      // 깨진 EXIF는 무시하고 다음 방법으로 넘어갑니다.
    }
    return null;
  }

  async function readExifDate(file) {
    const buf = await file.slice(0, PS.config.exifScanBytes).arrayBuffer();
    return readExifDateFromBytes(new Uint8Array(buf));
  }

  // ---- 2. 파일명 -------------------------------------------------------
  // IMG_20230512_..., 2023-05-12 ..., KakaoTalk_20230512..., Screenshot_2023.05.12 등
  const FILENAME_PATTERNS = [
    // 구분자 있음: 2023-05-12, 2023_05_12, 2023.5.12
    /(?<!\d)((?:19|20)\d{2})[-_.](\d{1,2})[-_.](\d{1,2})(?!\d)/g,
    // 8자리: 20230512, 20230512_143000, 20230512143000(뒤에 시분초 6자리)
    /(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})(?=\d{6}(?!\d)|(?!\d))/g,
  ];

  function readFilenameDate(name) {
    for (const pattern of FILENAME_PATTERNS) {
      for (const m of name.matchAll(pattern)) {
        const date = makeDate(m[1], m[2], m[3]);
        if (date) return date;
      }
    }
    return null;
  }

  // ---- 3. 파일 수정 시간 -----------------------------------------------
  function readModifiedDate(file) {
    if (!file.lastModified) return null;
    const d = new Date(file.lastModified);
    return makeDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

  // ---- 읽는 순서 -------------------------------------------------------
  const READERS = [
    { name: 'EXIF', read: readExifDate },
    { name: '파일명', read: async (file) => readFilenameDate(file.name) },
    { name: '수정일', read: async (file) => readModifiedDate(file) },
  ];

  // 반환값: { date: {year, month, day} | null, source: 'EXIF' | '파일명' | '수정일' | null }
  async function getPhotoDate(file) {
    for (const reader of READERS) {
      const date = await reader.read(file);
      if (date) return { date, source: reader.name };
    }
    return { date: null, source: null };
  }

  PS.dateReader = { READERS, getPhotoDate, readExifDateFromBytes, readFilenameDate, readModifiedDate, makeDate };
})();

if (typeof module === 'object') module.exports = PS.dateReader;
