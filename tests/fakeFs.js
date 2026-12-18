// 메모리 안에서 동작하는 가짜 폴더/파일 핸들 (File System Access API 흉내).
// Node 테스트와 브라우저 UI 테스트에서 진짜 디스크 대신 사용합니다.
(function () {
  function fsError(name, message) {
    const e = new Error(message);
    e.name = name;
    return e;
  }

  class FakeFile {
    constructor(name, bytes, lastModified = Date.now()) {
      this.kind = 'file';
      this.name = name;
      this.bytes = bytes;
      this.lastModified = lastModified;
    }
    async getFile() {
      return new File([this.bytes], this.name, { lastModified: this.lastModified });
    }
    // 진짜 브라우저처럼, 쓰는 중(close나 abort 전)인 파일은 지울 수 없습니다.
    async createWritable() {
      const chunks = [];
      this.writing = (this.writing || 0) + 1;
      const done = () => { this.writing--; };
      return {
        write: async (data) => { chunks.push(new Uint8Array(await new Blob([data]).arrayBuffer())); },
        close: async () => {
          this.bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
          this.lastModified = Date.now();
          done();
        },
        abort: async () => done(),
      };
    }
    async isSameEntry(other) { return other === this; }
  }

  class FakeDir {
    constructor(name = 'root') {
      this.kind = 'directory';
      this.name = name;
      this.entries = new Map();
    }
    async *values() { yield* [...this.entries.values()]; }
    async getDirectoryHandle(name, { create = false } = {}) {
      const e = this.entries.get(name);
      if (e) {
        if (e.kind !== 'directory') throw fsError('TypeMismatchError', name);
        return e;
      }
      if (!create) throw fsError('NotFoundError', name);
      const dir = new FakeDir(name);
      this.entries.set(name, dir);
      return dir;
    }
    async getFileHandle(name, { create = false } = {}) {
      const e = this.entries.get(name);
      if (e) {
        if (e.kind !== 'file') throw fsError('TypeMismatchError', name);
        return e;
      }
      if (!create) throw fsError('NotFoundError', name);
      const file = new FakeFile(name, new Uint8Array(0));
      this.entries.set(name, file);
      return file;
    }
    async removeEntry(name) {
      const e = this.entries.get(name);
      if (!e) throw fsError('NotFoundError', name);
      if (e.writing) throw fsError('NoModificationAllowedError', name);
      this.entries.delete(name);
    }
    async isSameEntry(other) { return other === this; }
    async queryPermission() { return 'granted'; }
    async requestPermission() { return 'granted'; }

    // 테스트 편의 함수 -------------------------------------------------
    addFile(path, bytes = new Uint8Array([1, 2, 3]), lastModified) {
      const parts = path.split('/');
      let dir = this;
      for (const p of parts.slice(0, -1)) {
        if (!dir.entries.has(p)) dir.entries.set(p, new FakeDir(p));
        dir = dir.entries.get(p);
      }
      const name = parts[parts.length - 1];
      dir.entries.set(name, new FakeFile(name, bytes, lastModified));
      return this;
    }
    // 모든 파일 경로 목록 (정렬됨). 예) ['2023/05/a.jpg']
    listFiles(prefix = '') {
      const out = [];
      for (const e of this.entries.values()) {
        const p = prefix + e.name;
        if (e.kind === 'file') out.push(p);
        else out.push(...e.listFiles(p + '/'));
      }
      return out.sort();
    }
  }

  // 테스트용 JPEG: EXIF DateTimeOriginal에 dateString("2023:05:12 14:30:00")을 넣습니다.
  // 촬영 날짜가 든 TIFF 구조 (EXIF의 본체이자, DNG·NEF 같은 RAW 파일의 형태)
  // flat: 촬영 날짜를 Exif IFD 대신 IFD0에 바로 둠 (캐논 CR3의 CMT2 상자)
  function makeExifTiff(dateString, littleEndian = true, flat = false) {
    const str = dateString + '\0'; // 20바이트
    const tiff = new ArrayBuffer(8 + 18 + 18 + str.length);
    const v = new DataView(tiff);
    const le = littleEndian;
    // TIFF 헤더
    v.setUint16(0, le ? 0x4949 : 0x4d4d);
    v.setUint16(2, 42, le);
    v.setUint32(4, flat ? 26 : 8, le);
    // IFD0: 항목 1개 (ExifIFD 포인터)
    v.setUint16(8, 1, le);
    v.setUint16(10, 0x8769, le); v.setUint16(12, 4, le); v.setUint32(14, 1, le); v.setUint32(18, 26, le);
    v.setUint32(22, 0, le);
    // Exif IFD: 항목 1개 (DateTimeOriginal)
    v.setUint16(26, 1, le);
    v.setUint16(28, 0x9003, le); v.setUint16(30, 2, le); v.setUint32(32, str.length, le); v.setUint32(36, 44, le);
    v.setUint32(40, 0, le);
    for (let i = 0; i < str.length; i++) v.setUint8(44 + i, str.charCodeAt(i));
    return new Uint8Array(tiff);
  }

  function makeJpegWithExif(dateString, littleEndian = true) {
    const tiff = makeExifTiff(dateString, littleEndian);
    const exifHeader = [0x45, 0x78, 0x69, 0x66, 0, 0];
    const segLen = 2 + exifHeader.length + tiff.byteLength;
    return new Uint8Array([
      0xff, 0xd8,                                   // SOI
      0xff, 0xe1, segLen >> 8, segLen & 0xff,       // APP1
      ...exifHeader, ...tiff,
      0xff, 0xd9,                                   // EOI
    ]);
  }

  // 테스트용 MP4/MOV: mvhd에 만든 시각(utcMs, 1970 기준 밀리초)을 넣습니다.
  // version: mvhd 버전(0 = 32비트 시각, 1 = 64비트 시각)
  // moovFirst: moov가 mdat보다 앞에 있는지 (휴대폰 영상은 보통 뒤에 있음)
  // largeMdat: mdat 크기를 64비트 형식으로 적을지
  function makeMp4(utcMs, { version = 0, moovFirst = false, largeMdat = false, mdatBytes = 2000 } = {}) {
    const seconds = utcMs === 0 ? 0 : Math.floor(utcMs / 1000) + 2082844800;
    const box = (type, body) => {
      const out = new Uint8Array(8 + body.length);
      new DataView(out.buffer).setUint32(0, out.length);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      out.set(body, 8);
      return out;
    };
    const ftyp = box('ftyp', new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]));

    const mvhdBody = new Uint8Array(version === 1 ? 112 : 100);
    const mv = new DataView(mvhdBody.buffer);
    mv.setUint8(0, version);
    if (version === 1) {
      mv.setBigUint64(4, BigInt(seconds));
      mv.setBigUint64(12, BigInt(seconds));
    } else {
      mv.setUint32(4, seconds);
      mv.setUint32(8, seconds);
    }
    const moov = box('moov', box('mvhd', mvhdBody));

    let mdat;
    if (largeMdat) {
      mdat = new Uint8Array(16 + mdatBytes);
      const v = new DataView(mdat.buffer);
      v.setUint32(0, 1);
      for (let i = 0; i < 4; i++) mdat[4 + i] = 'mdat'.charCodeAt(i);
      v.setBigUint64(8, BigInt(mdat.length));
    } else {
      mdat = box('mdat', new Uint8Array(mdatBytes));
    }

    const parts = moovFirst ? [ftyp, moov, mdat] : [ftyp, mdat, moov];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const p of parts) { out.set(p, offset); offset += p.length; }
    return out;
  }

  const api = { FakeDir, FakeFile, makeExifTiff, makeJpegWithExif, makeMp4 };
  if (typeof module === 'object') module.exports = api;
  else globalThis.FakeFs = api;
})();
