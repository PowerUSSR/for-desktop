import { type ChildProcess, spawn } from "node:child_process";

import { ipcMain } from "electron";

import { mainWindow } from "./window";

/**
 * VortexiaChat: "Слушает …" status.
 *
 * Windows itself knows what is playing: every player that shows its track in
 * the Windows volume popup (Yandex Music, Spotify, AIMP, a browser tab …)
 * reports it to the "media session" of Windows. One small hidden PowerShell
 * reads that every 5 seconds and prints a line only when the track changes.
 * Nothing is sent anywhere except our own chat (as the user's status).
 */

export type MusicActivity = { title: string; artist: string; app: string };

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation${"`"}1'
})[0]
function Await($op, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $null = $task.Wait(-1)
  $task.Result
}
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]
$manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$last = '-'
while ($true) {
  $line = ''
  try {
    $session = $manager.GetCurrentSession()
    if ($session -and $session.GetPlaybackInfo().PlaybackStatus -eq 'Playing') {
      $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
      if ($props.Title) {
        $line = @{ title = [string]$props.Title; artist = [string]$props.Artist; app = [string]$session.SourceAppUserModelId } | ConvertTo-Json -Compress
      }
    }
  } catch { $line = '' }
  if ($line -ne $last) {
    [Console]::Out.WriteLine('M:' + $line)
    [Console]::Out.Flush()
    $last = $line
  }
  Start-Sleep -Seconds 5
}
`;

let current: MusicActivity | null = null;
let child: ChildProcess | undefined;
let restarts = 0;

function publish(next: MusicActivity | null) {
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  mainWindow?.webContents.send("musicActivity", current);
}

function startWatcher() {
  const encoded = Buffer.from(SCRIPT, "utf16le").toString("base64");
  child = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      encoded,
    ],
    { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
  );

  let pending = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (data: string) => {
    pending += data;
    let end: number;
    while ((end = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, end).trim();
      pending = pending.slice(end + 1);
      if (!line.startsWith("M:")) continue;
      const json = line.slice(2);
      if (!json) {
        publish(null);
        continue;
      }
      try {
        const data = JSON.parse(json) as Partial<MusicActivity>;
        publish({
          title: String(data.title ?? "").trim(),
          artist: String(data.artist ?? "").trim(),
          app: String(data.app ?? ""),
        });
      } catch {
        // ignore a broken line
      }
    }
  });

  child.on("exit", () => {
    child = undefined;
    publish(null);
    // Windows without media sessions or a blocked PowerShell: give up after
    // a few tries instead of starting it again and again
    if (restarts++ < 5) setTimeout(startWatcher, 60_000);
  });
  child.on("error", () => void 0);
}

export function initMusicActivity() {
  if (process.platform !== "win32") return;
  ipcMain.handle("getMusicActivity", () => current);
  startWatcher();
}

export function destroyMusicActivity() {
  restarts = Infinity;
  child?.kill();
}
