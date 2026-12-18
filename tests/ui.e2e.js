// 화면 테스트: 빌드된 단일 HTML을 file:// 로 열고, 폴더 선택 창 대신 가짜 폴더를 넣어
// 미리보기 → 정리 → 되돌리기를 실제로 클릭해 봅니다.
// 실행: node photo_sorter/build.js && node photo_sorter/tests/ui.e2e.js [스크린샷 폴더]
const path = require('path');
const assert = require('assert/strict');
const { chromium } = require('playwright');

const html = 'file://' + path.join(__dirname, '..', 'dist', 'photo_sorter.html');
const shotDir = process.argv[2];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 760, height: 900 }, deviceScaleFactor: shotDir ? 2 : 1 });
  page.on('pageerror', (e) => { throw e; });
  page.on('dialog', (d) => d.accept());

  await page.addInitScript({ path: path.join(__dirname, 'fakeFs.js') });
  await page.addInitScript(() => {
    const { FakeDir, makeJpegWithExif } = globalThis.FakeFs;
    const src = new FakeDir('사진_정리전')
      .addFile('IMG_0001.jpg', makeJpegWithExif('2023:05:12 10:00:00'))
      .addFile('IMG_0002.jpg', makeJpegWithExif('2023:05:20 18:30:00'))
      .addFile('여행/DSC_1234.jpg', makeJpegWithExif('2022:08:03 09:00:00'))
      .addFile('여행/KakaoTalk_20221225_120000.jpg')
      .addFile('screenshot.png', new Uint8Array(4), new Date(2021, 0, 15).getTime())
      .addFile('메모.txt');
    const dest = new FakeDir('사진_정리후');
    globalThis.__fs = { src, dest };
    const queue = [src, dest];
    window.showDirectoryPicker = async () => queue.shift();
  });

  await page.goto(html);
  const status = () => page.textContent('#status');

  await page.click('#pickSrc');
  await page.click('#pickDest');
  await page.click('#preview');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('미리보기 완료'));
  assert.equal(await page.locator('.row').count(), 5);
  assert.match(await page.textContent('#summary'), /사진 5장.*EXIF 3.*파일명 1.*수정일 1/);
  if (shotDir) await page.screenshot({ path: path.join(shotDir, 'preview.png'), fullPage: true });

  await page.click('#run');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('완료!'));
  assert.match(await status(), /5장 복사/);
  const files = await page.evaluate(() => globalThis.__fs.dest.listFiles());
  assert.deepEqual(files, [
    '2021/01/screenshot.png',
    '2022/08/DSC_1234.jpg',
    '2022/12/KakaoTalk_20221225_120000.jpg',
    '2023/05/IMG_0001.jpg',
    '2023/05/IMG_0002.jpg',
  ]);
  if (shotDir) await page.screenshot({ path: path.join(shotDir, 'done.png'), fullPage: true });

  await page.click('#undo');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('되돌리기 완료'));
  assert.deepEqual(await page.evaluate(() => globalThis.__fs.dest.listFiles()), []);

  await browser.close();
  console.log('UI 테스트 통과');
})().catch((e) => { console.error(e); process.exit(1); });
