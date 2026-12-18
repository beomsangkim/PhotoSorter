// 실행: node --test tests/core.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

require('../js/config.js');
const dateReader = require('../js/dateReader.js');
const layout = require('../js/layout.js');
const planner = require('../js/planner.js');
const executor = require('../js/executor.js');
const { FakeDir, makeExifTiff, makeJpegWithExif, makeMp4 } = require('./fakeFs.js');

const MAY_12 = { year: 2023, month: 5, day: 12 };

// ---- 날짜 읽기 ---------------------------------------------------------
test('EXIF 촬영일을 읽는다 (리틀/빅 엔디언)', () => {
  assert.deepEqual(dateReader.readExifDateFromBytes(makeJpegWithExif('2023:05:12 14:30:00', true)), MAY_12);
  assert.deepEqual(dateReader.readExifDateFromBytes(makeJpegWithExif('2019:12:31 23:59:59', false)), { year: 2019, month: 12, day: 31 });
});

test('EXIF가 없거나 깨졌으면 null', () => {
  assert.equal(dateReader.readExifDateFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), null);
  assert.equal(dateReader.readExifDateFromBytes(makeJpegWithExif('0000:00:00 00:00:00')), null);
  const broken = makeJpegWithExif('2023:05:12 14:30:00').slice(0, 30);
  assert.equal(dateReader.readExifDateFromBytes(broken), null);
});

test('파일명에서 날짜를 읽는다', () => {
  const cases = {
    'IMG_20230512_143000.jpg': MAY_12,
    'KakaoTalk_20230512_143000123.jpg': MAY_12,
    '20230512143000.jpg': MAY_12,
    'Screenshot_2023-05-12-14-30-00.png': MAY_12,
    '2023.5.12 여행.jpg': MAY_12,
    'PXL_20230512_053000000.jpg': MAY_12,
  };
  for (const [name, expected] of Object.entries(cases)) {
    assert.deepEqual(dateReader.readFilenameDate(name), expected, name);
  }
});

test('날짜가 아닌 숫자는 무시한다', () => {
  for (const name of ['IMG_1234.jpg', 'photo.jpg', '20231345.jpg', 'DSC_202305129999.jpg', '2023-02-30.jpg']) {
    assert.equal(dateReader.readFilenameDate(name), null, name);
  }
});

test('EXIF → 파일명 → 수정일 순서로 시도한다', async () => {
  const mtime = new Date(2020, 0, 2).getTime();
  const exif = new File([makeJpegWithExif('2023:05:12 14:30:00')], 'IMG_20210101.jpg', { lastModified: mtime });
  const byName = new File([new Uint8Array(4)], 'IMG_20210101.jpg', { lastModified: mtime });
  const byTime = new File([new Uint8Array(4)], 'photo.jpg', { lastModified: mtime });

  assert.deepEqual(await dateReader.getPhotoDate(exif), { date: MAY_12, source: 'EXIF' });
  assert.deepEqual(await dateReader.getPhotoDate(byName), { date: { year: 2021, month: 1, day: 1 }, source: '파일명' });
  assert.deepEqual(await dateReader.getPhotoDate(byTime), { date: { year: 2020, month: 1, day: 2 }, source: '수정일' });
});

// ---- 동영상 -----------------------------------------------------------
// 정오(UTC)로 잡으면 어느 시간대에서 돌려도 같은 날짜가 나옵니다.
const NOON_MAY_12 = Date.UTC(2023, 4, 12, 12, 0, 0);
const videoFile = (bytes, name = 'clip.mp4', lastModified) => new File([bytes], name, { lastModified });

test('동영상 촬영 시각을 읽는다 (moov 위치, mvhd 버전, 64비트 크기)', async () => {
  const variants = [
    {},
    { moovFirst: true },
    { version: 1 },
    { largeMdat: true },
    { mdatBytes: 3 * 1024 * 1024 }, // 큰 영상: moov가 뒤에 있어도 앞부분을 다 읽지 않음
  ];
  for (const options of variants) {
    const date = await dateReader.readVideoDate(videoFile(makeMp4(NOON_MAY_12, options)));
    assert.deepEqual(date, MAY_12, JSON.stringify(options));
  }
});

