const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const files = [
  'server.js',
  'lib/drill-service.js',
  'lib/ollama-manager.js',
  'lib/storage.js',
  'lib/validation.js',
  'public/js/state.js',
  'public/js/api.js',
  'public/js/render.js',
  'public/js/drill-engine.js',
  'public/js/main.js'
];

for (const rel of files) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) {
    console.error(`[check] Missing expected file: ${rel}`);
    process.exit(1);
  }
  const args = rel.startsWith('public/js/')
    ? ['--input-type=module', '--check']
    : ['--check', full];

  if (rel.startsWith('public/js/')) {
    const src = fs.readFileSync(full, 'utf8');
    execFileSync(process.execPath, args, { input: src, stdio: ['pipe', 'inherit', 'inherit'] });
  } else {
    execFileSync(process.execPath, args, { stdio: 'inherit' });
  }
}

console.log(`[check] Syntax verified for ${files.length} files.`);
