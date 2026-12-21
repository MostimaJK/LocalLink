// Keep a single complete file matcher per target. Mixing root and platform
// matchers can copy the build output and tests back into the application.
const common = [
  "**/*",
  "!dist/**",
  "!RUST-NOTICES.txt",

  "!vendor/everything-es/**",
  "!vendor/everything-engine/**",
  "!.agent/**",
  "!.github/**",
  "!android/**",
  "!mobile-harness.js",
  "!capacitor.config.json",
  "!tests/**",
  "!src/js/components/webrtc-call.js",
  "!src/js/components/wan-connect.js",
  "!src/js/network/{socket,discovery,transfer,webrtc-peers}.js",
  "!test-results{,-*}/**",
  "!playwright-report/**",
  "!src/icons/frames/**",
  "!.gemini/**",
  "!scripts/**",
  "!docs/**",
  "!playwright.config.*",
  "!src/icons/screenshots/**",
  "!src/icons/app/orbit_banner.png",
  // The desktop uses crypto.randomUUID and browser WebSockets. The legacy
  // word filter and its data are not loaded by the desktop renderer.
  "!node_modules/{bad-words,badwords-list,uuid,ws}{,/**/*}",
  // Only CommonJS is used by selfsigned and its certificate dependencies.
  "!node_modules/{pkijs,asn1js}/build/index.es.js",
  "!node_modules/@peculiar/x509/build/{x509.js,x509.es.js}",
  // The QR renderer imports dist/qrcode.js directly.
  "!node_modules/qrcode-generator/dist/!(qrcode.js)",
  "!node_modules/qrcode-generator/{test,experiment}{,/**/*}",
  "!node_modules/lucide/dist/{cjs,esm}{,/**/*}",
  "!node_modules/lucide/dist/umd/!(lucide.min.js)",
  "!node_modules/better-sqlite3/{src,deps}{,/**/*}",
  "!node_modules/better-sqlite3/binding.gyp",
  "!node_modules/chinese-conv/dist/{*.map,*.d.*,phrase.*}",
  "!node_modules/markdown-it/dist/{*.map,*.mjs,*.js,browser/*.map,browser/*.umd.min.js}",
  "!node_modules/**/*.js.map",
  "!node_modules/**/*.d.ts",
  "!node_modules/node-addon-api/**/*.{h,gyp,gypi}",
  "!node_modules/emoji-picker-element/custom-elements.json",
];

// better-sqlite3 resolves its prebuild by OS and CPU, and by libc on Linux.
// Its compiled build/Release fallback and JavaScript API are also retained.
function files(binding) {
  return [...common, binding.startsWith("win32") ? `!lib/transfer-!(${binding}).node` : "!lib/transfer-*.node", `!node_modules/better-sqlite3/prebuilds/!(${binding}).node`];
}

module.exports = {
  win: { files: [...files('win32-${arch}'), '!node_modules/bare-*/prebuilds/!(win32-${arch})/**'] },
  mac: { files: files('darwin-${arch}') },
  linux: { files: files('linux-${arch}|linuxmusl-${arch}') },
};
