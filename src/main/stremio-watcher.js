const { EventEmitter } = require('events');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const STREMIO_PROCESS_NAMES = [
  'stremio-shell-ng.exe',
  'stremio.exe'
];

const STREMIO_DEBUG_PORT = 19222;

class StremioWatcher extends EventEmitter {
  constructor(pollIntervalMs = 2000) {
    super();
    this.pollIntervalMs = pollIntervalMs;
    this.timer = null;
    this.isRunning = false;
    this.checking = false;
  }

  start() {
    if (this.timer) return;
    this.checkNow();
    this.timer = setInterval(() => this.checkNow(), this.pollIntervalMs);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  checkNow() {
    if (this.checking) return;
    this.checking = true;

    execFile(
      'tasklist',
      ['/FO', 'CSV', '/NH'],
      { windowsHide: true, timeout: 4000 },
      (err, stdout) => {
        this.checking = false;
        if (err || !stdout) return;

        const lower = stdout.toLowerCase();
        const found = STREMIO_PROCESS_NAMES.some((name) => lower.includes(`"${name}"`));

        if (found !== this.isRunning) {
          this.isRunning = found;
          this.emit(found ? 'opened' : 'closed');
        }
      }
    );
  }

  /**
   * Configures the per-app Microsoft WebView2 Registry Policy exclusively for
   * stremio-shell-ng.exe on dedicated port 19222 so other WebView2 apps
   * (like WhatsApp, Teams, Outlook) never collide with Stremio's CDP port.
   */
  static ensureWebView2DebugFlag(port = STREMIO_DEBUG_PORT) {
    return new Promise((resolve) => {
      const flag = `--remote-debugging-port=${port}`;
      const psScript = `
        $regPath = 'HKCU:\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments'
        if (-not (Test-Path $regPath)) {
          New-Item -Path $regPath -Force | Out-Null
        }
        $cur = (Get-ItemProperty -Path $regPath -Name 'stremio-shell-ng.exe' -ErrorAction SilentlyContinue).'stremio-shell-ng.exe'
        if ($cur -eq '${flag}') {
          Write-Output 'OK'
        } else {
          Set-ItemProperty -Path $regPath -Name 'stremio-shell-ng.exe' -Value '${flag}' -Type String
          Write-Output 'SET'
        }
      `;
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { windowsHide: true, timeout: 6000 },
        (err, stdout) => {
          if (err) {
            resolve({ ok: false, status: 'ERROR', error: err.message });
          } else {
            const status = (stdout || '').trim();
            resolve({ ok: true, status, changed: status === 'SET' });
          }
        }
      );
    });
  }

  static findStremioExecutable() {
    const localAppData = process.env.LOCALAPPDATA || '';
    const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
    const candidates = [
      path.join(localAppData, 'Programs', 'Stremio', 'stremio-shell-ng.exe'),
      path.join(localAppData, 'Stremio', 'stremio-shell-ng.exe'),
      path.join(programFiles, 'Stremio', 'stremio-shell-ng.exe')
    ];
    return candidates.find((p) => fs.existsSync(p)) || null;
  }

  /**
   * Restarts Stremio 5 cleanly with its dedicated WebView2 CDP port (19222).
   */
  static async restartStremioWithSync(port = STREMIO_DEBUG_PORT) {
    await StremioWatcher.ensureWebView2DebugFlag(port);
    const exePath = StremioWatcher.findStremioExecutable();
    if (!exePath) {
      return { ok: false, error: 'Executável do Stremio 5 não encontrado.' };
    }

    await new Promise((resolve) => {
      execFile('taskkill', ['/IM', 'stremio-shell-ng.exe', '/F'], { windowsHide: true }, () => resolve());
    });

    await new Promise((r) => setTimeout(r, 900));

    try {
      const child = spawn(exePath, [], {
        detached: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`
        }
      });
      child.unref();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
}

module.exports = { StremioWatcher, STREMIO_DEBUG_PORT };