test('동영상 시각이 비어 있으면 파일명, 그다음 수정일로 넘어간다', async () => {
  const mtime = new Date(2020, 0, 2).getTime();
  const empty = makeMp4(0);
  assert.deepEqual(await dateReader.getPhotoDate(videoFile(empty, 'VID_20221225_120000.mp4', mtime)),
    { date: { year: 2022, month: 12, day: 25 }, source: '파일명' });
  assert.deepEqual(await dateReader.getPhotoDate(videoFile(empty, 'clip.mov', mtime)),
    { date: { year: 2020, month: 1, day: 2 }, source: '수정일' });
  assert.deepEqual(await dateReader.getPhotoDate(videoFile(new Uint8Array([1, 2, 3]), 'broken.mp4', mtime)),
    { date: { year: 2020, month: 1, day: 2 }, source: '수정일' });
});

test('동영상은 영상정보를, 사진은 EXIF를 쓴다', async () => {
  assert.deepEqual(await dateReader.getPhotoDate(videoFile(makeMp4(NOON_MAY_12), 'a.MOV')), { date: MAY_12, source: '영상정보' });
  assert.equal(dateReader.isReliable('영상정보'), true);
  assert.equal(dateReader.isReliable('EXIF'), true);
  assert.equal(dateReader.isReliable('파일명'), false);
  assert.equal(dateReader.isReliable(null), false);
});

test('동영상 포함 옵션', async () => {
  const src = new FakeDir('src')
    .addFile('a.jpg', makeJpegWithExif('2023:05:12 10:00:00'))
    .addFile('b.mp4', makeMp4(NOON_MAY_12))
    .addFile('c.avi', new Uint8Array(4), new Date(2021, 6, 4).getTime());
  assert.equal((await planner.scanPhotos(src)).length, 3);
  assert.equal((await planner.scanPhotos(src, { videos: false })).length, 1);

  const dest = new FakeDir('dest');
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'day', format: 'korean' });
  assert.deepEqual(planner.summarize(plan), { EXIF: 1, 영상정보: 1, 수정일: 1 });
  await executor.executePlan(plan, dest, 'copy');
  assert.deepEqual(dest.listFiles(), ['2021년/7월/4일/c.avi', '2023년/5월/12일/a.jpg', '2023년/5월/12일/b.mp4']);
});

// ---- 분류 규칙 ---------------------------------------------------------
test('분류 규칙별 폴더 경로: 한글 (기본)', () => {
  const OCT_1 = { year: 2026, month: 10, day: 1 };
  assert.deepEqual(layout.folderFor(OCT_1, 'year'), ['2026년']);
  assert.deepEqual(layout.folderFor(OCT_1, 'month'), ['2026년', '10월']);
  assert.deepEqual(layout.folderFor(OCT_1, 'day'), ['2026년', '10월', '1일']);
  assert.deepEqual(layout.folderFor(MAY_12, 'day', 'korean'), ['2023년', '5월', '12일']);
  assert.deepEqual(layout.folderFor(null, 'month'), [layout.UNKNOWN_FOLDER]);
});

test('분류 규칙별 폴더 경로: 숫자', () => {
  assert.deepEqual(layout.folderFor(MAY_12, 'year', 'number'), ['2023']);
  assert.deepEqual(layout.folderFor(MAY_12, 'month', 'number'), ['2023', '05']);
  assert.deepEqual(layout.folderFor(MAY_12, 'day', 'number'), ['2023', '05', '12']);
});

test('한글 폴더가 하위 폴더까지 자동으로 만들어진다', async () => {
  const src = new FakeDir('src')
    .addFile('a.jpg', makeJpegWithExif('2026:10:01 10:00:00'))
    .addFile('b.jpg', makeJpegWithExif('2026:10:01 11:00:00'))
    .addFile('c.jpg', makeJpegWithExif('2026:10:15 11:00:00'));
  const dest = new FakeDir('dest').addFile('2026년/10월/1일/old.jpg'); // 이미 있는 폴더는 그대로 사용
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'day', format: 'korean' });
  await executor.executePlan(plan, dest, 'copy');
  assert.deepEqual(dest.listFiles(), ['2026년/10월/15일/c.jpg', '2026년/10월/1일/a.jpg', '2026년/10월/1일/b.jpg', '2026년/10월/1일/old.jpg']);
});

