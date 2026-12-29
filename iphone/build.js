// Builds iphone/crave-saver.js: the extension's readers + core.js in one file for Scriptable.
// Run: node iphone/build.js   (do this after changing core.js or src/resolve.js, xvideo.js, ttvideo.js)
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const parts = ['src/resolve.js', 'src/xvideo.js', 'src/ttvideo.js', 'src/stripmeta.js', 'iphone/core.js'];
const head = `// Crave Saver for iPhone (Scriptable) — built by iphone/build.js from: ${parts.join(', ')}\n// Don't edit this file: edit iphone/core.js and run node iphone/build.js.\n`;
const body = parts.map((p) => `\n// ===== ${p} =====\n` + fs.readFileSync(path.join(root, p), 'utf8')).join('\n');
fs.writeFileSync(path.join(__dirname, 'crave-saver.js'), head + body);
console.log('built iphone/crave-saver.js', (head + body).length, 'bytes');
