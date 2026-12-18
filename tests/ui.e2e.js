// 화면 테스트: 빌드된 단일 HTML을 file:// 로 열고, 폴더 선택 창 대신 가짜 폴더를 넣어
// 미리보기 → 정리 → 되돌리기를 실제로 클릭해 봅니다.
// 실행: node build.js && node tests/ui.e2e.js [스크린샷 폴더]
const path = require('path');
const fs = require('fs');
const http = require('http');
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
  const waitStatus = (text) => page.waitForFunction((t) => document.querySelector('#status').textContent.includes(t), text);

  await page.click('#pickSrc');
  await page.click('#pickDest');
  await page.click('#preview');
  await waitStatus('이렇게 정리돼요');
  assert.equal(await page.locator('.row').count(), 6);
  assert.match(await page.textContent('#summary'), /사진 5장.*동영상 1개.*찍은 날짜 4.*파일 이름 1.*수정한 날짜 1/);
  if (shotDir) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(shotDir, 'preview.png'), fullPage: true }); }

  await page.click('#run');
  await waitStatus('복사했어요');
  assert.equal(await status(), '6개 복사했어요.');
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
  await waitStatus('되돌렸어요');
  assert.deepEqual(await page.evaluate(() => globalThis.__fs.dest.listFiles()), []);

  // 년/월/일로 다시 정리하면 일 폴더까지 만들어진다
  await page.check('input[name="layout"][value="day"]');
  await page.check('input[name="mode"][value="move"]');
  await page.check('input[name="mode"][value="copy"]');
  await page.click('#run');
  await waitStatus('복사했어요');
  const dayFiles = await page.evaluate(() => globalThis.__fs.dest.listFiles());
  assert.ok(dayFiles.includes('2023년/5월/12일/IMG_0001.jpg'), dayFiles.join('\n'));
  assert.ok(dayFiles.includes('2023년/5월/20일/IMG_0002.jpg'), dayFiles.join('\n'));
  assert.ok(dayFiles.includes('2023년/5월/12일/clip.mp4'), dayFiles.join('\n'));
  if (shotDir) await page.screenshot({ path: path.join(shotDir, 'day.png'), fullPage: true });

  // 한 번 더 정리하면 같은 파일은 건너뛰고 (1) 파일을 만들지 않는다
  await page.click('#run');
  await waitStatus('건너뛰었어요');
  assert.equal(await status(), '새로 정리할 파일이 없어요. 6개는 같은 파일이 이미 있어서 건너뛰었어요.');
  assert.deepEqual(await page.evaluate(() => globalThis.__fs.dest.listFiles()), dayFiles);

  // 다시 열면 분류 단위/이름 형식은 기억하고, 방식은 항상 '복사'로 시작한다
  await page.check('input[name="mode"][value="move"]');
  await page.uncheck('#videos');
  // 저장 직후 바로 새로고침하면 브라우저가 저장을 마치기 전에 다시 열릴 때가 있어서 잠깐 기다림
  await page.waitForTimeout(300);
  await page.reload();
  assert.equal(await page.isChecked('#videos'), false);
  assert.equal(await page.isChecked('input[name="layout"][value="day"]'), true);
  assert.equal(await page.isChecked('input[name="format"][value="korean"]'), true);
  assert.equal(await page.isChecked('input[name="mode"][value="copy"]'), true);
  await page.close();

  await testSameFolder(browser);
  await testCancel(browser);
  await testFolderMemory(browser);
  await testAccessibility(browser);
  await browser.close();
  console.log('UI 테스트 통과');
})().catch((e) => { console.error(e); process.exit(1); });