// ---- 계획 + 실행 -------------------------------------------------------
function sampleSource() {
  return new FakeDir('src')
    .addFile('a.jpg', makeJpegWithExif('2023:05:12 10:00:00'))
    .addFile('sub/IMG_20221225_090000.JPG')
    .addFile('sub/notes.txt')
    .addFile('b.png', new Uint8Array(4), new Date(2021, 6, 4).getTime());
}

test('사진만 찾고 하위 폴더 옵션을 따른다', async () => {
  const src = sampleSource();
  assert.equal((await planner.scanPhotos(src)).length, 3);
  assert.equal((await planner.scanPhotos(src, { recursive: false })).length, 2);
});

test('원본 안에 있는 대상 폴더는 다시 읽지 않는다', async () => {
  const src = sampleSource();
  const dest = await src.getDirectoryHandle('sorted', { create: true });
  dest.addFile('2020/old.jpg');
  assert.equal((await planner.scanPhotos(src, { skipDir: dest })).length, 3);
});

test('복사: 원본은 남고 년/월 폴더에 들어간다', async () => {
  const src = sampleSource();
  const dest = new FakeDir('dest');
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'number' });
  assert.deepEqual(planner.summarize(plan), { EXIF: 1, 파일명: 1, 수정일: 1 });

  const { errors } = await executor.executePlan(plan, dest, 'copy');
  assert.deepEqual(errors, []);
  assert.deepEqual(dest.listFiles(), ['2021/07/b.png', '2022/12/IMG_20221225_090000.JPG', '2023/05/a.jpg']);
  assert.equal(src.listFiles().length, 4);
});

test('이동: 원본에서 사라진다', async () => {
  const src = sampleSource();
  const dest = new FakeDir('dest');
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'year', format: 'number' });
  await executor.executePlan(plan, dest, 'move');
  assert.deepEqual(dest.listFiles(), ['2021/b.png', '2022/IMG_20221225_090000.JPG', '2023/a.jpg']);
  assert.deepEqual(src.listFiles(), ['sub/notes.txt']);
});

test('이름이 겹치면 덮어쓰지 않고 (1), (2)를 붙인다', async () => {
  const dest = new FakeDir('dest').addFile('2023/05/a.jpg', new Uint8Array([9]));
  const src = new FakeDir('src')
    .addFile('a.jpg', makeJpegWithExif('2023:05:12 10:00:00'))
    .addFile('x/a.jpg', makeJpegWithExif('2023:05:20 10:00:00'));
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'number' });
  await executor.executePlan(plan, dest, 'copy');
  assert.deepEqual(dest.listFiles(), ['2023/05/a (1).jpg', '2023/05/a (2).jpg', '2023/05/a.jpg']);
  assert.deepEqual([...(await dest.getDirectoryHandle('2023').then(d => d.getDirectoryHandle('05')).then(d => d.getFileHandle('a.jpg'))).bytes], [9]);
});

test('되돌리기: 복사는 지우고, 이동은 원래 자리로 돌린다', async () => {
  for (const mode of ['copy', 'move']) {
    const src = sampleSource();
    const before = src.listFiles();
    const dest = new FakeDir('dest');
    const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'day', format: 'number' });
    const { log } = await executor.executePlan(plan, dest, mode);
    const { errors } = await executor.undo(log);
    assert.deepEqual(errors, [], mode);
    assert.deepEqual(src.listFiles(), before, mode);
    assert.deepEqual(dest.listFiles(), [], mode);
  }
});

// ---- 같은 폴더 안에서 정리 ---------------------------------------------
function sortedFolder() {
  return new FakeDir('사진')
    .addFile('새사진.jpg', makeJpegWithExif('2026:10:01 10:00:00'))
    .addFile('2026년/10월/기존.jpg', makeJpegWithExif('2026:10:05 10:00:00'))
    .addFile('2026/10/옛날형식.jpg', makeJpegWithExif('2026:10:07 10:00:00'));
}

