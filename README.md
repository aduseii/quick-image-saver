# Quick Image Saver

Save any image from any website in its **full original quality**, **GIFs** with their animation intact, and **Instagram, X (Twitter) and TikTok videos** in their sharpest version, one at a time or **in bulk**, without right-clicking or Save As dialogs. Downloaded WebP, AVIF, HEIC and GIF pictures are saved as **JPG** so Windows Photos can edit them (this used to be the separate Auto JPG extension). Keeps itself up to date.

## Install (Chrome, Edge, Brave)

1. Download the extension: on this page click **Code → Download ZIP** (or use the zip you were sent).
2. Unzip it somewhere you'll keep it, e.g. `Documents\quick-image-saver`. Don't delete or move the folder afterwards: the browser runs the extension from there.
3. Open the extensions page: `chrome://extensions` (Chrome / Brave) or `edge://extensions` (Edge).
4. Turn on **Developer mode** (top-right in Chrome, left sidebar in Edge) and leave it on.
5. Click **Load unpacked** and pick the folder (the one with `manifest.json` inside).
6. Click the puzzle-piece icon in the toolbar and pin **Quick Image Saver**.
7. Turn on auto-update (below).

Tabs that are already open start working right away; no refresh needed.

## Turn on auto-update

Do this once. In the extension folder, double-click **`Turn on auto-update.bat`**. If Windows asks whether to run it, choose **Run** (or **More info → Run anyway**). A window says *Auto-update is ON*; close it.

That's it. From then on the extension updates itself:

- it checks GitHub when your browser starts and every 3 hours;
- when there's a new version, it downloads it, installs it into the folder and restarts itself (a second or two), with nothing to click;
- open tabs keep working, and your settings are kept;
- the popup shows your version under **Updates** (e.g. *Updated to 1.4.1 ✓*), and **Check for updates** checks right away. If the one-time setup below hasn't been done, that button downloads `Quick Image Saver <version>.zip` into your downloads folder instead. Unzip it over the extension folder, then click **Reload** on the extensions page.

Why the one-time step: browsers don't let an extension rewrite its own files, so a tiny helper (`updater\`) does the installing. It needs no admin rights, doesn't run in the background, and only starts when the extension has found a new version. It only ever downloads from this repository, only accepts a download that really is Quick Image Saver at the expected version, and if anything goes wrong it leaves your folder exactly as it was. To turn it off, run `updater\Turn off auto-update.bat` (or switch off **Update automatically** in the popup).

If you move the extension folder, run `Turn on auto-update.bat` again from the new place.

### Coming from version 1.2 or older

Version 1.3 gives the extension a fixed ID so the updater can find it, so it's installed as a fresh extension once: remove the old Quick Image Saver in `chrome://extensions`, then follow **Install** above. Your settings (save folder, switches) go back to the defaults this one time.

## How to save

| Way | What to do |
|---|---|
| **Hover button** | Move your mouse over any image, GIF or video, then click the ↓ button that appears just outside it (above its top-right corner). It only appears when the mouse is on the picture itself, not on a menu, header, pop-up or text lying over it, and not on icons, avatars or background patterns. Prefer it somewhere else? Popup → **Button position**: just outside, or any corner. |
| **Alt + click** | Hold `Alt` and click any image, GIF or video. Works even when it's a link, and won't pause Instagram videos. |
| **Keyboard** | Point at an image, GIF or video and press `Alt + Shift + S`. |
| **All slides of an Instagram post** | Move your mouse over the post and click the stacked-squares button next to the save arrow. The number on it is how many slides there are. See below. |
| **Instagram story screenshot** | On a story, click the camera next to the save arrow, or press `Alt + Shift + D`. See below. |
| **Instagram story video with username** | On a video story, click the story-video button (next to the camera), or press `Alt + Shift + V`. See below. |
| **Choose from the page** | Click the toolbar icon, then **Choose images & videos…**, or press `Alt + Shift + A`. See below. |
| **Whole page** | Click the toolbar icon, then **Save all images on this page** (skips icons and tiny images; runs down the page first so late-loading photos are included). |
| **TikTok link** | Click the toolbar icon, paste one or more TikTok links, click **Save**. |

