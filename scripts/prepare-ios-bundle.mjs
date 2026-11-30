/**
 * [EN] Prepares the bundled web assets and runtime capacitor.config.json inside
 *      mobile-ios/ios/App/App/ from the Next.js static export (out/).
 *      Bundles both /walking/ (including /walking/steps/) and /health/ routes so the
 *      installed iPhone app launches directly into the 24-hour always-on "오늘의 걸음" screen.
 * [KR] Next.js 정적 빌드 결과물(out/)에서 /walking/과 /health/ 화면 및 정적 자산을 복사하여
 *      설치형 iPhone 앱이 바로 상시 걸음수 "오늘의 걸음" 화면(/walking/steps/)으로 열리도록
 *      Capacitor 번들(mobile-ios/ios/App/App/public)을 준비합니다.
 */
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'out');
const iosAppDir = path.join(root, 'mobile-ios/ios/App/App');
const publicDir = path.join(iosAppDir, 'public');

const CAPACITOR_RUNTIME_CONFIG = {
  appId: 'com.bapmunna.senior',
  appName: '밥뭇나',
  webDir: 'public',
  loggingBehavior: 'none',
  server: {
    hostname: 'localhost',
    androidScheme: 'https',
    iosScheme: 'capacitor',
    appStartPath: '/walking/steps/',
    cleartext: false,
    allowNavigation: [],
  },
  packageClassList: ['PhoneStepsPlugin'],
};

async function exists(target) {
  return Boolean(await stat(target).catch(() => null));
}

async function main() {
  const walkingStepsIndex = path.join(outDir, 'walking/steps/index.html');
  const healthIndex = path.join(outDir, 'health/index.html');
  if (!(await exists(walkingStepsIndex))) {
    throw new Error('out/walking/steps/index.html 이 없습니다. 먼저 npm run build 를 실행해 주세요.');
  }
  if (!(await exists(healthIndex))) {
    throw new Error('out/health/index.html 이 없습니다. 먼저 npm run build 를 실행해 주세요.');
  }

  await rm(publicDir, { recursive: true, force: true });
  await mkdir(publicDir, { recursive: true });

  const entriesToCopy = [
    '_next',
    'walking',
    'health',
    'brand',
    'privacy',
    's',
    'login',
    'manifest.webmanifest',
    'icon.svg',
    'index.html',
  ];
  for (const name of entriesToCopy) {
    const src = path.join(outDir, name);
    if (await exists(src)) {
      await cp(src, path.join(publicDir, name), { recursive: true });
    }
  }

  // Fallback root index if index.html was not copied directly.
  if (!(await exists(path.join(publicDir, 'index.html')))) {
    const startHtml = await readFile(walkingStepsIndex, 'utf8');
    await writeFile(path.join(publicDir, 'index.html'), startHtml, 'utf8');
  }

  await writeFile(
    path.join(iosAppDir, 'capacitor.config.json'),
    `${JSON.stringify(CAPACITOR_RUNTIME_CONFIG, null, 2)}\n`,
    'utf8',
  );

  console.log('iOS 상시 걸음수 번들 준비 완료:');
  console.log(` - 시작 경로: ${CAPACITOR_RUNTIME_CONFIG.server.appStartPath}`);
  console.log(` - 포함 경로: /walking/steps/, /walking/, /health/`);
  console.log(` - 웹 번들: ${publicDir}`);
  console.log(` - Xcode 프로젝트: ${path.join(root, 'mobile-ios/ios/App/App.xcodeproj')}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
