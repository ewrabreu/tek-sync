// Builds Windows installer locally and publishes a GitHub Release via `gh` CLI
// so all connected users auto-update via electron-updater.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const version = pkg.version;
const tag = `v${version}`;

const run = (cmd) => {
  console.log(`\n> ${cmd}`);
  execSync(cmd, { stdio: 'inherit' });
};

run('npm run gen-icons');
run('npm run build:local');

const distDir = path.join(__dirname, '..', 'dist');
const exe = path.join(distDir, `Tek-Sync-Setup-${version}.exe`);
const blockmap = path.join(distDir, `Tek-Sync-Setup-${version}.exe.blockmap`);
const latestYml = path.join(distDir, 'latest.yml');

for (const f of [exe, blockmap, latestYml]) {
  if (!fs.existsSync(f)) {
    throw new Error(`Missing build artifact: ${f}`);
  }
}

run('git push origin main');
run(`gh release create ${tag} "${exe}" "${blockmap}" "${latestYml}" --title "Tek Sync ${tag}" --generate-notes`);
console.log(`\nRelease ${tag} publicada com sucesso no GitHub! Todos os usuarios serao atualizados automaticamente.`);