test('같은 폴더: 이미 맞는 자리의 파일은 그대로 두고, 나머지만 옮긴다', async () => {
  const dir = sortedFolder();
  const plan = await planner.buildPlan(await planner.scanPhotos(dir, { skipDir: dir }), { layout: 'month', format: 'korean', inPlace: true });
  assert.deepEqual(plan.filter((p) => p.stay).map((p) => p.name), ['기존.jpg']);

  const { log, errors, stayed } = await executor.executePlan(plan, dir, 'move');
  assert.deepEqual(errors, []);
  assert.equal(stayed, 1);
  assert.equal(log.length, 2);
  assert.deepEqual(dir.listFiles(), ['2026년/10월/기존.jpg', '2026년/10월/새사진.jpg', '2026년/10월/옛날형식.jpg']);

  // 빈 폴더는 지우지 않고 찾아서 알려주기만 한다
  assert.deepEqual(await planner.findEmptyDirs(dir), ['2026', '2026/10']);
  assert.ok(dir.entries.has('2026'));
});

test('같은 폴더: 년/월 → 년/월/일로 다시 나누고 되돌릴 수 있다', async () => {
  const dir = sortedFolder();
  const before = dir.listFiles();
  const plan = await planner.buildPlan(await planner.scanPhotos(dir), { layout: 'day', format: 'korean', inPlace: true });
  const { log } = await executor.executePlan(plan, dir, 'move');
  assert.deepEqual(dir.listFiles(), ['2026년/10월/1일/새사진.jpg', '2026년/10월/5일/기존.jpg', '2026년/10월/7일/옛날형식.jpg']);
  await executor.undo(log);
  assert.deepEqual(dir.listFiles(), before);
});

test('빈 폴더 찾기: 파일이 있는 폴더는 비어 있지 않다', async () => {
  const dir = new FakeDir('d').addFile('a/b/x.jpg');
  await dir.getDirectoryHandle('a', { create: true }).then((a) => a.getDirectoryHandle('빈', { create: true }));
  await dir.getDirectoryHandle('c', { create: true });
  assert.deepEqual(await planner.findEmptyDirs(dir), ['a/빈', 'c']);
});

test('동시에 처리해도 같은 이름 파일을 덮어쓰지 않는다', async () => {
  const src = new FakeDir('src');
  // 이름만 같고 내용은 다른 사진 20장 (날짜가 모두 다름)
  for (let i = 0; i < 20; i++) src.addFile(`d${i}/a.jpg`, makeJpegWithExif(`2023:05:${String(i + 1).padStart(2, '0')} 10:00:00`));
  const dest = new FakeDir('dest');
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'korean' });
  const { errors, log } = await executor.executePlan(plan, dest, 'copy');
  assert.deepEqual(errors, []);
  assert.equal(log.length, 20);
  assert.equal(new Set(log.map((l) => l.destName)).size, 20);
  assert.equal(dest.listFiles().length, 20);
});

// ---- 코드 리뷰에서 나온 버그 재현 -----------------------------------------
test('저장할 폴더가 가져올 폴더의 상위 폴더여도 제자리 파일을 복제하지 않는다', async () => {
  const library = new FakeDir('사진').addFile('2026년/a.jpg', makeJpegWithExif('2026:10:01 10:00:00'));
  const src = await library.getDirectoryHandle('2026년');
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'year', format: 'korean' });
  for (const mode of ['copy', 'move']) {
    const { stayed, log } = await executor.executePlan(plan, library, mode);
    assert.equal(stayed, 1, mode);
    assert.equal(log.length, 0, mode);
    assert.deepEqual(library.listFiles(), ['2026년/a.jpg'], mode);
  }
});

test('숨김 파일과 숨김 폴더는 건너뛴다', async () => {
  const src = new FakeDir('card')
    .addFile('IMG_0001.JPG', makeJpegWithExif('2026:10:01 10:00:00'))
    .addFile('._IMG_0001.JPG')
    .addFile('.Trashes/501/old.jpg');
  assert.deepEqual((await planner.scanPhotos(src)).map((p) => p.handle.name), ['IMG_0001.JPG']);
});