Files go straight into your `Downloads` folder. If you'd rather keep them in a folder of their own, type a name under **Save to** in the popup, or turn on **A folder for each website** to sort them automatically.

## Choose images & videos (save in bulk)

Popup → **Choose images & videos…** (or `Alt + Shift + A`) opens a gallery of everything on the page: pictures, background pictures, pictures the page only links to, and videos. Click the ones you want and press **Save**.

- **Pick quickly:** click to select, `Shift` + click for a run, `Ctrl + A` for all, `Esc` for none.
- **Filter:** images or videos, smallest width / height, portrait / landscape / square, file type, words in the name or address. Only what's showing gets saved.
- **Sort and size:** page order or biggest first; drag **Size** for bigger previews.
- **Subfolder** puts this batch in its own folder. **Rename to** numbers the files: `reunion` gives `reunion_01.jpg`, `reunion_02.jpg`…
- **All tabs in this window** gathers from every open tab at once.
- **No scrolling needed:** before the gallery opens, the extension runs down the page by itself for up to 12 seconds, so photos that only load when you reach them are included, then puts you back where you were. Click anywhere to stop early.
- **Scroll for more** carries on further down, for endless pages such as Instagram or TikTok profiles.
- Each picture also has its own buttons: open, copy address, save just that one.

**One tile per photo:** when a page holds the same photo in several sizes, only the biggest is shown.

The size under a picture is the copy the page is showing. Saving still gets the full-size original where there is one.

On **Instagram, X and TikTok** the gallery lists every video the site has loaded so far, in its sharpest version. On a TikTok profile that means the whole profile, as far as you've scrolled. YouTube and other sites that only stream aren't covered.

## All slides of an Instagram post

On an Instagram post with several slides, a second button (two stacked squares, with the number of slides) appears next to the save arrow. One click saves every slide, photos and videos together, without swiping through them. It works in the feed, on an opened post and on the thumbnails of a profile.

Each photo is the largest copy Instagram has and each video the sharpest. Files are numbered in the post's order: `travel_kofi_DAbcCarou01_1.jpg`, `travel_kofi_DAbcCarou01_2.mp4`… If a slide can't be saved, the message says which one.

The save arrow still saves just the slide you're on.

## Instagram story screenshots

On an Instagram story, a **camera** button appears next to the save arrow (or press `Alt + Shift + D`, no hovering needed). It saves a PNG of exactly what's in the story frame on your screen:

- the picture, or the video frame showing at that moment
- Instagram's header: profile picture, **username** of the poster, and how long ago it was posted
- everything drawn on the story: text, stickers, mentions, polls

Left out: the "Reply to…" bar at the bottom and Quick Image Saver's own buttons. Files are named like `chef_ama_story_3333…_screenshot.png`.

