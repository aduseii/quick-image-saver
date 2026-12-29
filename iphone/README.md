# Crave Saver for iPhone

The iPhone version of Quick Image Saver. Share a link from Instagram, X, TikTok, Safari or any app to the **Crave Saver** shortcut, and the full-quality photos and videos go straight into your Photos. Hidden photo info (location, camera, date) is removed from every photo.

Everything runs on your iPhone: no server, no account, nothing is sent anywhere except to the site the post is on.

| Shared link | What's saved |
|---|---|
| Instagram post or reel (public accounts) | every photo/video in it, full size |
| X (Twitter) post | full-size photos (`name=orig`), the sharpest video |
| TikTok video or photo post | the sharpest copy (1080p where TikTok has it), or every photo |
| Any web page | its main photo and the big photos on it, largest version |
| A link straight to a picture | the largest version of it |

Not possible on iPhone: Instagram **stories** and **private accounts** (they need your Instagram login; use the computer extension for those).

## Set it up (once, about 5 minutes)

### 1. Scriptable
1. Install **Scriptable** (free) from the App Store and open it.
2. Tap **+** to make a new script. Tap its title at the top and name it exactly **Crave Saver**.
3. Paste in everything from [`Crave Saver loader.js`](Crave%20Saver%20loader.js) (open it on GitHub, tap **Raw**, select all, copy). Tap **Done**.

The loader downloads the latest Crave Saver code from this repository every time it runs, so it updates itself, and keeps a copy for when you're offline.

### 2. The shortcut (4 actions)
Open **Shortcuts**, tap **+**, name it **Crave Saver**, and add (search bar at the bottom):

1. **Run Script** (Scriptable) — script **Crave Saver**, **Input Type: URLs** → **Add New Item** → **Shortcut Input**. **Allow Long Running** on, **Show When Run** and **Open When Run** off.
2. **Repeat with Each** item in **Script Result**.
3. Inside the repeat: **Get Contents of URL** — URL: **Repeat Item** (nothing else to set).
4. Inside the repeat: **Save to Photo Album** — **Contents of URL**.

The script does the rest itself: it downloads every photo, removes its hidden info (location, camera, date) and hands each file to the shortcut ready to save.

Then tap the shortcut's name → **Details**: turn on **Show in Share Sheet**, and set **If there's no input** to **Use Clipboard**.

## Use it
- In Instagram, X or TikTok: **Share** → **Copy link** → run **Crave Saver** from Shortcuts, a Home Screen icon or the Back Tap. Or **Share** → **More** → **Crave Saver** where the app shows the share sheet.
- In Safari: **Share** → **Crave Saver**.
- The first run asks to allow Scriptable and access to Photos and to the sites: choose **Always Allow**.

## For whoever edits this next
- `core.js` — reads each site and returns `[{ url, kind: "photo"|"video"|"gif", name, referer, cookie, ua }]`, or `[{ error }]`.
- `crave-saver.js` — what the phone runs: `src/resolve.js`, `src/xvideo.js`, `src/ttvideo.js` (the extension's own readers) + `core.js`, made by `node iphone/build.js`. Run that after every change, then push to `main`; phones pick it up on the next run.
- `Crave Saver loader.js` — the few lines pasted into Scriptable; it never needs changing.