test('못 읽는 파일 하나 때문에 전체가 멈추지 않는다', async () => {
  const src = new FakeDir('src').addFile('ok.jpg', makeJpegWithExif('2026:10:01 10:00:00')).addFile('cloud.jpg');
  src.entries.get('cloud.jpg').getFile = async () => { const e = new Error('클라우드에만 있음'); e.name = 'NotReadableError'; throw e; };
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'korean' });
  assert.equal(plan.find((p) => p.name === 'cloud.jpg').error, '클라우드에만 있음');
  assert.deepEqual(planner.summarize(plan), { EXIF: 1 });
  const dest = new FakeDir('dest');
  const { log, errors } = await executor.executePlan(plan, dest, 'copy');
  assert.equal(log.length, 1);
  assert.equal(errors.length, 1);
  assert.deepEqual(dest.listFiles(), ['2026년/10월/ok.jpg']);
});

test('쓰다가 실패하면 빈 파일을 남기지 않는다', async () => {
  const src = new FakeDir('src').addFile('a.jpg', makeJpegWithExif('2026:10:01 10:00:00'));
  const dest = new FakeDir('dest');
  const realGet = FakeDir.prototype.getFileHandle;
  const broken = async function (name, opts) {
    const h = await realGet.call(this, name, opts);
    if (opts && opts.create) h.createWritable = async () => { throw new Error('디스크 가득 참'); };
    return h;
  };
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'korean' });
  FakeDir.prototype.getFileHandle = broken;
  try {
    const { errors } = await executor.executePlan(plan, dest, 'copy');
    assert.equal(errors.length, 1);
  } finally {
    FakeDir.prototype.getFileHandle = realGet;
  }
  assert.deepEqual(dest.listFiles(), []);
});

test('이동 중 원본을 못 지우면 복사로 기록해서 되돌리기가 복사본을 지운다', async () => {
  const src = new FakeDir('src').addFile('a.jpg', makeJpegWithExif('2026:10:01 10:00:00'));
  src.removeEntry = async () => { throw new Error('잠긴 파일'); };
  const dest = new FakeDir('dest');
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'korean' });
  const { log, errors } = await executor.executePlan(plan, dest, 'move');
  assert.equal(errors[0].message, '원본을 지우지 못해서 복사만 했어요.');
  assert.equal(log[0].mode, 'copy');
  await executor.undo(log);
  assert.deepEqual(dest.listFiles(), []);
  assert.deepEqual(src.listFiles(), ['a.jpg']);
});

test('HEIC는 EXIF가 파일 뒤쪽에 있어도 찾는다', async () => {
  const exif = makeJpegWithExif('2023:05:12 10:00:00').slice(4, -2); // "Exif\0\0" + TIFF 부분
  const bytes = new Uint8Array(600 * 1024 + exif.length);
  bytes.set(exif, 600 * 1024);
  const date = await dateReader.getPhotoDate(new File([bytes], 'IMG_0001.HEIC', { lastModified: Date.now() }));
  assert.deepEqual(date, { date: MAY_12, source: 'EXIF' });
});

// ---- 중복 건너뛰기 ------------------------------------------------------
test('저장할 곳에 같은 파일이 이미 있으면 건너뛴다', async () => {
  const photo = makeJpegWithExif('2023:05:12 10:00:00');
  const dest = new FakeDir('dest').addFile('2023/05/a.jpg', photo);
  const src = new FakeDir('src').addFile('a.jpg', photo);
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'number' });
  const { log, skipped } = await executor.executePlan(plan, dest, 'copy');
  assert.equal(skipped, 1);
  assert.equal(log.length, 0);
  assert.deepEqual(dest.listFiles(), ['2023/05/a.jpg']);
});

test('이름과 크기가 같아도 내용이 다르면 (1)을 붙여 저장한다', async () => {
  const dest = new FakeDir('dest').addFile('2023/05/a.jpg', makeJpegWithExif('2023:05:20 10:00:00'));
  const src = new FakeDir('src').addFile('a.jpg', makeJpegWithExif('2023:05:12 10:00:00'));
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'number' });
  const { skipped } = await executor.executePlan(plan, dest, 'copy');
  assert.equal(skipped, 0);
  assert.deepEqual(dest.listFiles(), ['2023/05/a (1).jpg', '2023/05/a.jpg']);
});

