import { execFile } from "node:child_process";

import { ipcMain } from "electron";

import { mainWindow } from "./window";

/**
 * VortexiaChat: "Играет в …" status.
 *
 * Every 20 seconds the Windows app looks at the list of running programs
 * (the built-in `tasklist` command) and tells the chat which known game is
 * running. The chat then sets the user's status to "🎮 Играет в <game>".
 *
 * To add a game: put the start of its .exe name (lower case) and the name to
 * show. "Unreal" games usually run as "<Name>-Win64-Shipping.exe", so the start
 * of the name is enough.
 */
const KNOWN_GAMES: { exe: string; name: string }[] = [
  { exe: "cs2.exe", name: "CS-2" },
  { exe: "dayz_x64", name: "DayZ" },
  { exe: "minecraft.windows.exe", name: "Minecraft" },
  { exe: "bf2042", name: "Battlefield 2042" },
  { exe: "bf6", name: "Battlefield 6" },
  { exe: "battlefield6", name: "Battlefield 6" },
  { exe: "bfv.exe", name: "Battlefield V" },
  { exe: "bf1.exe", name: "Battlefield 1" },
  { exe: "bf4.exe", name: "Battlefield 4" },
  { exe: "sonsoftheforest", name: "Sons of the Forest" },
  { exe: "theforest.exe", name: "The Forest" },
  { exe: "escapethebackrooms", name: "Escape the Backrooms" },
  { exe: "dyinglightgame_thebeast", name: "Dying Light: The Beast" },
  { exe: "dyinglightgame_x64", name: "Dying Light 2" },
  { exe: "dyinglightgame", name: "Dying Light" },
];

const CHECK_EVERY_MS = 20_000;

let current: string | null = null;

function run(args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      "tasklist",
      args,
      { windowsHide: true, timeout: 15_000 },
      (err, out) => resolve(err ? "" : out),
    );
  });
}

/** first column of `tasklist /fo csv /nh` = image name */
function names(csv: string): string[] {
  return csv
    .split(/\r?\n/)
    .map((line) => line.split('","')[0]?.replace(/^"/, "").toLowerCase())
    .filter(Boolean);
}

async function detect(): Promise<string | null> {
  const running = names(await run(["/fo", "csv", "/nh"]));

  for (const game of KNOWN_GAMES) {
    if (running.some((exe) => exe.startsWith(game.exe))) return game.name;
  }

  // Minecraft Java runs as javaw.exe: check its window title
  if (running.includes("javaw.exe")) {
    const titles = await run([
      "/v",
      "/fo",
      "csv",
      "/nh",
      "/fi",
      "imagename eq javaw.exe",
    ]);
    if (/minecraft/i.test(titles)) return "Minecraft";
  }

  return null;
}

async function check() {
  try {
    const game = await detect();
    if (game !== current) {
      current = game;
      mainWindow?.webContents.send("gameActivity", current);
    }
  } catch {
    // never break the app because of the game status
  }
}

export function initGameActivity() {
  if (process.platform !== "win32") return;
  ipcMain.handle("getGameActivity", () => current);
  void check();
  setInterval(check, CHECK_EVERY_MS);
}
