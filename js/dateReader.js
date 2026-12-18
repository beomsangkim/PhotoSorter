// 사진의 촬영 날짜를 알아냅니다.
// 날짜는 시간대 문제를 피하려고 Date 대신 { year, month, day } 객체로 다룹니다.
//
// 새로운 날짜 읽기 방법을 추가하려면 아래 READERS 배열에
// { name, match, reliable, read: async (file) => 날짜 또는 null } 을 하나 더 넣으면 됩니다.
// 배열 앞에 있는 방법부터 차례로 시도합니다.
var PS = globalThis.PS || (globalThis.PS = {});

(function () {
  const extOf = (name) => {
    const dot = name.lastIndexOf('.');
    return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  };

  // 파일 종류: 'photo' | 'video' | null
  function mediaKind(name) {
    const ext = extOf(name);
    if (PS.config.photoExtensions.includes(ext)) return 'photo';
    if (PS.config.videoExtensions.includes(ext)) return 'video';
    return null;
  }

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

  // TIFF 시작 표시: "II*\0"(리틀 엔디언), "MM\0*"(빅 엔디언).
  // 올림푸스 ORF는 "IIRO"·"IIRS"·"MMOR", 파나소닉 RW2·라이카 RWL은 "IIU\0"으로 시작하지만 구조는 같습니다.
  function isTiff(b, t) {
    const x = b[t + 2], y = b[t + 3];
    if (b[t] === 0x49 && b[t + 1] === 0x49) return (x === 0x2a && y === 0) || (x === 0x52 && (y === 0x4f || y === 0x53)) || (x === 0x55 && y === 0);
    if (b[t] === 0x4d && b[t + 1] === 0x4d) return (x === 0 && y === 0x2a) || (x === 0x4f && y === 0x52);
    return false;
  }

  function findExifHeader(bytes) {
    // DNG, NEF, CR2 같은 RAW와 TIFF는 파일 자체가 TIFF 구조입니다.
    if (isTiff(bytes, 0)) return 0;
    // JPEG·HEIC·RAF: "Exif\0\0" 다음, 캐논 CR3: "CMT2" 상자 다음에 TIFF가 옵니다.
    for (let i = 0; i + 10 < bytes.length; i++) {
      if (bytes[i] === 0x45 && bytes[i + 1] === 0x78 && bytes[i + 2] === 0x69 && bytes[i + 3] === 0x66 &&
          bytes[i + 4] === 0 && bytes[i + 5] === 0 && isTiff(bytes, i + 6)) return i + 6;
      if (bytes[i] === 0x43 && bytes[i + 1] === 0x4d && bytes[i + 2] === 0x54 && bytes[i + 3] === 0x32 && isTiff(bytes, i + 4)) return i + 4;
    }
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
      candidates.push(ifd0[TAG_DATETIME_ORIGINAL], ifd0[TAG_DATETIME]); // CR3의 CMT2는 IFD0에 바로 있음
      for (const tag of candidates) {
        const date = parseExifDateString(readAscii(view, tiff, tag, little));
        if (date) return date;
      }
    } catch (e) {
      // 깨진 EXIF는 무시하고 다음 방법으로 넘어갑니다.
    }
    return null;
  }

  // 형식별로 앞부분을 얼마나 읽을지. 여기 없는 형식(png, gif, bmp)은 EXIF를 찾지 않습니다.
  // JPEG의 EXIF(APP1)는 규격상 64KB를 넘지 않고 파일 맨 앞쪽에 있습니다.
  const EXIF_READ_BYTES = { jpg: 128 * 1024, jpeg: 128 * 1024, heic: 256 * 1024, heif: 256 * 1024, webp: 256 * 1024, tif: 256 * 1024, tiff: 256 * 1024 };
  for (const ext of PS.config.rawExtensions) EXIF_READ_BYTES[ext] = 256 * 1024;
  // HEIC와 WebP는 EXIF가 파일 뒤쪽에 있을 수 있어서, 앞에서 못 찾으면 파일 전체를 봅니다.
  const EXIF_ANYWHERE = ['heic', 'heif', 'webp'];
  const FULL_SCAN_MAX = 64 * 1024 * 1024;

  async function readExifDate(file) {
    const ext = extOf(file.name);
    const limit = EXIF_READ_BYTES[ext];
    const date = readExifDateFromBytes(new Uint8Array(await file.slice(0, limit).arrayBuffer()));
    if (date || !EXIF_ANYWHERE.includes(ext) || file.size <= limit || file.size > FULL_SCAN_MAX) return date;
    return readExifDateFromBytes(new Uint8Array(await file.arrayBuffer()));
  }

  // ---- 2. 동영상 정보 (MP4, MOV, M4V, 3GP) -----------------------------
  // 이 형식들은 "상자(box)"가 줄지어 있는 구조입니다. [크기 4바이트][이름 4바이트][내용]
  // moov 상자 안의 mvhd 상자에 만든 시각이 1904-01-01부터 센 초(UTC)로 들어 있습니다.
  // 큰 동영상도 상자 머리말만 건너뛰며 찾기 때문에 실제로 읽는 양은 몇 KB입니다.
  const ISO_VIDEO_EXTENSIONS = ['mp4', 'mov', 'm4v', '3gp'];
  const SECONDS_1904_TO_1970 = 2082844800;
  const MOOV_READ_BYTES = 1024 * 1024; // mvhd는 보통 moov 맨 앞에 있음

  function boxType(view, offset) {
    let s = '';
    for (let i = 4; i < 8; i++) s += String.fromCharCode(view.getUint8(offset + i));
    return s;
  }

  async function readBoxHeader(file, offset) {
    const view = new DataView(await file.slice(offset, offset + 16).arrayBuffer());
    if (view.byteLength < 8) return null;
    let size = view.getUint32(0);
    let headerSize = 8;
    if (size === 1) {               // 4GB가 넘는 상자: 크기가 뒤의 8바이트에 있음
      if (view.byteLength < 16) return null;
      size = Number(view.getBigUint64(8));
      headerSize = 16;
    } else if (size === 0) {        // 파일 끝까지
      size = file.size - offset;
    }
    if (size < headerSize) return null;
    return { type: boxType(view, 0), size, headerSize };
  }

  async function findMoov(file) {
    let offset = 0;
    for (let n = 0; n < 1000 && offset + 8 <= file.size; n++) {
      const box = await readBoxHeader(file, offset);
      if (!box) return null;
      if (box.type === 'moov') return { start: offset + box.headerSize, size: box.size - box.headerSize };
      offset += box.size;
    }
    return null;
  }

  // moov 내용(bytes)에서 mvhd의 만든 시각(초)을 꺼냅니다.
  function readMvhdSeconds(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 0;
    while (offset + 8 <= view.byteLength) {
      const size = view.getUint32(offset);
      if (size < 8) return null;
      if (boxType(view, offset) === 'mvhd') {
        if (offset + 20 > view.byteLength) return null;
        const version = view.getUint8(offset + 8);
        return version === 1 ? Number(view.getBigUint64(offset + 12)) : view.getUint32(offset + 12);
      }
      offset += size;
    }
    return null;
  }

  // 초 → 이 컴퓨터 시간대 기준 날짜. 0이나 1904/1970년 같은 빈 값은 무시합니다.
  function videoSecondsToDate(seconds) {
    if (!seconds) return null;
    const d = new Date((seconds - SECONDS_1904_TO_1970) * 1000);
    if (d.getFullYear() < 1990) return null;
    return makeDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

  async function readVideoDate(file) {
    try {
      const moov = await findMoov(file);
      if (!moov) return null;
      const end = moov.start + Math.min(moov.size, MOOV_READ_BYTES);
      const bytes = new Uint8Array(await file.slice(moov.start, end).arrayBuffer());
      return videoSecondsToDate(readMvhdSeconds(bytes));
    } catch (e) {
      return null; // 깨진 파일은 다음 방법으로
    }
  }

  // ---- 3. 파일명 -------------------------------------------------------
  // IMG_20230512_..., 2023-05-12 ..., KakaoTalk_20230512..., Screenshot_2023.05.12 등
  const FILENAME_PATTERNS = [
    // 구분자 있음: 2023-05-12, 2023_05_12, 2023.5.12
    /(?<!\d)((?:19|20)\d{2})[-_.](\d{1,2})[-_.](\d{1,2})(?!\d)/g,
    // 8자리: 20230512, 20230512_143000, 20230512143000(시분초 6자리), 20230512143000123(밀리초까지 9자리)
    /(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})(?=\d{6}(?:\d{3})?(?!\d)|(?!\d))/g,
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

  // ---- 4. 파일 수정 시간 -----------------------------------------------
  function readModifiedDate(file) {
    if (!file.lastModified) return null;
    const d = new Date(file.lastModified);
    return makeDate(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

  // ---- 읽는 순서 -------------------------------------------------------
  // match: 이 방법을 쓸 파일인지 (없으면 모든 파일)
  // reliable: 촬영 시각을 직접 읽는 믿을 만한 방법인지 (아니면 미리보기에 주황색 표시)
  // label: 화면에 보여줄 이름
  const isIsoVideo = (file) => ISO_VIDEO_EXTENSIONS.includes(extOf(file.name));
  const READERS = [
    { name: 'EXIF',     label: '찍은 날짜',   reliable: true, match: (file) => extOf(file.name) in EXIF_READ_BYTES, read: readExifDate },
    { name: '영상정보', label: '찍은 날짜',   reliable: true, match: isIsoVideo, read: readVideoDate },
    { name: '파일명',   label: '파일 이름',   read: async (file) => readFilenameDate(file.name) },
    { name: '수정일',   label: '수정한 날짜', read: async (file) => readModifiedDate(file) },
  ];

  function isReliable(source) {
    return READERS.some((r) => r.name === source && r.reliable);
  }

  function labelOf(source) {
    const reader = READERS.find((r) => r.name === source);
    return reader ? reader.label : '날짜 모름';
  }

  // 반환값: { date: {year, month, day} | null, source: 'EXIF' | '영상정보' | '파일명' | '수정일' | null }
  async function getPhotoDate(file) {
    for (const reader of READERS) {
      if (reader.match && !reader.match(file)) continue;
      const date = await reader.read(file);
      if (date) return { date, source: reader.name };
    }
    return { date: null, source: null };
  }

  PS.dateReader = {
    READERS, getPhotoDate, isReliable, labelOf, mediaKind, makeDate,
    readExifDateFromBytes, readVideoDate, readFilenameDate, readModifiedDate,
  };
})();

if (typeof module === 'object') module.exports = PS.dateReader;