test('가져올 폴더 안에 같은 파일이 두 개면 하나만 저장한다', async () => {
  const photo = makeJpegWithExif('2023:05:12 10:00:00');
  const src = new FakeDir('src').addFile('a.jpg', photo).addFile('x/a.jpg', photo).addFile('y/a.jpg', photo);
  const dest = new FakeDir('dest');
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'number' });
  const { skipped } = await executor.executePlan(plan, dest, 'copy');
  assert.equal(skipped, 2);
  assert.deepEqual(dest.listFiles(), ['2023/05/a.jpg']);
});

test('이동할 때 중복인 파일은 원본을 그대로 둔다', async () => {
  const photo = makeJpegWithExif('2023:05:12 10:00:00');
  const dest = new FakeDir('dest').addFile('2023/05/a.jpg', photo);
  const src = new FakeDir('src').addFile('a.jpg', photo);
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'number' });
  const { skipped } = await executor.executePlan(plan, dest, 'move');
  assert.equal(skipped, 1);
  assert.deepEqual(src.listFiles(), ['a.jpg']);
  assert.deepEqual(dest.listFiles(), ['2023/05/a.jpg']);
});

test('큰 파일은 끝부분이 다르면 다른 파일로 본다', async () => {
  const head = makeJpegWithExif('2023:05:12 10:00:00');
  const big = (last) => { const b = new Uint8Array(300 * 1024); b.set(head); b[b.length - 1] = last; return b; };
  const dest = new FakeDir('dest').addFile('2023/05/a.jpg', big(1));
  const src = new FakeDir('src').addFile('a.jpg', big(2));
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'number' });
  const { skipped } = await executor.executePlan(plan, dest, 'copy');
  assert.equal(skipped, 0);
  assert.deepEqual(dest.listFiles(), ['2023/05/a (1).jpg', '2023/05/a.jpg']);
});

// ---- 기존 폴더 이름 맞추기 ----------------------------------------------
test('기존 폴더 이름 맞추기: 같은 숫자로 시작하는 폴더를 쓴다', () => {
  const m = layout.matchFolder;
  assert.equal(m('1일', ['1일 소풍', '2일']), '1일 소풍');
  assert.equal(m('1일', ['01일']), '01일');
  assert.equal(m('10월', ['1월', '10월(가을)', '11월']), '10월(가을)');
  assert.equal(m('05', ['5 여행']), '5 여행');
  assert.equal(m('2026년', ['2026 여름']), '2026 여름');
});

test('기존 폴더 이름 맞추기: 애매하면 새 이름을 쓴다', () => {
  const m = layout.matchFolder;
  assert.equal(m('1일', ['1일', '1일 소풍']), '1일', '정확히 같은 이름이 먼저');
  assert.equal(m('1일', ['1일 소풍', '01일 생일']), '1일', '후보가 둘이면 새로 만듦');
  assert.equal(m('1일', ['11일', '10일', '21일']), '1일', '다른 숫자');
  assert.equal(m('2026년', ['2026-10-01 여행', '2026.10']), '2026년', '날짜처럼 이어지는 이름은 아님');
  assert.equal(m('날짜없음', ['날짜없음 2']), '날짜없음', '숫자가 아닌 이름은 정확히 같을 때만');
  assert.equal(m('1일', []), '1일');
});

test('미리보기에서 저장할 폴더의 기존 폴더 이름을 쓴다', async () => {
  const dest = new FakeDir('dest').addFile('2023년/5월/12일 소풍/old.jpg').addFile('2023년/5월/20일/old.jpg');
  const src = new FakeDir('src')
    .addFile('a.jpg', makeJpegWithExif('2023:05:12 10:00:00'))
    .addFile('b.jpg', makeJpegWithExif('2023:05:20 10:00:00'))
    .addFile('c.jpg', makeJpegWithExif('2023:06:01 10:00:00'));
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'day', format: 'korean', dest });
  const where = Object.fromEntries(plan.map((p) => [p.name, p.folders.join('/')]));
  assert.deepEqual(where, { 'a.jpg': '2023년/5월/12일 소풍', 'b.jpg': '2023년/5월/20일', 'c.jpg': '2023년/6월/1일' });
  await executor.executePlan(plan, dest, 'copy');
  assert.ok(dest.listFiles().includes('2023년/5월/12일 소풍/a.jpg'), dest.listFiles().join('\n'));
});

