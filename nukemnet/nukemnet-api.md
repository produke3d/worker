Set up my GitHub repository to automatically mirror the proDuke demo recordings that players
share on NukemNet, including every proDuke demo that already exists (a one-time backfill), and
then keep it in sync with new uploads.

## The source (public, read-only, no auth)
NukemNet exposes its demo catalogue at https://nukemnet.com/api/demos. It is meant for scripts and
servers (it sends no CORS headers, so a web page on another site cannot call it). It is pull-only:
NukemNet never calls or notifies my repo, so the repo polls it.

- GET https://nukemnet.com/api/demos?execId=produke&since=<ms>&limit=200
  Returns proDuke demos uploaded AFTER `since` (milliseconds since 1970, exclusive), oldest upload
  first. `execId=produke` covers proDuke recordings of every Duke Nukem 3D edition (gameId
  duke3d, duke3d_registered, duke3d_shareware). `since=0` returns everything (the backfill).
  Response: {"items":[...], "total":N, "limit":200, "offset":0}.
- Each item has: md5 (stable unique id, the file's MD5), createdAt (upload time in ms, used as the
  cursor), url (direct download from storage.nukemnet.com), filename, gameId, execId, map, mode,
  players[], scores[], durationSeconds, recordedAt, size, format, formatId, formatVersion,
  formatRecognized, uploader.
- Also available: /api/demos/games (counts per game/executable), /api/demos/<md5>, and a live
  feed at /api/demos/events (Server-Sent Events; see the separate realtime setup).
- Files are at most 64 MB, so plain git works (GitHub's per-file limit is 100 MB).
  Do NOT use Git LFS: its free quota is small and nothing here needs it.

## What to build
A GitHub Actions workflow at .github/workflows/sync-nukemnet-demos.yml that:
1. Runs every 30 minutes, and on manual dispatch (workflow_dispatch, which the realtime listener
   also uses to trigger it).
2. Reads the cursor from .dmo-cursor (missing file = 0, which performs the backfill).
3. Pages through /api/demos?execId=produke&since=<cursor>&limit=200 until a page comes back empty,
   advancing the cursor to the last item's createdAt after each item.
4. For each demo, saves dmo/<gameId>/<md5>/<filename> plus dmo/<gameId>/<md5>/meta.json (the
   item's JSON). Skips any md5 folder that already exists, so re-runs and the backfill are safe.
5. Writes the new cursor to .dmo-cursor and commits only if something changed.
6. Fails fast if a download fails (so the cursor never skips a demo).

If the repo ALREADY has some of these demo files in a different layout, first check their MD5s and
skip those md5s, instead of downloading duplicates.

Use this workflow (tested against the live API):

```yaml
name: Sync NukemNet demos
on:
  schedule: [{ cron: "*/30 * * * *" }]
  workflow_dispatch: {}
permissions: { contents: write }
concurrency: { group: dmo-sync, cancel-in-progress: false }
jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Download new proDuke demos
        run: |
          set -euo pipefail
          command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }
          since=$(cat .dmo-cursor 2>/dev/null || echo 0)
          while :; do
            page=$(curl -fsS "https://nukemnet.com/api/demos?execId=produke&since=$since&limit=200")
            count=$(jq '.items | length' <<<"$page")
            [ "$count" -eq 0 ] && break
            while read -r d; do
              md5=$(jq -r .md5 <<<"$d"); dir="dmo/$(jq -r .gameId <<<"$d")/$md5"
              if [ ! -d "$dir" ]; then
                mkdir -p "$dir"
                curl -fsSL "$(jq -r .url <<<"$d")" -o "$dir/$(jq -r .filename <<<"$d")"
                jq . <<<"$d" > "$dir/meta.json"
              fi
              since=$(jq -r .createdAt <<<"$d")
            done < <(jq -c '.items[]' <<<"$page")
          done
          echo "$since" > .dmo-cursor
      - name: Commit
        run: |
          git config user.name "dmo-sync"
          git config user.email "dmo-sync@users.noreply.github.com"
          git add -A dmo .dmo-cursor
          git diff --cached --quiet || { git commit -m "Sync NukemNet proDuke demos"; git push; }
```

## Repository settings to check
- Settings → Actions → General → Workflow permissions: "Read and write permissions" (needed if the
  repo or organisation defaults to read-only; the workflow's `permissions: contents: write` alone
  is not enough in that case).
- If the default branch is protected against direct pushes, allow the workflow to push (or adapt
  it to open a pull request instead).

## Then verify
1. Commit the workflow, open the Actions tab, and run "Sync NukemNet demos" manually.
2. Confirm dmo/ contains every demo listed at https://nukemnet.com/api/demos?execId=produke&since=0
   (compare the count with that response's "total"; it may be 0 until the first proDuke demo is
   shared), each with its meta.json, and that .dmo-cursor holds the newest createdAt.
3. Run it again: it should find nothing new and make no commit.

## Good to know
- GitHub may start scheduled runs late, so with polling alone expect new uploads within about
  30-60 minutes. For updates within seconds, also set up the realtime listener (separate prompt),
  which triggers this workflow whenever a proDuke demo is uploaded or deleted.
- GitHub pauses scheduled workflows in public repos after 60 days without activity; the sync's own
  commits count as activity, but re-enable it if a quiet stretch pauses it.
- Uploaders can delete their demos on NukemNet. This mirror keeps deleted demos. To mirror
  deletions too, remove dmo/*/<md5> folders whose md5 no longer appears in
  /api/demos?execId=produke&since=0 (or act on the live feed's `delete` events).
