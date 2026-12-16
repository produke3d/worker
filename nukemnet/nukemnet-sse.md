Add REALTIME syncing of NukemNet proDuke demos to my GitHub repository: as soon as a proDuke demo
is uploaded (or deleted) on NukemNet, run my existing "Sync NukemNet demos" workflow
(.github/workflows/sync-nukemnet-demos.yml, set up earlier; it already supports
workflow_dispatch and does the actual downloading with its own cursor).

## The live feed
NukemNet publishes changes as Server-Sent Events at:

  GET https://nukemnet.com/api/demos/events?execId=produke

- Pull-only: NukemNet never calls my repo. Something on my side keeps this connection open.
- Events (each has `id:` = an increasing sequence number):
  - `event: upload`, data = the demo as JSON (md5, filename, url, gameId, execId, players, ...)
  - `event: delete`, data = {"md5", "gameId", "execId", "deletedAt"}
  - `event: synced`, data = {"lastEventId": N}: sent once after any replay; live events follow.
- Resuming: send the `Last-Event-ID` header (or `?lastEventId=N`) and it replays exactly the events
  missed since then, then continues live. `?since=<ms>` replays changes after a time instead.
- `execId=produke` limits the feed to proDuke demos of every Duke edition (deletions included);
  `gameId=` can filter by game too.
- A `: ping` comment arrives every 25 seconds; no data for ~90 s means the connection is dead.
  The server suggests reconnecting after 5 s (`retry: 5000`).
- At most 5 open feed connections per IP address. No CORS headers (meant for scripts/servers).

## Why a separate listener
A GitHub Actions job cannot hold a connection open forever (6-hour job limit), so the listener runs
somewhere always-on and calls GitHub's API to start the sync workflow. It waits 20 s after the last
event before triggering, so a burst of uploads becomes a single run, and it triggers one catch-up
run when it starts. The 30-minute schedule in the sync workflow stays as a safety net.

Save this as scripts/nukemnet_demo_listener.py (Python 3, standard library only, tested against the
live feed):

```python
#!/usr/bin/env python3
"""Follows NukemNet's live demo feed (proDuke demos only) and triggers a GitHub Actions workflow
whenever one is uploaded or deleted.

Standard library only. Configuration (environment variables):
  DISPATCH_TOKEN    token allowed to run workflows: a fine-grained token with "Actions: Read and
                    write" on the repo, or the workflow's own GITHUB_TOKEN (omit for a dry run)
  DISPATCH_REPO     owner/repo
  DISPATCH_WORKFLOW workflow file name, default sync-nukemnet-demos.yml
  DISPATCH_REF      branch to run it on, default main
  FEED_FILTER       feed query string, default execId=produke
  STATE_FILE        where the last event id is kept, default ./nukemnet-feed-state
  DEBOUNCE_SECONDS  wait this long after the last event before triggering, default 20
"""
import json, os, sys, threading, time, urllib.error, urllib.request

FEED = "https://nukemnet.com/api/demos/events?" + os.environ.get("FEED_FILTER", "execId=produke")
TOKEN = os.environ.get("DISPATCH_TOKEN", "")
REPO = os.environ.get("DISPATCH_REPO", "")
WORKFLOW = os.environ.get("DISPATCH_WORKFLOW", "sync-nukemnet-demos.yml")
REF = os.environ.get("DISPATCH_REF", "main")
STATE_FILE = os.environ.get("STATE_FILE", "nukemnet-feed-state")
DEBOUNCE = float(os.environ.get("DEBOUNCE_SECONDS", "20"))

def log(*a): print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)

def load_last_id():
    try: return open(STATE_FILE).read().strip() or None
    except FileNotFoundError: return None

def save_last_id(value):
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w") as f: f.write(value)
    os.replace(tmp, STATE_FILE)

def dispatch():
    if not TOKEN or not REPO:
        log("dry run: would trigger", WORKFLOW); return True
    req = urllib.request.Request(
        f"https://api.github.com/repos/{REPO}/actions/workflows/{WORKFLOW}/dispatches",
        data=json.dumps({"ref": REF}).encode(), method="POST",
        headers={"Authorization": f"Bearer {TOKEN}", "Accept": "application/vnd.github+json",
                 "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "nukemnet-demo-listener"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r: log("triggered", WORKFLOW, "HTTP", r.status); return True
    except urllib.error.HTTPError as e:
        log("dispatch failed: HTTP", e.code, e.read()[:300].decode(errors="replace")); return False
    except Exception as e:
        log("dispatch failed:", e); return False

class Debouncer:
    """Runs `fn` once, DEBOUNCE seconds after the last `poke`, so a burst of uploads is one run."""
    def __init__(self, fn): self.fn, self.timer, self.lock = fn, None, threading.Lock()
    def poke(self):
        with self.lock:
            if self.timer: self.timer.cancel()
            self.timer = threading.Timer(DEBOUNCE, self.fire); self.timer.daemon = True; self.timer.start()
    def fire(self):
        if not self.fn():  # retry later if GitHub refused (e.g. rate limit)
            with self.lock: self.timer = threading.Timer(300, self.fire); self.timer.daemon = True; self.timer.start()

def follow(debouncer):
    # With a saved event id the feed replays only what was missed. Without one, follow new events
    # only: the sync workflow keeps its own cursor and catches up on the run triggered at startup.
    last_id = load_last_id()
    headers = {"Accept": "text/event-stream", "User-Agent": "nukemnet-demo-listener"}
    if last_id: headers["Last-Event-ID"] = last_id
    log("connecting", FEED, "after event " + last_id if last_id else "(new events only)")
    url = FEED
    retry = 5.0
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=90) as stream:
        event, data, event_id = "message", [], None
        for raw in stream:  # the server pings every 25 s, so the 90 s read timeout means a dead connection
            line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
            if line == "":
                if data or event_id:
                    payload = json.loads("\n".join(data)) if data else None
                    if event in ("upload", "delete"):
                        log(event, (payload or {}).get("md5"), (payload or {}).get("filename", ""))
                        debouncer.poke()
                    elif event == "synced":
                        log("caught up at event", (payload or {}).get("lastEventId"))
                    if event_id: save_last_id(event_id)
                    elif event == "synced" and (payload or {}).get("lastEventId") is not None:
                        save_last_id(str(payload["lastEventId"]))
                event, data, event_id = "message", [], None
            elif line.startswith(":"):
                continue
            else:
                field, _, value = line.partition(":")
                value = value[1:] if value.startswith(" ") else value
                if field == "event": event = value
                elif field == "data": data.append(value)
                elif field == "id": event_id = value
                elif field == "retry" and value.isdigit(): retry = int(value) / 1000
    return retry

def main():
    debouncer = Debouncer(dispatch)
    debouncer.poke()  # one catch-up run at startup, for anything uploaded while this was not running
    backoff = 5.0
    while True:
        try:
            backoff = follow(debouncer)
            log("feed closed; reconnecting")
        except Exception as e:
            log("feed error:", e); backoff = min(backoff * 2, 300)
        time.sleep(backoff)

if __name__ == "__main__":
    try: main()
    except KeyboardInterrupt: sys.exit(0)
```