test('제자리 정리: 이름 붙인 폴더에 있는 사진은 그대로 둔다', async () => {
  const dir = new FakeDir('photos')
    .addFile('2023년/5월/12일 소풍/a.jpg', makeJpegWithExif('2023:05:12 10:00:00'))
    .addFile('new.jpg', makeJpegWithExif('2023:05:12 11:00:00'));
  const plan = await planner.buildPlan(await planner.scanPhotos(dir), { layout: 'day', format: 'korean', inPlace: true, dest: dir });
  const byName = Object.fromEntries(plan.map((p) => [p.name, p]));
  assert.equal(byName['a.jpg'].stay, true);
  assert.deepEqual(byName['new.jpg'].folders, ['2023년', '5월', '12일 소풍']);
});

// ---- 멈추기 --------------------------------------------------------------
test('멈추면 남은 파일은 건드리지 않고, 한 것만 기록한다', async () => {
  const src = new FakeDir('src');
  for (let i = 0; i < 40; i++) src.addFile(`IMG_${i}.jpg`, makeJpegWithExif(`2023:05:${String(i % 28 + 1).padStart(2, '0')} 10:00:00`));
  const dest = new FakeDir('dest');
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'korean' });
  const stop = new AbortController();
  const result = await executor.executePlan(plan, dest, 'copy', (done) => { if (done === 5) stop.abort(); }, stop.signal);
  assert.equal(result.cancelled, true);
  assert.ok(result.log.length >= 5 && result.log.length < 40, String(result.log.length));
  assert.equal(dest.listFiles().length, result.log.length);
  await executor.undo(result.log);
  assert.deepEqual(dest.listFiles(), []);
});

test('미리보기도 멈출 수 있다', async () => {
  const src = new FakeDir('src');
  for (let i = 0; i < 40; i++) src.addFile(`IMG_${i}.jpg`, makeJpegWithExif('2023:05:12 10:00:00'));
  const stop = new AbortController();
  stop.abort();
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'korean' }, undefined, stop.signal);
  assert.ok(plan === null, "멈췄으면 계획 없음");
});

// ---- 외부 리뷰에서 확인한 버그 ------------------------------------------
test('쓰는 도중 실패해도 빈 파일을 남기지 않는다 (쓰기를 취소하고 지움)', async () => {
  const src = new FakeDir('src').addFile('a.jpg', makeJpegWithExif('2026:10:01 10:00:00'));
  const dest = new FakeDir('dest');
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'korean' });
  const realGet = FakeDir.prototype.getFileHandle;
  FakeDir.prototype.getFileHandle = async function (name, opts) {
    const h = await realGet.call(this, name, opts);
    if (opts && opts.create) {
      const realCreate = h.createWritable;
      h.createWritable = async function () {
        const w = await realCreate.call(this);
        w.write = async () => { throw new Error('디스크 가득 참'); };
        return w;
      };
    }
    return h;
  };
  try {
    const { errors } = await executor.executePlan(plan, dest, 'copy');
    assert.equal(errors.length, 1);
  } finally {
    FakeDir.prototype.getFileHandle = realGet;
  }
  assert.deepEqual(dest.listFiles(), []);
});

test('되돌리기 확인 문구는 이동과 복사가 섞여도 맞게 말한다', () => {
  const q = executor.undoQuestion;
  const log = (modes) => modes.map((mode) => ({ mode }));
  assert.equal(q(log(['move', 'move'])), '방금 옮긴 2개를 원래 자리로 돌려놓을까요?');
  assert.equal(q(log(['copy'])), '방금 복사한 1개를 지울까요? 원본은 그대로 있어요.');
  assert.equal(q(log(['copy', 'move', 'move'])), '방금 옮긴 2개는 원래 자리로 돌려놓고, 복사만 된 1개는 지울까요? 원본은 그대로 있어요.');
});