// 가져올 폴더와 저장할 폴더가 같으면: 이동만 되고, 제자리 파일은 그대로, 빈 폴더는 남겨두고 알려준다
async function testSameFolder(browser) {
  const page = await browser.newPage({ viewport: { width: 760, height: 900 }, deviceScaleFactor: shotDir ? 2 : 1 });
  page.on('pageerror', (e) => { throw e; });
  page.on('dialog', (d) => d.accept());
  await page.addInitScript({ path: path.join(__dirname, 'fakeFs.js') });
  await page.addInitScript(() => {
    localStorage.clear();
    const { FakeDir, makeJpegWithExif } = globalThis.FakeFs;
    const dir = new FakeDir('사진')
      .addFile('새사진.jpg', makeJpegWithExif('2026:10:01 10:00:00'))
      .addFile('2026년/10월/기존.jpg', makeJpegWithExif('2026:10:05 10:00:00'))
      .addFile('2026/10/옛날형식.jpg', makeJpegWithExif('2026:10:07 10:00:00'));
    globalThis.__dir = dir;
    window.showDirectoryPicker = async () => dir;
  });
  await page.goto(html);
  const waitStatus = (text) => page.waitForFunction((t) => document.querySelector('#status').textContent.includes(t), text);

  await page.click('#pickSrc');
  await page.click('#pickDest');
  await waitStatus('같은 폴더 안에서');
  assert.equal(await page.isDisabled('input[name="mode"][value="copy"]'), true);
  assert.equal(await page.isChecked('input[name="mode"][value="move"]'), true);
  assert.equal(await page.isVisible('#modeHint'), true);

  await page.click('#preview');
  await waitStatus('이렇게 정리돼요');
  assert.match(await page.textContent('#summary'), /이미 제자리 1/);
  assert.equal(await page.locator('.row.stay').count(), 1);

  await page.click('#run');
  await waitStatus('옮겼어요');
  assert.equal(await page.textContent('#status'), '2개 옮겼어요. 1개는 이미 제자리라 그대로 뒀어요. 빈 폴더 2개가 남아 있어요.');
  assert.deepEqual(await page.evaluate(() => globalThis.__dir.listFiles()),
    ['2026년/10월/기존.jpg', '2026년/10월/새사진.jpg', '2026년/10월/옛날형식.jpg']);
  assert.equal(await page.evaluate(() => globalThis.__dir.entries.has('2026')), true); // 빈 폴더는 지우지 않음
  assert.match(await page.textContent('#results'), /2026\/10\/.*빈 폴더/);
  if (shotDir) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(shotDir, 'same.png'), fullPage: true }); }
  await page.close();
}

// 접근성과 좁은 화면: 낭독기에 필요한 역할/이름이 있고, 320px에서도 가로 스크롤이 없다
async function testAccessibility(browser) {
  const page = await browser.newPage({ viewport: { width: 320, height: 800 } });
  page.on('pageerror', (e) => { throw e; });
  await page.goto(html);
  const has = async (role, name) => assert.equal(await page.getByRole(role, name ? { name, exact: true } : {}).count(), 1, `${role} ${name || ''}`);
  await has('status');
  await has('progressbar', '진행률');
  await has('radiogroup', '나누기');
  await has('radiogroup', '폴더 이름');
  await has('radiogroup', '방식');
  await has('group', '범위');
  await has('button', '가져올 폴더 고르기');
  await has('button', '저장할 폴더 고르기');
  await has('list', '결과 목록');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, '320px 가로 스크롤');
  await page.close();
}