The screenshot is as sharp as the story is on your screen: a bigger browser window gives a bigger picture. To catch a video at a particular moment, pause the story first (Instagram's pause button, or click and hold the story).

To save the original photo or video without Instagram's header, use the save arrow as usual.

## Instagram story videos with the username

On a video story, a third button appears next to the camera (a little story with a play sign), or press `Alt + Shift + V`. It saves the **whole video**, with sound, with Instagram's header on every frame:

- the poster's profile picture, **username** and how long ago it was posted
- Instagram's soft dark shade at the top so the name stays readable on bright videos
- the same size and position as Instagram shows it, measured from the page

It starts from the sharpest copy Instagram has (often 1080p). The header has to become part of every frame, so the picture is made again inside your browser as H.264 at a high bitrate; the sound is copied exactly. A 15-second story takes a few seconds; the message at the bottom shows the progress. Files are named like `chef_ama_story_3333…_username.mp4` and play and edit anywhere (Canva, CapCut, Windows).

Text and stickers the poster put on the video are part of the video itself, so they're kept too. Interactive stickers Instagram draws on top (polls, question boxes) aren't in the file.

For a photo story, use the camera button. To save the video without the header, use the save arrow as usual.

## Instagram videos

Works on feed posts, reels, carousel posts (saves the slide you're on), stories and highlights. Videos are saved as `.mp4`, named after the account and post, e.g. `chef_ama_DAbcFeed001.mp4`, `travel_kofi_DAbcCarou01_3.mp4` (slide 3), `chef_ama_story_3333….mp4`. The "Saved" message shows the quality you got, e.g. `· 1080p`.

**Always the sharpest version.** Instagram keeps a video in several qualities. The sharpest one (often 1080p) is usually stored as two separate streams, picture and sound, which normally can't be downloaded as one file. The extension checks every quality Instagram has for the video and picks the best. If that's a split one, it joins the picture and sound into one normal `.mp4` inside your browser. Nothing is re-encoded: every frame is copied exactly, so there's no quality loss, and joining a 90-second reel takes well under a second.

How it chooses:
- the highest resolution wins;
- at the same resolution, the copy carrying more detail (higher bitrate) wins;
- among equally sharp copies, the most compatible format wins (H.264, which plays and edits everywhere, including Canva, CapCut and Windows).

If anything goes wrong while getting the sharpest copy, it falls back to the best single-file version, so a save never fails because of this.

## X (Twitter) videos

Hover a video on X (timeline, a post, a quoted post, or the full-screen video view), click the save arrow, or Alt + click it. It saves the sharpest MP4 X has for that video (often 720p or 1080p) with sound, named after the account and post, e.g. `sitcomcrave_1858000000000000999.mp4` (`_2`, `_3` for the second or third video in a post). The "Saved" message shows the quality you got.

X streams its videos, so the file address isn't on the page. The extension reads it from the data X has already loaded for your timeline. For a tab that was open before the extension started, it asks X's public embed data for that post instead. If a video still can't be found (for example from a protected account), open the post and save again.

## TikTok videos

Hover a video on TikTok (For You, Following, a profile, or an opened post), click the save arrow, or Alt + click it. It saves the sharpest copy TikTok has, **without the TikTok watermark**, with sound, named after the account and post, e.g. `samisheen_7441234567890123456.mp4`. The "Saved" message shows the quality you got (often 1080p).

**A whole profile:** open it, then **Choose images & videos… → Videos**. Use **Scroll for more** to load further back.

**From a link:** paste it in the popup (`tiktok.com/@name/video/…` or a short `vm.tiktok.com/…` link; several at once is fine). If TikTok shows the extension a check page instead of the post, it opens the post in a muted background tab for a moment and closes it again. Photo posts: open the post and use the gallery.

How it chooses: TikTok keeps each video in several qualities and two formats. The biggest picture wins; at the same size the H.264 copy wins over H.265 (H.265 doesn't open in Canva or older Windows apps); then the one carrying more detail. The watermarked "download" copy TikTok offers is never used.

TikTok streams its videos, so the extension reads the file addresses from the data TikTok has already loaded. If it hasn't seen a post yet, it reads that one post's page, the same as opening it. TikTok's file servers only answer requests that say they come from tiktok.com, so the extension adds that to its own downloads from TikTok (nothing your tabs load is changed). If a video can't be found, open the post and save again; for a tab that was open before an update, refresh it once.

## GIFs

A GIF is saved as the GIF itself. Every frame, the timing and the loop stay exactly as they are: the file is copied byte for byte, and it is never flattened into a still picture or recompressed into a JPEG, PNG or WebP.

Pages usually show a smaller or frozen copy. The extension asks for the full GIF first:

- **Giphy** — the original upload, then Giphy's full GIF, instead of a resized, still or 6-frame preview
- **Tenor** — the full-size GIF, not the tiny or medium one. Some Tenor links are web pages; those are skipped
- **Imgur** — the `.gif`, including when the page is playing the `.mp4` or `.gifv` copy
- a `.gif` address that also asks the server for a WebP or JPEG is requested as a GIF, so the server doesn't swap in a still

The "Saved" message says `· original` when that file is the GIF. If the full GIF doesn't exist, the best real GIF the site will serve is saved the same way, still without recompressing it.

Twitter keeps GIFs only as a video file. Saving one keeps that file (an `.mp4`), because turning it into a GIF would throw quality away. A GIF posted on Instagram is saved the same way, as the sharpest video Instagram has.

Instagram streams its videos, so the file address isn't on the page itself. The extension reads it from the data Instagram has already loaded for the post. If the post hasn't loaded that data yet, it asks Instagram for that one post, using your normal login. You need to be logged in to Instagram for this.

**Other websites:** videos that play from a normal file also get the save button. Streaming sites (YouTube, Netflix and similar) are not supported.

## Auto JPG (WebP, AVIF, HEIC and GIF downloads → JPG)

This used to be its own extension, Auto JPG; it's now built in. The Windows 11 Photos app can only save edits back into JPG, PNG, BMP, TIFF and JPEG XR files; other pictures can only be saved with **Save a copy**. So pictures you download in those other formats are saved as JPG instead, whether you download them with Quick Image Saver, the browser, or another extension.

| Type | What happens |
|---|---|
| **WebP**, **AVIF**, **HEIC / HEIF** (iPhone photos), still **GIF** | saved as JPG |
| GIF / WebP / AVIF that **move** | left as they are, so they keep moving |
| JPG, PNG, BMP, TIFF, `.jfif`, videos, documents | left exactly as they are |

- The JPG gets the same name, in the same folder, and replaces the original in the downloads list, so **Open file** opens the JPG.
- It converts the file you downloaded, so it's exactly the picture you got. If you've switched off *Allow access to file URLs* in Quick Image Saver's **Details**, it downloads the picture from the site again instead, and the popup says some pictures may stay unconverted.
- **Disguised files** are caught: a WebP, AVIF or HEIC that a site named `.jpg` or `.png` is checked (only its first bytes are read) and converted. Real JPGs and PNGs are never touched.
- Transparent pictures get a white background. If a picture can't be read, the original is left as it is.
- **"Save image as" outside Downloads:** you're asked where to put the JPG.
- Switch it off in the popup: **Auto JPG → Save WebP, AVIF, HEIC & GIF downloads as JPG**.

**Had Auto JPG installed?** You can remove it in `chrome://extensions` / `edge://extensions`. Until you do, it sees that Quick Image Saver is converting and stays out of the way, so nothing is converted twice.

Not converted: camera RAW files and JPEG XL, which browsers can't read.

### Hidden photo info is removed from every photo

Photos can carry hidden details: the **GPS location** where they were taken, the phone or camera model, the date and time, editing software, author names, captions and small preview copies. Anyone who gets the file can read them. So **every photo you download** (with Quick Image Saver, the browser or another extension) has that taken out:

- **JPG, PNG, WebP and GIF** (moving ones too): EXIF (location, camera, date, serial numbers, preview copies), XMP, IPTC (captions, author, place), comments, text chunks and extra data stuck on after the picture are removed. The picture isn't re-saved, so no quality is lost; frames and looping stay. Kept: the colour profile and the rotation tag, so a sideways phone photo still shows upright.
- **AVIF and HEIC/HEIF** (iPhone photos) can only be cleaned by turning them into a JPG, so they always become clean JPGs, even with JPG converting switched off.
- Pictures converted to JPG never carry any hidden info.
- The cleaned file keeps its name and replaces the original only once it has fully saved.
- **Saved somewhere else with *Save image as*:** the browser may only write outside Downloads by asking, so a Save window opens for the cleaned copy. Pick the same file and choose **Yes** to replace it. If you close the window instead, the original is kept as it was.
- Switch it off in the popup: **Auto JPG & privacy → Remove hidden photo info**.

Not cleaned: moving AVIFs (rare), BMP files (they can't hold this info), TIFF, camera RAW and JPEG XL files (browsers can't read them), and videos.

## How it gets the full-quality version

Pages usually show a smaller copy of an image. When you save, the extension gathers every copy it can find or work out, **measures the real size of each** (reading only the start of each file) and downloads **the one with the most pixels**. If two are the same size, it takes the heavier, less compressed file. Where it looks:

- **the rest of the page**: a bigger copy of the same photo in a hidden full-screen viewer, a background, a link or the link-preview picture, even under a completely different name. Photos are compared by what they show, so a lookalike shot isn't mixed in
- the largest size listed in the image's `srcset` / `<picture>` sources
- a link around the image pointing to the full-size file (galleries, lightboxes), and the real picture behind Google and Bing image results
- on Instagram: the largest copy in Instagram's own data, not the one sized for your screen
- lazy-load and "zoom" attributes (`data-src`, `data-orig-file`, `data-zoom-image`, ...)
- known thumbnail patterns: X/Twitter (`name=orig`), Pinterest (`/originals/`), Reddit (`i.redd.it`), Wikipedia/Wikimedia, Google/Blogger (`=s0`), YouTube (`maxresdefault`), Imgur, Amazon, Etsy, eBay, Medium, Shopify, Cloudinary, Substack, TMDB, TVmaze, Fandom, NBC, Wix, Squarespace, Unsplash, Next.js, Cloudflare, Jetpack, WordPress (`-300x200`, `-scaled`) and generic `?w=…&q=…` resize parameters

The message after saving shows the size you got. If a bigger version doesn't exist, it falls back to the image you see, so a save never fails because of a wrong guess. Files are named by their real format (a "photo.jpg" that is actually WebP is saved as `photo.webp`).

## Tips

- **Change the keyboard shortcut:** popup → **Change**, or go to `chrome://extensions/shortcuts`.
- **Two save buttons, or pictures saved twice?** Two copies of the extension are installed (one from before version 1.3). The popup says so; remove the one that isn't the current version in `chrome://extensions`. After an update, pages that were already open show just one button too; refresh them once if Alt + click does nothing there.
- **A Save As window opens every time?** Turn off *Ask where to save each file before downloading* in your browser's Downloads settings.
- **Some images can't be saved?** A few sites protect their image files. The extension will save the best version the site allows.
- **Instagram says "open the post and try again"?** Click into the post (or reel) so Instagram loads it, then save again.
- **Turn features off:** both the hover button and Alt+click can be switched off in the popup.

## Files

```
manifest.json      extension definition
src/resolve.js     finds the highest-quality URL for an image or GIF
src/imagesize.js   reads a picture's real size from its first bytes, picks the largest copy
src/samephoto.js   tells whether two files show the same photo, for the gallery and the save button
src/content.js     hover button, Alt+click, shortcut, toast messages
src/ig-main.js     Instagram helper: finds the video file for a post/reel/story
src/xvideo.js      reads X (Twitter) data: finds every video's MP4 copies and picks the sharpest
src/x-main.js      X helper: notes the videos in the data X loads, answers which file a video is
src/ttvideo.js     reads TikTok data: finds every copy of each video and picks the sharpest, watermark-free
src/tt-main.js     TikTok helper: notes the videos in the data TikTok loads, answers which file a video is
src/mp4mux.js      reads and writes MP4 files; joins separate picture + sound streams (lossless)
src/storyburn.js   puts the story header (picture, username, time) on every frame of a video
src/autojpg.js     Auto JPG: spots WebP/AVIF/HEIC/GIF downloads and swaps in a JPG; swaps in cleaned photos
src/stripmeta.js   removes hidden photo info (location, camera, date) from JPG, PNG, WebP and GIF without re-saving
src/jpg-offscreen.js  Auto JPG: does the converting (in the hidden helper page)
lib/heic-to.js     HEIC decoder (heic-to 1.6.7 / libheif, LGPL-3.0, see lib/)
offscreen/         hidden helper page that picks the sharpest copy and joins it
src/background.js  checks candidates, downloads, checks for updates
gallery/           the page for choosing images and videos to save in bulk
popup/             toolbar popup (settings, save all, TikTok links, updates)
icons/             toolbar icons
updater/           auto-update helper (Windows PowerShell, started by the extension)
Turn on auto-update.bat   one-time setup for auto-update
```

## Publishing a new version

Auto-update follows the `main` branch. To ship an update: raise `"version"` in `manifest.json` (e.g. `1.3.0` → `1.3.1`) and push to `main`. Every installed copy picks it up within 3 hours, or right away with **Check for updates**. Only push finished, tested versions to `main`.
