// 속도 측정: 브라우저의 실제 파일 시스템(OPFS)에 가짜 사진을 만들고
// 날짜 읽기(미리보기)와 복사 시간을 잽니다. 결과는 README의 "성능" 표와 비교하세요.
// 실행: node build.js && node tests/perf.bench.js [파일 수=3000]
// OPFS는 file://에서 안 되어서, 잠깐 로컬 웹서버를 띄웁니다.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const N = Number(process.argv[2]) || 3000;
const RUNS = Number(process.env.RUNS) || 3;
const root = path.join(__dirname, '..');

const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(req.url.split('?')[0]));
  if (!file.startsWith(root) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  fs.createReadStream(file).pipe(res);
});

server.listen(0, '127.0.0.1', async () => {
  const url = `http://127.0.0.1:${server.address().port}/dist/photo_sorter.html`;
  const browser = await chromium.launch();
  const results = [];
  for (let r = 0; r < RUNS; r++) {
    const page = await browser.newPage();
    await page.addInitScript({ path: path.join(__dirname, 'fakeFs.js') });
    await page.goto(url);
    results.push(await page.evaluate(async (N) => {
      const opfs = await navigator.storage.getDirectory();
      for await (const e of opfs.values()) await opfs.removeEntry(e.name, { recursive: true });
      const src = await opfs.getDirectoryHandle('src', { create: true });
      const dest = await opfs.getDirectoryHandle('dest', { create: true });
      const jpg = FakeFs.makeJpegWithExif('2023:05:12 10:00:00');
      const big = new Uint8Array(300 * 1024); // EXIF 없는 300KB 그림 (스크린샷 등)
      const dirs = [src, await src.getDirectoryHandle('a', { create: true }), await src.getDirectoryHandle('b', { create: true })];
      for (let i = 0; i < N; i++) {
        const kind = i % 3;
        const name = kind === 0 ? `IMG_${i}.jpg` : kind === 1 ? `KakaoTalk_20221225_${i}.jpg` : `shot_${i}.png`;
        const w = await (await dirs[kind].getFileHandle(name, { create: true })).createWritable();
        await w.write(kind === 0 ? jpg : kind === 1 ? new Uint8Array(2000) : big);
        await w.close();
      }
      const t0 = performance.now();
      const plan = await PS.planner.buildPlan(await PS.planner.scanPhotos(src), { layout: 'day', format: 'korean', dest });
      const t1 = performance.now();
      await PS.executor.executePlan(plan, dest, 'copy');
      const t2 = performance.now();
      // 같은 사진을 한 번 더 넣기: 전부 중복이라 건너뛰어야 함
      const again = await PS.planner.buildPlan(await PS.planner.scanPhotos(src), { layout: 'day', format: 'korean', dest });
      const t3 = performance.now();
      const { skipped } = await PS.executor.executePlan(again, dest, 'copy');
      if (skipped !== N) throw new Error(`중복 ${skipped}/${N}`);
      return { plan: t1 - t0, copy: t2 - t1, dup: performance.now() - t3 };
    }, N));
    await page.close();
  }
  await browser.close();
  server.close();
  const stat = (k) => {
    const v = results.map((x) => x[k]).sort((a, b) => a - b);
    return `${v[Math.floor(RUNS / 2)].toFixed(0)} ms (${v[0].toFixed(0)}~${v[RUNS - 1].toFixed(0)})`;
  };
  console.log(`파일 ${N}개, ${RUNS}번 중앙값 (최소~최대)`);
  console.log(`  미리보기   ${stat('plan')}`);
  console.log(`  복사       ${stat('copy')}`);
  console.log(`  중복 복사  ${stat('dup')}`);
});