// 멈추기: 정리하는 중에만 버튼이 보이고, 누르면 남은 파일은 그대로 두고 멈춘다. 한 것은 되돌릴 수 있다.
async function testCancel(browser) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => { throw e; });
  page.on('dialog', (d) => d.accept());
  await page.addInitScript({ path: path.join(__dirname, 'fakeFs.js') });
  await page.addInitScript(() => {
    const { FakeDir, makeJpegWithExif } = globalThis.FakeFs;
    const src = new FakeDir('src');
    for (let i = 0; i < 200; i++) src.addFile(`IMG_${i}.jpg`, makeJpegWithExif('2023:05:12 10:00:00'));
    // 파일 읽기를 느리게 해서 멈추기 버튼을 누를 틈을 만듦
    const proto = Object.getPrototypeOf(src.entries.get('IMG_0.jpg'));
    const getFile = proto.getFile;
    proto.getFile = async function () { await new Promise((r) => setTimeout(r, globalThis.__slow || 0)); return getFile.call(this); };
    const dest = new FakeDir('dest');
    globalThis.__fs = { src, dest };
    const queue = [src, dest];
    window.showDirectoryPicker = async () => queue.shift();
  });
  await page.goto(html);
  const status = () => page.textContent('#status');
  await page.click('#pickSrc');
  await page.click('#pickDest');
  assert.equal(await page.isVisible('#cancel'), false, '쉬는 중에는 멈추기 버튼이 없음');

  // 미리보기 멈추기
  await page.evaluate(() => { globalThis.__slow = 20; });
  await page.click('#preview');
  await page.waitForSelector('#cancel', { state: 'visible' });
  await page.click('#cancel');
  await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('멈췄어요'));
  assert.equal(await status(), '멈췄어요. 아직 아무 파일도 옮기지 않았어요.');
  assert.equal(await page.isVisible('#cancel'), false);

  // 정리 멈추기
  await page.evaluate(() => { globalThis.__slow = 0; });
  await page.click('#preview');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('이렇게 정리돼요'));
  await page.evaluate(() => { globalThis.__slow = 20; });
  await page.click('#run');
  await page.waitForFunction(() => /복사하는 중… [1-9]/.test(document.querySelector('#status').textContent));
  await page.click('#cancel');
  await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('멈췄어요.'));
  const copied = await page.evaluate(() => globalThis.__fs.dest.listFiles().length);
  assert.ok(copied > 0 && copied < 200, `멈출 때까지 ${copied}개`);
  assert.equal(await status(), `멈췄어요. ${copied}개 복사했어요.`);
  assert.equal(await page.isDisabled('#undo'), false);
  await page.evaluate(() => { globalThis.__slow = 0; });
  await page.click('#undo');
  await page.waitForFunction(() => document.querySelector('#status').textContent === '되돌렸어요.');
  assert.deepEqual(await page.evaluate(() => globalThis.__fs.dest.listFiles()), []);
  await page.close();
}

// 폴더 기억: 고른 폴더를 다시 열어도 그대로 보여 주고 바로 쓸 수 있다.
// 진짜 폴더 핸들이 필요해서 브라우저 내장 파일 시스템(OPFS)을 씁니다. OPFS는 file://에서 안 되어 잠깐 웹서버를 띄웁니다.
async function testFolderMemory(browser) {
  const dist = path.join(__dirname, '..', 'dist');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(path.join(dist, 'photo_sorter.html')).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.addInitScript({ path: path.join(__dirname, 'fakeFs.js') });
  await page.addInitScript(() => {
    window.showDirectoryPicker = async ({ id }) => {
      const root = await navigator.storage.getDirectory();
      return root.getDirectoryHandle(id === 'src' ? '가져올곳' : '저장할곳', { create: true });
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const src = await root.getDirectoryHandle('가져올곳', { create: true });
    const w = await (await src.getFileHandle('IMG_1.jpg', { create: true })).createWritable();
    await w.write(FakeFs.makeJpegWithExif('2023:05:12 10:00:00'));
    await w.close();
  });
  await page.click('#pickSrc');
  await page.click('#pickDest');
  await page.waitForTimeout(300); // 저장이 끝날 틈
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('지난번에 고른 폴더'));
  assert.equal(await page.textContent('#srcName'), '가져올곳');
  assert.equal(await page.textContent('#destName'), '저장할곳');
  await page.click('#run');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('복사했어요'));
  assert.equal(await page.textContent('#status'), '1개 복사했어요.');
  await context.close();
  server.close();

  // 실제로는 파일을 더블클릭해서(file://) 쓰므로, 거기서도 브라우저 저장소가 되는지 확인
  const filePage = await browser.newPage();
  await filePage.goto(html);
  const stored = await filePage.evaluate(() => new Promise((resolve) => {
    const open = indexedDB.open('photoSorter', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('folders');
    open.onerror = () => resolve('열기 실패');
    open.onsuccess = () => {
      const tx = open.result.transaction('folders', 'readwrite');
      tx.objectStore('folders').put({ ok: 1 }, 'probe');
      tx.oncomplete = () => resolve('ok');
      tx.onerror = () => resolve('쓰기 실패');
    };
  }));
  assert.equal(stored, 'ok', 'file://에서 IndexedDB');
  await filePage.close();
}
