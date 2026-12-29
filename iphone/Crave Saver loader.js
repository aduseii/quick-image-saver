// Crave Saver — paste this whole file into a Scriptable script named: Crave Saver
// Loads the latest version from GitHub each time, keeps a copy for when you're offline.
const SOURCE = "https://raw.githubusercontent.com/aduseii/quick-image-saver/main/iphone/crave-saver.js";
const here = module.filename.replace(/[^/]+$/, "");
let fm = FileManager.local();
try {
  const ic = FileManager.iCloud();
  if (here.startsWith(ic.documentsDirectory())) fm = ic;
} catch (e) { /* no iCloud on this phone */ }
const file = fm.joinPath(here, "crave-saver-latest.js");
try {
  const r = new Request(SOURCE + "?t=" + Date.now());
  r.timeoutInterval = 15;
  const code = await r.loadString();
  if (r.response.statusCode === 200 && code.includes("CRAVE_SAVER")) fm.writeString(file, code);
} catch (e) { /* offline: use the saved copy */ }
try {
  try { if (fm.isFileStoredIniCloud(file) && !fm.isFileDownloaded(file)) await fm.downloadFileFromiCloud(file); } catch (e) {}
  if (!fm.fileExists(file)) throw new Error("Couldn't download Crave Saver. Connect to the internet and try again.");
  await importModule("crave-saver-latest").main(args);
} catch (e) {
  if (!config.runsWithSiri) { const a = new Alert(); a.title = "Crave Saver"; a.message = String(e); a.addAction("OK"); await a.present(); }
  else throw e;
}
