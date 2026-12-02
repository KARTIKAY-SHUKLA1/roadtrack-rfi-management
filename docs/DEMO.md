# RoadTrack: Demo script (3–5 minutes)

The script for the live demo and the screen recording. It covers the panel scenario (P1–P4) and Variant B, on the seeded demo data (`docker compose up --build`, http://localhost:8080). All passwords are `roadtrack-dev-only`.

**Recording.** A 4 min 02 s recording of exactly this script was made in Chromium on 2026-12-03 (`roadtrack-demo.webm`, 1280×800, captions on screen). It is a large binary, so it is **not committed**. It is handed over with the submission, and it can be regenerated at any time; see [Re-recording](#re-recording).

## Before you start
- Start from a fresh database (`docker compose down -v && docker compose up --build`); the demo changes data.
- Open two browser windows (the second, or a private window, is for step P4).
- Warm up: sign in once and open the dashboard so the first page loads instantly.

## Script

| Time | Who | Do | Say / what the panel sees |
|---|---|---|---|
| 0:00 | — | Sign-in page | "RoadTrack: approved RFIs are the only source of progress. Layer order is enforced on the server along the chainage." |
| 0:10 | — | — | "PKG-1 is the panel baseline: GSB is approved on 10+000–10+500 and 10+700–11+000." **(P1)** |
| 0:20 | `contractor.alpha@roadtrack.local` | *RFIs → Raise RFI*: PKG-1, **WMM**, **10+000 to 11+000**, *Save & submit* | Refused: **"GSB not approved on 10+500 to 10+700"**. The draft is kept. **(P2)** |
| 0:45 | contractor | *Open draft → Edit draft*, To = **10+500**, *Save & submit* | Status **Submitted**. |
| 1:05 | `engineer1@roadtrack.local` (Esha) | Open the WMM RFI: *Schedule inspection* (any time) → *Record inspection* (notes) → *Approve part* **10+000 to 10+300**, reason | Status **Partly approved**; revision **PKG-1/WMM/0001/R1** for 10+300–10+500 appears under *Revisions*. |
| 1:45 | `pm@roadtrack.local` | *Dashboard*, PKG-1 | WMM card: **0.3 km done**. **(P3)** Then *Strip view* 9+500–11+500: layers down, chainage across, coloured by status. |
| 2:15 | Esha (window 1) | Open **PKG-1/EMBANKMENT/0002** (12+000–12+500): schedule, record inspection | Status **Inspected**. |
| 2:30 | `engineer2@roadtrack.local` (Ravi, window 2) | Open the same RFI. In both windows press *Approve*, then *Confirm approval* at the same moment | One window shows **Approved**. The other: **"Someone else acted on this RFI first. Already approved by … at … IST."**, and the RFI reloads. Nothing is approved twice. **(P4)** |
| 2:55 | `engineer3@roadtrack.local` (Meera) | PKG-2: open **PKG-2/SUBGRADE/0001** → *Revoke approval*: 5+600 to 5+800, lab ref `LAB/PKG-2/SG/0231`, reason → *Preview impact* | **Variant B.** Before anything is written: Subgrade becomes Partly approved, a rework draft `/R1`, **4 approvals above put at risk** (GSB, WMM, DBM, BC), km per layer before → after (−0.2 km each). |
| 3:20 | Meera | *Confirm revocation*, then *Risk flags* | The new at-risk flags, with *Clear* (allowed once the layer below is re-approved) and *Revoke*. |
| 3:35 | `pm@roadtrack.local` | *Dashboard* PKG-2 | GSB, WMM, DBM show **At risk** and lower km done: progress dropped to match. |
| 3:45 | pm | *Strip view* PKG-2, 4+000–8+500; then set *As of* = **15 Nov 2026 12:00** | Revoked (dark red) and at-risk (hatched) stretches; the history replay shows the strip before any revocation. |
| 4:00 | pm | *Audit* | Who, what, old value, new value, when, for every change. End. |

Timing: about 4 minutes. If time is short, skip the strip window at 1:45.

## If something goes wrong live
- **The refusal text differs:** the database is not fresh, because someone already raised WMM on PKG-1. Run `docker compose down -v` and restart.
- **P4 shows success in both windows:** the clicks were not simultaneous, so the second click saw the new state. The button is gone in the second window, which is the same guarantee. Repeat on another inspected RFI, or show the recorded version.
- **Fallback:** play the recording.

## Re-recording

The demo above is scripted with Playwright in [`tools/demo/demo.mjs`](../tools/demo/demo.mjs). It drives a real Chromium and records the video with on-screen captions. It also writes `evidence.json` with what each screen showed (the refusal text, the WMM card, both P4 messages, the impact preview, the dashboard after revocation).

```bash
docker compose down -v && docker compose up --build -d   # fresh demo data on http://localhost:8080
cd tools/demo
npm install && npx playwright install chromium
node demo.mjs out/demo http://localhost:8080             # → out/demo/roadtrack-demo.webm, evidence.json
node review.mjs out/review http://localhost:8080         # screenshots + axe accessibility report (report.json)
```

Evidence recorded on 2026-12-03 (fresh seed):
- **P2:** "Draft PKG-1/WMM/0001 was saved but could not be submitted. GSB not approved on 10+500 to 10+700"
- **P3:** "WMM 0.3 km done (certified) of 20 km · Approved 0.3 km · At risk 0 km"
- **P4:** browser 1 "Approved"; browser 2 "Someone else acted on this RFI first. Already approved by Esha Engineer at 00:33:39 IST."
- **Variant B preview:** "Approvals above put at risk (4) … SUBGRADE 1 km → 0.8 km, GSB 0.8 → 0.6, WMM 0.8 → 0.6, DBM 0.6 → 0.4"
- **After the revocation:** "GSB ⚠ At risk 0.6 km done · Approved 0.8 km · At risk 0.2 km"