## Option A (recommended): run it on an always-on machine (VPS, home server, Raspberry Pi)
1. Create a fine-grained personal access token (GitHub → Settings → Developer settings →
   Fine-grained tokens): only this repository, Repository permissions → Actions: Read and write.
   Nothing else is needed.
2. Try it once without a token (dry run): `python3 scripts/nukemnet_demo_listener.py`. It should
   print "connecting ... execId=produke", "caught up at event N", then "dry run: would trigger".
3. Run it as a service, for example systemd. /etc/nukemnet-listener.env (chmod 600):
     DISPATCH_TOKEN=<the token>
     DISPATCH_REPO=<owner>/<repo>
     DISPATCH_REF=main
     STATE_FILE=/var/lib/nukemnet-listener/state
   /etc/systemd/system/nukemnet-listener.service:
     [Unit]
     Description=NukemNet proDuke demo listener
     After=network-online.target
     Wants=network-online.target
     [Service]
     EnvironmentFile=/etc/nukemnet-listener.env
     StateDirectory=nukemnet-listener
     ExecStart=/usr/bin/python3 /opt/nukemnet-listener/nukemnet_demo_listener.py
     Restart=always
     RestartSec=10
     DynamicUser=yes
     [Install]
     WantedBy=multi-user.target
   Then: `systemctl daemon-reload && systemctl enable --now nukemnet-listener` and watch it with
   `journalctl -u nukemnet-listener -f`.
   (Docker works too: run it in python:3-slim with the same environment variables, a volume for
   STATE_FILE, and --restart=always.)

## Option B: GitHub only, no server (PUBLIC repositories only)
Public repos get free Actions minutes, so a listener job can run back to back. (In a private repo
this would burn ~43,000 minutes a month, far above the free quota; use Option A there.) Add
.github/workflows/nukemnet-listener.yml:

```yaml
name: NukemNet live listener
on:
  schedule: [{ cron: "0 */6 * * *" }]
  workflow_dispatch: {}
permissions: { actions: write, contents: read }
concurrency: { group: dmo-listener, cancel-in-progress: false }
jobs:
  listen:
    runs-on: ubuntu-latest
    timeout-minutes: 355
    steps:
      - uses: actions/checkout@v4
      - name: Follow the feed for ~5h50m, triggering the sync workflow on changes
        env:
          DISPATCH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          DISPATCH_REPO: ${{ github.repository }}
          DISPATCH_REF: ${{ github.ref_name }}
        run: timeout 21000 python3 scripts/nukemnet_demo_listener.py || [ $? -eq 124 ]
```
The built-in GITHUB_TOKEN may start workflow_dispatch runs (GitHub allows that exception). Each run
starts with a catch-up trigger, so gaps between runs are covered. Start it once from the Actions tab
after committing.

## Then verify
1. The listener log shows "caught up at event N" shortly after starting.
2. A "Sync NukemNet demos" run appears in the Actions tab within about 20-30 seconds of the
   listener starting (the catch-up run), and again after each new proDuke upload.
3. Stop and restart the listener: it resumes from its saved event id without triggering for
   events it already handled (apart from the startup catch-up run).
