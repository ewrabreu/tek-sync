const { EventEmitter } = require('events');
const { execFile } = require('child_process');

const STREMIO_PROCESS_NAMES = [
  'stremio-shell-ng.exe',
  'stremio.exe'
];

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
   * Ensures WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS includes --remote-debugging-port=9222
   * in the Windows User environment so Stremio 5 exposes CDP automatically.
   */
  static ensureWebView2DebugFlag(port = 9222) {
    return new Promise((resolve) => {
      const flag = `--remote-debugging-port=${port}`;
      const psScript = `
        $cur = [Environment]::GetEnvironmentVariable('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS', 'User')
        if ([string]::IsNullOrWhiteSpace($cur)) {
          [Environment]::SetEnvironmentVariable('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS', '${flag}', 'User')
          Write-Output 'SET'
        } elseif ($cur -notmatch '--remote-debugging-port=') {
          [Environment]::SetEnvironmentVariable('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS', "$cur ${flag}", 'User')
          Write-Output 'UPDATED'
        } else {
          Write-Output 'OK'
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
            resolve({ ok: true, status, changed: status === 'SET' || status === 'UPDATED' });
          }
        }
      );
    });
  }
}

module.exports = { StremioWatcher };
