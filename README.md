# WoW Forever Talent Lab

A talent calculator and theorycrafting site for **WoW Forever** (World of Warcraft: Forever). It works like a normal talent calculator, and it also lets you edit the trees: change a talent's text, move it to another slot, swap its icon, add or delete talents. Then you can share the result as a link.

It's plain HTML/CSS/JS with no build step, so it runs on GitHub Pages as-is.

## Put it on GitHub Pages

1. Upload everything in this folder to your repository (replace the old files).
2. **Settings → Pages →** Source: *Deploy from a branch*, Branch: `main`, folder `/ (root)`.
3. Done. The site loads each class's talents and spellbook **live from talentsforever.com**, so it always compares against their current WoW Forever data. No data files needed.

### Optional: pin a snapshot of the data

If you'd rather the site use a fixed copy (so talentsforever updates don't shift things under your edits), put `data/<class>.json` files in the repo. A file there wins over the live data.

- Locally: `node tools/fetch-data.mjs` (Node 18+) or `powershell -ExecutionPolicy Bypass -File tools\fetch-data.ps1`, then commit `data/`.
- On GitHub: the web uploader skips hidden folders, so create the workflow by hand. Use **Add file → Create new file**, name it `.github/workflows/update-data.yml`, and paste in the file from this folder. Then go to **Actions → Update talent data → Run workflow**.

## Public builds (Browse builds / Publish)

Players can publish builds (with their talent edits) and give them a thumbs up. Builds are stored in a free [Supabase](https://supabase.com) database.

1. Create a free Supabase account and a new project (any name and region; save the database password somewhere).
2. In the project, open **SQL Editor → New query**, paste everything from `supabase/schema.sql`, and click **Run**.
3. Open **Project Settings → API** (or the **Connect** button) and copy the **Project URL** and the **anon / publishable** key.
4. Put them in `js/config.js` and commit. The anon key is meant to be public; never put the `service_role` / secret key in the site.

Visitors need no account: one thumbs up per build per browser. To remove spam, delete the row in Supabase's **Table Editor → builds**.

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
- **Icons:** click the big icon to open the icon picker. It starts with this class's icons; *All classes* shows every icon from all nine classes (talents, spells, racials). The filter box narrows the list down.
- The grid is fixed at 7 rows × 4 columns, like the game.
- Click an empty slot with nothing selected to create a new talent. Del deletes, Ctrl+D duplicates, Esc deselects.
- Ctrl+Z / Ctrl+Y undo and redo every edit.
- Edited talents get a purple dot and new ones get a blue dot.

**Abilities** (below the trees)
- Every spell the class trains, one card per spell at its highest rank, grouped by spellbook tab. Hover a card for the full tooltip.
- Click one to edit its name, icon, rank, level, tooltip lines (cost, range, cast time) and description. Use *+ Add ability* to add new ones.

**Changed from WoW Forever** (window on the right)
- Lists every difference from the original talentsforever data: moved, renamed, new icon, rank changes, and old → new text. It covers talents and abilities.
- Click an entry to jump to it. *Copy* gives a plain-text changelog.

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
data/<class>.json          optional pinned data (otherwise loaded live)
data/example.json          made-up example class
tools/fetch-data.mjs|.ps1  download talent data
.github/workflows/update-data.yml   "Update talent data" button on GitHub
```

Data format per talent: `name`, `max`, `row`, `col` (1-based), `icon` (Wowhead icon name), `desc` (one string per rank), optional `req` (name of the talent in the same tree that must be maxed), `passive`. Other fields (like `classic`) are kept untouched.

## Credits

Talent data from [talentsforever.com](https://talentsforever.com/), licensed CC BY 4.0. Keep that credit (it's in the page footer) if you publish the site. Icons load from Wowhead's icon CDN. Unofficial fan project, not affiliated with Blizzard.
