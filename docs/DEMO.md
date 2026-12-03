# RoadTrack: Demo script (3–5 minutes)

The script for the live demo and the screen recording. It covers the landing page, the panel scenario (P1–P4) and Variant B from revocation through rework and resolution, on the seeded demo data.

**Where to run it:**
- **Live:** https://roadtrack-rfi-management.vercel.app, password `RoadTrack-gx2ed6zy` for every account. Open the site a minute early: the free API sleeps after 15 idle minutes.
- **Local:** `docker compose up --build`, then http://localhost:8080, password `roadtrack-dev-only`.

**Recording.** `RoadTrack-demo.webm` (4 min 17 s, 1280×800, captions on screen) records exactly this script, run in Chromium against the live site on 2026-12-03. It is a large binary, so it is **not committed**; it is handed over with the submission and can be regenerated at any time ([Re-recording](#re-recording)).

## Before you start
- Start from fresh seed data, because the demo changes data. Locally: `docker compose down -v && docker compose up --build`. Live: reset as in [DEPLOYMENT.md](DEPLOYMENT.md#notes).
- Open two browser windows (the second, or a private window, is for step P4).
- Warm up: sign in once and open the dashboard so the first pages load instantly.

## Script

| Time | Who | Do | Say / what the panel sees |
|---|---|---|---|
| 0:00 | — | Landing page: scroll through the layers, Variant B and *Demo access* | "Approved RFIs are the only source of progress. Six layers, bottom to top; a layer starts on a stretch only once the layer below is approved over all of it." |
| 0:20 | `contractor.alpha@roadtrack.local` (Arjun), via *Sign in as Arjun* | *Raise RFI*: PKG-1, **WMM**, **10+000 to 11+000**, *Save & submit* | Refused: **"GSB not approved on 10+500 to 10+700"**. The draft is kept. **(P2)** |
| 0:35 | Arjun | Open the draft, *Edit draft*, change *To* to **10+500**, *Save & submit* | Status **Submitted**. |
| 0:45 | `engineer1@roadtrack.local` (Esha) | *Schedule inspection* → *Record inspection* (notes) → *Approve part* **10+000 to 10+300**, reason | **Partly approved**; revision **PKG-1/WMM/0001/R1** for 10+300–10+500 under *Revisions*. **(P1)** |
| 1:10 | `pm@roadtrack.local` (Prakash) | *Dashboard*, PKG-1 | WMM card: **0.3 km done**, from approvals only. **(P3)** |
| 1:20 | Esha (window 1) and `engineer2@roadtrack.local` (Ravi, window 2) | **PKG-1/EMBANKMENT/0002**: schedule and inspect; then *Approve* → *Confirm approval* in both windows at once | One window: **Approved**. The other: **"Someone else acted on this RFI first. Already approved by Esha Engineer at … IST."**, and the RFI reloads. **(P4)** |
| 1:45 | `engineer3@roadtrack.local` (Meera) | PKG-2: **PKG-2/SUBGRADE/0001** → *Revoke approval* 5+600 to 5+800, lab ref `LAB/PKG-2/SG/0231`, reason → *Preview impact* | **Variant B.** Before anything is written: Subgrade becomes Partly approved, rework draft `/R1`, **4 approvals above put at risk** (GSB, WMM, DBM, BC), km per layer before → after (−0.2 km each). |
| 2:00 | Meera | *Confirm revocation*, then *Risk flags* | The new at-risk flags, each with *Clear* and *Revoke*. |
| 2:15 | Prakash | *Dashboard* PKG-2, then *Strip view* 4+000–8+500 | GSB, WMM and DBM show **At risk** and lower km done: progress dropped to match. On the strip: revoked (dark red), at risk (hatched). |
| 2:35 | `contractor.beta@roadtrack.local` (Bina) | Open **PKG-2/SUBGRADE/0001/R1** (the rework draft) → *Submit for inspection* | Rework submitted. |
| 2:45 | Meera | Schedule, inspect, *Approve* the rework | **Approved**: Subgrade is certified again on 5+600–5+800. |
| 2:55 | Meera | *Risk flags*: *Clear flag* on GSB, WMM, DBM, BC for 5+600–5+800, bottom up, each with a note | Each clear is allowed only once the layer below is certified again. |
| 3:10 | Prakash | *Dashboard* PKG-2 | GSB back to **0.8 km**, no longer at risk; planned vs actual, days behind and stuck stretches update. (WMM and DBM keep an *At risk* badge from the seed's own, still unresolved revocation on 5+200–5+400.) |
| 3:20 | Prakash | *Strip view* with *As of* = **15 Nov 2026 12:00** | History replay: the strip as it stood before any revocation. |
| 3:30 | Prakash | *Audit* | Who, what, old value, new value, when, for every change. End. |

Timing: about 4 minutes live; the times above are approximate (the recording runs 4:17 because the free API answers more slowly). If time is short, skip the strip at 2:15.

## If something goes wrong live
- **The refusal text differs:** the data is not fresh, because someone already raised WMM on PKG-1. Reset it (above).
- **P4 shows success in both windows:** the clicks were not simultaneous, so the second click saw the new state. The button is gone in the second window, which is the same guarantee. Repeat on another inspected RFI, or show the recorded version.
- **The live site is slow to answer:** the free API is waking up; wait about a minute.
- **Fallback:** play the recording.

## Re-recording

The demo above is scripted with Playwright in [`tools/demo/demo.mjs`](../tools/demo/demo.mjs). It drives a real Chromium and records the video with on-screen captions. It also writes `evidence.json` with what each screen showed: the refusal text, the WMM card, both P4 messages, the impact preview, the dashboard after the revocation, the rework number and the dashboard after resolution.

```bash
cd tools/demo
npm install && npx playwright install chromium
node demo.mjs out/demo http://localhost:8080             # fresh local stack → out/demo/roadtrack-demo.webm, evidence.json
node review.mjs out/review http://localhost:8080         # screenshots + axe accessibility report (report.json)
# against the live site (fresh seed data first):
ROADTRACK_DEMO_PASSWORD=RoadTrack-gx2ed6zy node demo.mjs out/demo https://roadtrack-rfi-management.vercel.app
```

Evidence from the recorded run on the live site (2026-12-03, fresh seed):
- **P2:** "Draft PKG-1/WMM/0001 was saved but could not be submitted. GSB not approved on 10+500 to 10+700"
- **P3:** "WMM 0.3 km done (certified) of 20 km · Approved 0.3 km · At risk 0 km"
- **P4:** browser 1 "Approved"; browser 2 "Someone else acted on this RFI first. Already approved by Esha Engineer at … IST."
- **Variant B preview:** "Approvals above put at risk (4) … SUBGRADE 1 km → 0.8 km, GSB 0.8 → 0.6, WMM 0.8 → 0.6, DBM 0.6 → 0.4"
- **After the revocation:** "GSB ⚠ At risk 0.6 km done · Approved 0.8 km · At risk 0.2 km"
- **Rework:** PKG-2/SUBGRADE/0001/R1 submitted, inspected and approved
- **After resolution:** "GSB 0.8 km done · Approved 0.8 km · At risk 0 km"
