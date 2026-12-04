# Talent Lab

A talent theorycrafting site for **WoW Forever**. It works like a normal talent calculator, and it also lets you edit the trees: change a talent's text, move it to another slot, swap its icon, add or delete talents. Then you can share the result as a link.

It's plain HTML/CSS/JS with no build step, so it runs on GitHub Pages as-is.

## Put it on GitHub Pages

1. Create a new repository on GitHub (for example `talent-lab`) and upload everything in this folder, including the hidden `.github` folder and `.nojekyll`.
   - With git: `git init && git add . && git commit -m "Talent Lab" && git branch -M main && git remote add origin https://github.com/<you>/talent-lab.git && git push -u origin main`
2. **Settings → Pages →** Source: *Deploy from a branch*, Branch: `main`, folder `/ (root)` → Save.
3. **Get the talent data:** go to **Actions → Update talent data → Run workflow**. It downloads every class from talentsforever.com into `data/` and commits the files. Pages then redeploys on its own.
   - If Actions are disabled on the repo, enable them under the Actions tab first.
   - Or run it locally and commit `data/`: `node tools/fetch-data.mjs` (Node 18+), or on Windows without Node: `powershell -ExecutionPolicy Bypass -File tools\fetch-data.ps1`
4. Your site is live at `https://<you>.github.io/talent-lab/`.

Until the data is in, only the **Example** class (made-up talents) has trees.

## Run it locally

Browsers block loading the JSON files when you open `index.html` straight from disk, so start a tiny server in the folder:

```
npx serve .          # or
python -m http.server 8000
```

then open http://localhost:3000 (or :8000).

## Using it

**Build mode** (key `B`)
- Left-click: add a point · Right-click or Shift+click: remove a point · Long-press on touch shows the tooltip
- Rows unlock every 5 points in a tree; an arrow means the talent above must be maxed
- Level box sets the point cap (1 point per level from 10)

**Edit mode** (key `E`)
- Click a talent → the editor panel opens: name, icon, ranks, requirement, passive/active, and one text box per rank
- **Quick fill:** write the text once with `{2/4/6/8/10}` where the number changes per rank, then press Fill. *Make template* does the reverse from the current text.
- **Move:** select a talent and click an empty slot, or drag & drop (dropping on another talent swaps them; works across trees). Arrow keys nudge it one slot. Alt+click another talent to swap.
- **Icons:** click the big icon to search all icons used by the class, or type any in-game icon name (e.g. `spell_shadow_shadowbolt`). Custom images: put them in `icons/` and use `icons/my_icon.png`.
- Click an empty slot with nothing selected to create a new talent. Del deletes, Ctrl+D duplicates, Esc deselects.
- Ctrl+Z / Ctrl+Y undo and redo every edit.
- Edited talents get a purple dot and new ones get a blue dot. The **Changes from original** panel lists everything you changed. *More → Copy list of changes* gives a plain-text changelog.

**Saving & sharing**
- Everything saves automatically in your browser, per class.
- **Copy link** puts the build *and* your edits (compressed) into the URL, so others see your version of the trees.
- *More → Save theorycraft…* keeps named snapshots (edits + build) you can switch between.
- *More → Download class JSON* exports the edited trees in the same format as `data/<class>.json`. Commit it over the original file to make your edits the site's default for everyone.
- *More → Import class JSON…* loads a file (for example one a friend exported) for that class, in your browser only.

## Files

```
index.html                 page
css/style.css              styling
js/app.js                  all the logic
data/classes.json          class list (id, name, color, icon)
data/<class>.json          talent data, talentsforever.com export format
data/example.json          made-up example class
icons/                     your own icon images (optional)
tools/fetch-data.mjs|.ps1  download talent data
.github/workflows/update-data.yml   "Update talent data" button on GitHub
```

Data format per talent: `name`, `max`, `row`, `col` (1-based), `icon` (Wowhead icon name), `desc` (one string per rank), optional `req` (name of the talent in the same tree that must be maxed), `passive`. Other fields (like `classic`) are kept untouched.

## Credits

Talent data from [talentsforever.com](https://talentsforever.com/), licensed CC BY 4.0. Keep that credit (it's in the page footer) if you publish the site. Icons load from Wowhead's icon CDN. Unofficial fan project, not affiliated with Blizzard.
