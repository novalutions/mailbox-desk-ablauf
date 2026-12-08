// Baut das Paket für Azure: kompilierter Code, host.json, package.json und nur die Laufzeit-Pakete.
// Ergebnis: AzureFunction_MailboxDesk.zip im Hauptordner
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const stage = path.join(root, 'temp-paket');
const target = path.join(root, 'AzureFunction_MailboxDesk.zip');
const run = (cmd, cwd) => execSync(cmd, { cwd: cwd || root, stdio: 'inherit' });

run('npx tsc');
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, 'dist'), { recursive: true });
fs.cpSync(path.join(root, 'dist', 'src'), path.join(stage, 'dist', 'src'), { recursive: true });
fs.copyFileSync(path.join(root, 'host.json'), path.join(stage, 'host.json'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
delete pkg.devDependencies;
delete pkg.scripts;
fs.copyFileSync(path.join(root, 'package-lock.json'), path.join(stage, 'package-lock.json'));
fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(pkg, null, 2));
run('npm ci --omit=dev --ignore-scripts --no-audit --no-fund', stage);
fs.rmSync(target, { force: true });
run('zip -qr "' + target + '" .', stage);
fs.rmSync(stage, { recursive: true, force: true });
console.log('Paket: ' + target);
