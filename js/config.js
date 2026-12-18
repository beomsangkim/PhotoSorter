// 설정값. 지원 확장자나 읽기 범위를 바꿀 때는 이 파일만 고치면 됩니다.
var PS = globalThis.PS || (globalThis.PS = {});

PS.config = {
  // 분류 대상 확장자 (소문자, 점 없이)
  photoExtensions: ['jpg', 'jpeg', 'png', 'heic', 'heif', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'dng'],

  // 동영상 확장자. mp4/mov/m4v/3gp는 파일 안의 촬영 시각을 읽고,
  // 나머지는 파일명이나 수정일로 날짜를 정합니다.
  videoExtensions: ['mp4', 'mov', 'm4v', '3gp', 'avi', 'mkv', 'mts', 'm2ts'],

  // EXIF를 찾을 때 파일 앞부분을 얼마나 읽을지 (바이트)
  exifScanBytes: 256 * 1024,

  // 미리보기 표에 보여줄 최대 줄 수 (많으면 화면이 느려짐)
  previewRowLimit: 500,
};

if (typeof module === 'object') module.exports = PS.config;
