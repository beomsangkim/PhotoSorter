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
    const { FakeDir, makeJpegWithExif, makeMp4 } = globalThis.FakeFs;
    const src = new FakeDir('사진_정리전')
      .addFile('IMG_0001.jpg', makeJpegWithExif('2023:05:12 10:00:00'))
      .addFile('IMG_0002.jpg', makeJpegWithExif('2023:05:20 18:30:00'))
      .addFile('여행/DSC_1234.jpg', makeJpegWithExif('2022:08:03 09:00:00'))
      .addFile('여행/KakaoTalk_20221225_120000.jpg')
      .addFile('screenshot.png', new Uint8Array(4), new Date(2021, 0, 15).getTime())
      .addFile('동영상/clip.mp4', makeMp4(Date.UTC(2023, 4, 12, 12, 0)))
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
  assert.equal(await page.locator('.row').count(), 6);
  assert.match(await page.textContent('#summary'), /사진 5장.*동영상 1개.*EXIF 3.*영상정보 1.*파일명 1.*수정일 1/);
  if (shotDir) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(shotDir, 'preview.png'), fullPage: true }); }

  await page.click('#run');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('완료!'));
  assert.match(await status(), /6개 복사/);
  const files = await page.evaluate(() => globalThis.__fs.dest.listFiles());
  assert.deepEqual(files, [
    '2021년/1월/screenshot.png',
    '2022년/12월/KakaoTalk_20221225_120000.jpg',
    '2022년/8월/DSC_1234.jpg',
    '2023년/5월/IMG_0001.jpg',
    '2023년/5월/IMG_0002.jpg',
    '2023년/5월/clip.mp4',
  ]);
  if (shotDir) await page.screenshot({ path: path.join(shotDir, 'done.png'), fullPage: true });

  await page.click('#undo');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('되돌리기 완료'));
  assert.deepEqual(await page.evaluate(() => globalThis.__fs.dest.listFiles()), []);

  // 년/월/일로 다시 정리하면 일 폴더까지 만들어진다
  await page.check('input[name="layout"][value="day"]');
  await page.check('input[name="mode"][value="move"]');
  await page.check('input[name="mode"][value="copy"]');
  await page.click('#run');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('완료!'));
  const dayFiles = await page.evaluate(() => globalThis.__fs.dest.listFiles());
  assert.ok(dayFiles.includes('2023년/5월/12일/IMG_0001.jpg'), dayFiles.join('\n'));
  assert.ok(dayFiles.includes('2023년/5월/20일/IMG_0002.jpg'), dayFiles.join('\n'));
  assert.ok(dayFiles.includes('2023년/5월/12일/clip.mp4'), dayFiles.join('\n'));
  if (shotDir) await page.screenshot({ path: path.join(shotDir, 'day.png'), fullPage: true });

  // 다시 열면 분류 단위/이름 형식은 기억하고, 방식은 항상 '복사'로 시작한다
  await page.check('input[name="mode"][value="move"]');
  await page.uncheck('#videos');
  await page.reload();
  assert.equal(await page.isChecked('#videos'), false);
  assert.equal(await page.isChecked('input[name="layout"][value="day"]'), true);
  assert.equal(await page.isChecked('input[name="format"][value="korean"]'), true);
  assert.equal(await page.isChecked('input[name="mode"][value="copy"]'), true);

  await browser.close();
  console.log('UI 테스트 통과');
})().catch((e) => { console.error(e); process.exit(1); });