test('같은 이름이 셋 이상이어도 내용이 같은 파일은 하나만 저장한다', async () => {
  const A = makeJpegWithExif('2023:05:12 10:00:00');
  const B = makeJpegWithExif('2023:05:13 10:00:00');
  const src = new FakeDir('src').addFile('a/IMG_1.jpg', A).addFile('b/IMG_1.jpg', B).addFile('c/IMG_1.jpg', B);
  const dest = new FakeDir('dest');
  const plan = await planner.buildPlan(await planner.scanPhotos(src), { layout: 'month', format: 'korean' });
  const { skipped } = await executor.executePlan(plan, dest, 'copy');
  assert.equal(skipped, 1);
  assert.equal(dest.listFiles().length, 2);
});

test('이름만 같은 다른 사진을 다시 정리해도 (2)가 생기지 않는다', async () => {
  const A = makeJpegWithExif('2023:05:12 10:00:00');
  const B = makeJpegWithExif('2023:05:13 10:00:00');
  const src = new FakeDir('src').addFile('a/IMG_1.jpg', A).addFile('b/IMG_1.jpg', B);
  const dest = new FakeDir('dest');
  const opt = { layout: 'month', format: 'korean' };
  await executor.executePlan(await planner.buildPlan(await planner.scanPhotos(src), opt), dest, 'copy');
  const { skipped, log } = await executor.executePlan(await planner.buildPlan(await planner.scanPhotos(src), opt), dest, 'copy');
  assert.equal(skipped, 2);
  assert.equal(log.length, 0);
  assert.deepEqual(dest.listFiles(), ['2023년/5월/IMG_1 (1).jpg', '2023년/5월/IMG_1.jpg']);
});

test('파일명 날짜: 시분초 뒤에 밀리초가 붙어도 읽는다', () => {
  assert.deepEqual(dateReader.readFilenameDate('20230512143000123.jpg'), MAY_12);
  assert.deepEqual(dateReader.readFilenameDate('IMG_20230512143000.jpg'), MAY_12);
  assert.equal(dateReader.readFilenameDate('2023051214300012345.jpg'), null, '숫자가 너무 길면 날짜로 보지 않음');
});

// ---- RAW 파일 ------------------------------------------------------------
test('RAW 파일도 정리 대상이다', () => {
  for (const ext of ['dng', 'cr2', 'cr3', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'pef', 'srw', 'raf', 'orf', 'rw2', 'rwl', '3fr', 'erf', 'kdc', 'dcr']) {
    assert.equal(dateReader.mediaKind('a.' + ext.toUpperCase()), 'photo', ext);
  }
});

test('RAW 파일에서 찍은 날짜를 읽는다', async () => {
  const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
  const box = (type, ...parts) => {
    const body = parts.flatMap((p) => [...p]);
    const size = 8 + body.length;
    return [size >>> 24, (size >> 16) & 255, (size >> 8) & 255, size & 255, ...ascii(type), ...body];
  };
  const tiff = makeExifTiff('2023:05:12 10:00:00');
  const withMagic = (b2, b3) => { const t = tiff.slice(); t[2] = b2; t[3] = b3; return t; };
  const raf = new Uint8Array(0x200 + 200);
  raf.set(ascii('FUJIFILMCCD-RAW 0201FF383501'));
  raf.set(makeJpegWithExif('2023:05:12 10:00:00'), 0x200);
  const cr3 = new Uint8Array([
    ...box('ftyp', ascii('crx '), [0, 0, 0, 1], ascii('crx isom')),
    ...box('moov', box('uuid', new Uint8Array(16), box('CMT1', makeExifTiff('2020:01:01 00:00:00', true).slice(0, 8)),
      box('CMT2', makeExifTiff('2023:05:12 10:00:00', true, true)))),
  ]);
  const files = {
    'a.nef': tiff, 'a.cr2': tiff, 'a.arw': makeExifTiff('2023:05:12 10:00:00', false),
    'a.orf': withMagic(0x52, 0x4f), 'a.rw2': withMagic(0x55, 0x00), 'a.raf': raf, 'a.cr3': cr3,
  };
  for (const [name, bytes] of Object.entries(files)) {
    const { date, source } = await dateReader.getPhotoDate(new File([bytes], name));
    assert.deepEqual({ date, source }, { date: MAY_12, source: 'EXIF' }, name);
  }
});
