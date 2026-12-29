// Crave Saver — paste this whole file into a new Scriptable script named exactly: Crave Saver
// It loads the latest version from GitHub each time (so it updates itself, like the extension)
// and keeps a copy next to this script for when there's no internet.
const SOURCE = "https://raw.githubusercontent.com/aduseii/quick-image-saver/main/iphone/crave-saver.js";
const here = module.filename.replace(/[^/]+$/, "");
let fm = FileManager.local();
try {
  const ic = FileManager.iCloud();
  if (here.startsWith(ic.documentsDirectory())) fm = ic;
} catch (e) { /* no iCloud on this phone: keep everything on the phone */ }
const file = fm.joinPath(here, "crave-saver-latest.js");
try {
  const r = new Request(SOURCE);
  r.timeoutInterval = 15;
  const code = await r.loadString();
  if (r.response.statusCode === 200 && code.includes("CRAVE_SAVER")) fm.writeString(file, code);
} catch (e) { /* offline: use the saved copy */ }
try { if (fm.isFileStoredIniCloud(file) && !fm.isFileDownloaded(file)) await fm.downloadFileFromiCloud(file); } catch (e) {}
if (!fm.fileExists(file)) throw new Error("Crave Saver couldn't download its code. Connect to the internet and try again.");
await importModule("crave-saver-latest").main(args);
