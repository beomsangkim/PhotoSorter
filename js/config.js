// 설정값. 지원 확장자나 읽기 범위를 바꿀 때는 이 파일만 고치면 됩니다.
var PS = globalThis.PS || (globalThis.PS = {});

// 카메라 RAW 파일. 찍은 날짜는 dateReader.js가 읽습니다.
// DNG(공통), CR2·CR3(캐논), NEF·NRW(니콘), ARW·SRF·SR2(소니), PEF(펜탁스), SRW(삼성), RAF(후지),
// ORF(올림푸스), RW2(파나소닉), RWL(라이카), 3FR(핫셀블라드), ERF(엡손), KDC·DCR(코닥)
const RAW_EXTENSIONS = ['dng', 'cr2', 'cr3', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'pef', 'srw', 'raf', 'orf', 'rw2', 'rwl', '3fr', 'erf', 'kdc', 'dcr'];

PS.config = {
  // 분류 대상 확장자 (소문자, 점 없이)
  photoExtensions: ['jpg', 'jpeg', 'png', 'heic', 'heif', 'webp', 'gif', 'bmp', 'tif', 'tiff', ...RAW_EXTENSIONS],
  rawExtensions: RAW_EXTENSIONS,

  // 동영상 확장자. mp4/mov/m4v/3gp는 파일 안의 촬영 시각을 읽고,
  // 나머지는 파일명이나 수정일로 날짜를 정합니다.
  videoExtensions: ['mp4', 'mov', 'm4v', '3gp', 'avi', 'mkv', 'mts', 'm2ts'],

  // 미리보기 표에 보여줄 최대 줄 수 (많으면 화면이 느려짐)
  previewRowLimit: 500,
};

// items를 count개씩 동시에 처리합니다. 파일을 하나씩 기다리는 것보다 빠릅니다.
// signal(AbortSignal)이 멈추라고 하면 새 항목을 더 꺼내지 않습니다. 처리 중인 항목은 끝까지 합니다.
PS.runPool = async function (items, count, task, signal) {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !(signal && signal.aborted)) {
      const i = next++;
      await task(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(count, items.length) }, worker));
};

if (typeof module === 'object') module.exports = PS.config;
