# Forwarded receipts become an expense report in Google Sheets, with 0 silent errors on 30 test documents

![Demo: a forwarded receipt becomes rows in Google Sheets, and a low-confidence field is flagged in Review with its reason](assets/demo.gif)

[70-second video](assets/demo.mp4) · [screenshots](assets/) · [Português](README.pt-BR.md)

## The problem

After every trip, someone retypes each receipt and invoice into a spreadsheet, and someone else still checks every line. Automating it is easy; trusting it is not, because an extraction error nobody notices is worse than typing.

## Results

Measured on 30 synthetic documents (6 of them hard on purpose, 240 fields in all) with **Claude Opus 5.5**, effort medium, confidence threshold **0.80**, on 2026-12-11. Source: [`eval/results/2026-12-11-claude-opus-5-5.json`](eval/results/2026-12-11-claude-opus-5-5.json). Reproduce with `npm run eval`.

| Metric | Result |
| --- | --- |
| Fields correct without correction | 240 / 240 (100%) |
| Silent errors (wrong field, high score, not sent to review) | 0 |
| Documents sent to review | 6 / 30 (20%): 5 of the 6 hard cases, plus 1 clean document with a low `tax` score |
| Average time per document | 2.62 s |
| Average cost per document | US$ 0.01592 (US$ 4 / 20 per million input / output tokens, checked 2026-11) |

## How it works

1. **Intake** (n8n, every minute): reads Gmail messages with attachments; the trip code comes from the subject.
2. **Extraction**: Claude reads each image or PDF and returns 8 fields (date, merchant, category, subtotal, tax, total, payment method, document number), each with a confidence score.
3. **Rules**: deterministic checks lower the score and record a reason: subtotal + tax ≠ total, date outside the trip, possible duplicate, missing or invalid field.
4. **Routing**: clean documents go straight to *Expense report*; anything below the threshold goes to *Review*, with the field highlighted and the reason. A failed read also lands in Review, never disappears.
5. **Approval**: tick *Approved* in Review and, within a minute, the corrected row moves to *Expense report*.

## Limitations

- Threshold and the empty-`tax` rule were calibrated on these 30 documents; a client's documents need a new calibration.
- Ambiguous merchant (trade name differs from legal name): the model reads the right name but does not lower its score, so the document skips review (1 of the 6 hard cases).
- Faded total: its score landed at 0.75 in one run and 0.80 (the threshold) in another, so it sometimes goes straight to the report.
- USD only; clean images and PDFs in English, no crumpled photos or handwriting; Gmail is the only input.
- No expense policy, manager approval, ERP or card integration; single user, no auth; runs locally, not deployed.

## Run it

Needs Docker and Node 26+, plus a one-time Google setup ([SETUP-google.md](SETUP-google.md)).

```bash
cp .env.example .env    # fill in the Claude key, sheet ID, OAuth client and webhook token
docker compose up -d    # n8n + Postgres
npm run setup           # credentials and workflows; prints the links to connect Google in n8n
```

All data is synthetic: no real receipt, company or person. MIT license.
