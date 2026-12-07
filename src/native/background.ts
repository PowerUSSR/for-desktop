import { randomBytes } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { app, dialog, ipcMain } from "electron";

import { mainWindow } from "./window";

/**
 * VortexiaChat: personal background picture.
 *
 * The picture never leaves this computer: it is copied into the app's own
 * folder (%APPDATA%\VortexiaChat\vortexia-background) and handed to the chat
 * page as raw bytes. Only one picture is kept — choosing a new one or
 * removing it deletes the old file.
 */

const MAX_BYTES = 25 * 1024 * 1024;

const FORMATS: { ext: string; mime: string; magic: (b: Buffer) => boolean }[] =
  [
    {
      ext: "png",
      mime: "image/png",
      magic: (b) =>
        b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")),
    },
    {
      ext: "jpg",
      mime: "image/jpeg",
      magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    },
    {
      ext: "webp",
      mime: "image/webp",
      magic: (b) =>
        b.subarray(0, 4).toString("latin1") === "RIFF" &&
        b.subarray(8, 12).toString("latin1") === "WEBP",
    },
    {
      ext: "bmp",
      mime: "image/bmp",
      magic: (b) => b.subarray(0, 2).toString("latin1") === "BM",
    },
  ];

function folder() {
  return join(app.getPath("userData"), "vortexia-background");
}

async function clearFolder() {
  await rm(folder(), { recursive: true, force: true });
}

async function current(): Promise<{ data: Uint8Array; mime: string } | null> {
  try {
    for (const name of await readdir(folder())) {
      const format = FORMATS.find((f) => name.endsWith("." + f.ext));
      if (!format) continue;
      const data = await readFile(join(folder(), name));
      if (!format.magic(data)) continue;
      return { data: new Uint8Array(data), mime: format.mime };
    }
  } catch {
    // no folder yet
  }
  return null;
}

type PickResult = { data: Uint8Array; mime: string } | { error: string } | null;

async function pick(): Promise<PickResult> {
  const options: Electron.OpenDialogOptions = {
    title: "Фон VortexiaChat",
    properties: ["openFile"],
    filters: [
      { name: "Картинки", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] },
    ],
  };
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, options)
    : await dialog.showOpenDialog(options);
  if (result.canceled || !result.filePaths[0]) return null;

  const source = result.filePaths[0];
  if ((await stat(source)).size > MAX_BYTES)
    return { error: "Картинка слишком большая (до 25 МБ)." };

  const data = await readFile(source);
  const format = FORMATS.find((f) => f.magic(data));
  if (!format) return { error: "Это не картинка PNG, JPG, WebP или BMP." };

  // keep exactly one picture: remove the old one first
  await clearFolder();
  await mkdir(folder(), { recursive: true });
  await writeFile(
    join(folder(), `bg-${randomBytes(4).toString("hex")}.${format.ext}`),
    data,
  );
  return { data: new Uint8Array(data), mime: format.mime };
}

export function initBackground() {
  ipcMain.handle("background:get", () => current());
  ipcMain.handle("background:pick", () => pick());
  ipcMain.handle("background:clear", async () => {
    await clearFolder();
    return true;
  });
}
