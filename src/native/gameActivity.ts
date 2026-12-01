import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ipcMain } from "electron";

import { mainWindow } from "./window";

/**
 * VortexiaChat: "Играет в …" status.
 *
 * Every 20 seconds the Windows app checks which game is running and tells the
 * chat, which then sets the user's status to "🎮 Играет в <game>".
 *
 * 1. Steam games (any game in any Steam library): Steam writes the id of the
 *    running game to the registry (HKCU\Software\Valve\Steam → RunningAppID).
 *    The game name is read from Steam's own files (appmanifest_<id>.acf), so it
 *    looks exactly like in the Steam library.
 * 2. Games outside Steam: found by the name of their .exe in NON_STEAM_GAMES.
 */

/** Steam "apps" that are not games and should not become a status */
const STEAM_IGNORE = new Set([
  431960, // Wallpaper Engine
  250820, // SteamVR
  228980, // Steamworks Common Redistributables
  1070560, // Steam Linux Runtime
  1391110, // Steam Linux Runtime - Soldier
  1628350, // Steam Linux Runtime - Sniper
]);

/**
 * Games started without Steam: the start of the .exe name (lower case) and the
 * name to show. Unreal games usually run as "<Name>-Win64-Shipping.exe".
 */
const NON_STEAM_GAMES: { exe: string; name: string }[] = [
  { exe: "minecraft.windows.exe", name: "Minecraft" },
  { exe: "bf6", name: "Battlefield 6" },
  { exe: "battlefield6", name: "Battlefield 6" },
  { exe: "bf2042", name: "Battlefield 2042" },
  { exe: "bfv.exe", name: "Battlefield V" },
  { exe: "bf1.exe", name: "Battlefield 1" },
  { exe: "bf4.exe", name: "Battlefield 4" },
  { exe: "milesmorales", name: "Marvel's Spider-Man: Miles Morales" },
  { exe: "spider-man2", name: "Marvel's Spider-Man 2" },
  { exe: "spider-man.exe", name: "Marvel's Spider-Man Remastered" },
  { exe: "cs2.exe", name: "Counter-Strike 2" },
  { exe: "dayz_x64", name: "DayZ" },
  { exe: "r5apex", name: "Apex Legends" },
  { exe: "fortniteclient", name: "Fortnite" },
  { exe: "valorant", name: "VALORANT" },
  { exe: "leagueclient", name: "League of Legends" },
  { exe: "genshinimpact", name: "Genshin Impact" },
];

const CHECK_EVERY_MS = 20_000;

let current: string | null = null;
const steamNames = new Map<number, string | null>();

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 15_000 }, (err, out) =>
      resolve(err ? "" : out),
    );
  });
}

/** value of a registry entry, e.g. "0x3a2f8" or "c:/program files (x86)/steam" */
async function regValue(key: string, name: string): Promise<string | null> {
  const out = await run("reg", ["query", key, "/v", name]);
  const match = out.match(new RegExp(`${name}\\s+REG_\\w+\\s+(.+)`, "i"));
  return match ? match[1].trim() : null;
}

function cleanName(name: string) {
  return name.replace(/[™®©]/g, "").replace(/\s+/g, " ").trim();
}

/** Steam library folders (where steamapps/appmanifest_*.acf live) */
function steamLibraries(steamPath: string): string[] {
  const libraries = [steamPath];
  try {
    const vdf = readFileSync(
      join(steamPath, "steamapps", "libraryfolders.vdf"),
      "utf8",
    );
    for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) {
      libraries.push(m[1].replace(/\\\\/g, "\\"));
    }
  } catch {
    // only the main library
  }
  return libraries;
}

async function steamGameName(appId: number): Promise<string | null> {
  if (steamNames.has(appId)) return steamNames.get(appId)!;
  let name: string | null = null;

  const steamPath = await regValue("HKCU\\Software\\Valve\\Steam", "SteamPath");
  if (steamPath) {
    for (const library of steamLibraries(steamPath)) {
      const manifest = join(library, "steamapps", `appmanifest_${appId}.acf`);
      if (!existsSync(manifest)) continue;
      const match = readFileSync(manifest, "utf8").match(/"name"\s+"([^"]+)"/);
      if (match) {
        name = cleanName(match[1]);
        break;
      }
    }
  }

  // fallback: the name Steam keeps in the registry (ASCII names only, to
  // avoid broken letters from the console code page)
  if (!name) {
    const regName = await regValue(
      `HKCU\\Software\\Valve\\Steam\\Apps\\${appId}`,
      "Name",
    );
    if (regName && /^[\x20-\x7e]+$/.test(regName)) name = cleanName(regName);
  }

  steamNames.set(appId, name);
  return name;
}

async function detectSteam(): Promise<string | null> {
  const value = await regValue("HKCU\\Software\\Valve\\Steam", "RunningAppID");
  if (!value) return null;
  const appId = parseInt(value, value.startsWith("0x") ? 16 : 10);
  if (!appId || STEAM_IGNORE.has(appId)) return null;
  return (await steamGameName(appId)) ?? "игру в Steam";
}

/** first column of `tasklist /fo csv /nh` = image name */
function names(csv: string): string[] {
  return csv
    .split(/\r?\n/)
    .map((line) => line.split('","')[0]?.replace(/^"/, "").toLowerCase())
    .filter(Boolean);
}

async function detectProcesses(): Promise<string | null> {
  const running = names(await run("tasklist", ["/fo", "csv", "/nh"]));

  for (const game of NON_STEAM_GAMES) {
    if (running.some((exe) => exe.startsWith(game.exe))) return game.name;
  }

  // Minecraft Java runs as javaw.exe: check its window title
  if (running.includes("javaw.exe")) {
    const titles = await run("tasklist", [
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

async function detect(): Promise<string | null> {
  return (await detectSteam()) ?? (await detectProcesses());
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
