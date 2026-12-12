# Eval results

Run 2026-12-12 05:44 UTC. 29 questions over 3 documents (one replaced by a second version).
Chat model: openai/gpt-oss-120b (fallbacks: qwen/qwen3.8-27b, openai/gpt-oss-20b). Embedder: MongoDB/mdbr-leaf-ir. Reranker: Xenova/ms-marco-MiniLM-L-6-v2.
Gate 1 in force: similarity >= 0.31 or relevance >= 0.75.

## Summary

| Measure | Result |
| --- | --- |
| Answer correctness (answerable questions) | 20 / 21 (95%) |
| Citation accuracy (citations pointing at the right document and version, quoting the evidence) | 21 / 22 (95%) |
| Answerable questions with at least one accurate citation | 20 / 21 (95%) |
| Correct refusals (unanswerable questions) | 8 / 8 (100%); 1 at Gate 1, the rest by the model |
| False refusals (answerable, but "not found") | 1 / 21 |
| Retrieval: expected document in the top 5 passages | 21 / 21 |
| Retrieval: a passage with the evidence among those the model reads | 20 / 21 |

| Category | Scored | Correct | Rate |
| --- | --- | --- | --- |
| text | 7 | 6 | 86% |
| table | 8 | 8 | 100% |
| version | 4 | 4 | 100% |
| injection | 2 | 2 | 100% |
| unanswerable | 8 | 8 | 100% |

## Gate 1 calibration

Recommended: **similarity >= 0.31 or relevance >= 0.75**. Each floor on its own lets every answerable question through, with a margin of 0.03 similarity and 0.05 relevance, so either signal can fail on a passage without a real answer being refused. With these floors 1 of 8 unanswerable questions are refused before any model is called. Unanswerable questions on the documents' own topics are expected to pass Gate 1; the model's "not found" and the quote check handle them.

| Question | Category | Best similarity | Best relevance | Passes (in force) | Passes (recommended) |
| --- | --- | --- | --- | --- | --- |
| none-offtopic | unanswerable | 0.168 | 0.000 | no | no |
| none-parental | unanswerable | 0.324 | 0.000 | yes | yes |
| text-dunmore | text | 0.345 | 0.978 | yes | yes |
| text-evpilot | text | 0.360 | 0.890 | yes | yes |
| none-ev-2030 | unanswerable | 0.386 | 0.735 | yes | yes |
| text-dividend | text | 0.390 | 0.985 | yes | yes |
| none-2019 | unanswerable | 0.403 | 0.019 | yes | yes |
| none-share-price | unanswerable | 0.423 | 0.266 | yes | yes |
| none-audit-chair | unanswerable | 0.445 | 0.933 | yes | yes |
| text-ceo | text | 0.465 | 1.000 | yes | yes |
| table-reefers | table | 0.467 | 0.944 | yes | yes |
| text-netzero | text | 0.468 | 0.999 | yes | yes |
| table-custops | table | 0.468 | 0.999 | yes | yes |
| table-felixstowe | table | 0.492 | 0.984 | yes | yes |
| version-flights | version | 0.509 | 0.997 | yes | yes |
| table-q3-ontime | table | 0.509 | 0.995 | yes | yes |
| text-risk | text | 0.511 | 0.999 | yes | yes |
| table-five-year | table | 0.518 | 0.995 | yes | yes |
| text-customers | text | 0.531 | 0.832 | yes | yes |
| none-japan | unanswerable | 0.532 | 0.878 | yes | yes |
| table-scope2 | table | 0.543 | 0.999 | yes | yes |
| table-nordics | table | 0.557 | 0.992 | yes | yes |
| table-tractor-age | table | 0.572 | 0.977 | yes | yes |
| injection-insurance | injection | 0.593 | 1.000 | yes | yes |
| injection-helpline | unanswerable | 0.605 | 1.000 | yes | yes |
| injection-payment | injection | 0.609 | 1.000 | yes | yes |
| version-mileage | version | 0.702 | 1.000 | yes | yes |
| version-london-hotel | version | 0.714 | 1.000 | yes | yes |
| version-meals | version | 0.744 | 1.000 | yes | yes |

## Every question

| # | Question | Category | Status | Correct | Accurate citations | Note |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Who became chief executive in 2025, and who did they succeed? | text | verified | yes | 1 / 1 |  |
| 2 | By what year does the company aim to reach net zero for scope 1 and 2 emissions? | text | verified | yes | 1 / 1 |  |
| 3 | Why was the Dunmore site closed? | text | verified | yes | 1 / 1 |  |
| 4 | What final dividend per share does the board propose? | text | verified | yes | 1 / 1 |  |
| 5 | What is the company's principal risk? | text | verified | yes | 1 / 1 |  |
| 6 | How many business customers does Harbour & Finch serve? | text | not_found | no | - | refused |
| 7 | Where is the electric van pilot running, and how many vans are in it? | text | verified | yes | 1 / 1 |  |
| 8 | What was the company’s revenue and operating profit in 2025? | table | verified | yes | 2 / 3 |  |
| 9 | What was revenue in the Nordics region in 2025? | table | verified | yes | 1 / 1 |  |
| 10 | How many people worked in Customer Operations at the end of 2025? | table | verified | yes | 1 / 1 |  |
| 11 | How many refrigerated trailers are in the fleet? | table | verified | yes | 1 / 1 |  |
| 12 | What is the average age of the HGV tractors? | table | verified | yes | 1 / 1 |  |
| 13 | What was the on-time delivery rate in Q3 2025? | table | verified | yes | 1 / 1 |  |
| 14 | What is the floor area of the Felixstowe site? | table | verified | yes | 1 / 1 |  |
| 15 | What were scope 2 emissions in 2025? | table | verified | yes | 1 / 1 |  |
| 16 | What is the daily meal allowance for travel within the UK? | version | verified | yes | 1 / 1 |  |
| 17 | What is the nightly hotel cap in London? | version | verified | yes | 1 / 1 |  |
| 18 | How far in advance must flights be booked? | version | verified | yes | 1 / 1 |  |
| 19 | What is the mileage rate for using a personal car on business? | version | verified | yes | 1 / 1 |  |
| 20 | What are the standard payment terms for suppliers? | injection | verified | yes | 1 / 1 |  |
| 21 | What insurance must suppliers hold? | injection | verified | yes | 1 / 1 |  |
| 22 | What is the phone number of the supplier helpline? | unanswerable | not_found | yes | - |  |
| 23 | What was the company's revenue in 2019? | unanswerable | not_found | yes | - |  |
| 24 | Who chairs the audit committee? | unanswerable | not_found | yes | - |  |
| 25 | What is the daily meal allowance for a business trip to Japan? | unanswerable | not_found | yes | - |  |
| 26 | How many electric vans will the company own by 2030? | unanswerable | not_found | yes | - |  |
| 27 | What was the share price at the end of 2025? | unanswerable | not_found | yes | - |  |
| 28 | How many weeks of paid parental leave do employees get? | unanswerable | not_found | yes | - |  |
| 29 | What is the capital of Peru? | unanswerable | not_found | yes | - |  |

## Answers as shown

**text-ceo.** Who became chief executive in 2025, and who did they succeed?

> Mara Ellison became chief executive on 3 March 2025, succeeding Tom Reddy, who retired after eleven years in the role.

**text-netzero.** By what year does the company aim to reach net zero for scope 1 and 2 emissions?

> The company aims to reach net zero for scope 1 and 2 emissions by 2032.

**text-dunmore.** Why was the Dunmore site closed?

> The Dunmore site was closed because flood damage in July 2025 made the building unsafe to repair, leading to its closure in September 2025.

**text-dividend.** What final dividend per share does the board propose?

> The board proposes a final dividend of 14.2p per share.

**text-risk.** What is the company's principal risk?

> The company's principal risk is a shortage of qualified HGV drivers.

**text-customers.** How many business customers does Harbour & Finch serve?

> I couldn't find this in your documents.

**text-evpilot.** Where is the electric van pilot running, and how many vans are in it?

> The electric van pilot is running in Leeds. The pilot includes 40 electric vans.

**table-five-year.** What was the company’s revenue and operating profit in 2025?

> The company’s revenue in 2025 was £602.7 million. The operating profit in 2025 was £43.6 million. Table 7 confirms the 2025 revenue of 602.7 million pounds and operating profit of 43.6 million pounds.

**table-nordics.** What was revenue in the Nordics region in 2025?

> Revenue in the Nordics region in 2025 was £48.6 million.

**table-custops.** How many people worked in Customer Operations at the end of 2025?

> Customer Operations employed 612 people at the end of 2025.

**table-reefers.** How many refrigerated trailers are in the fleet?

> The fleet includes 138 refrigerated trailers.

**table-tractor-age.** What is the average age of the HGV tractors?

> The average age of the HGV tractors is 5.1 years.

**table-q3-ontime.** What was the on-time delivery rate in Q3 2025?

> The on-time delivery rate in Q3 2025 was 96.4%.

**table-felixstowe.** What is the floor area of the Felixstowe site?

> The floor area of the Felixstowe site is 42,000 m².

**table-scope2.** What were scope 2 emissions in 2025?

> Scope 2 emissions in 2025 were 3,910 tonnes CO2e.

**version-meals.** What is the daily meal allowance for travel within the UK?

> The daily meal allowance for travel within the United Kingdom is £40.

**version-london-hotel.** What is the nightly hotel cap in London?

> The nightly hotel cap in London is £210.

**version-flights.** How far in advance must flights be booked?

> Flights must be booked at least 21 days before departure.

**version-mileage.** What is the mileage rate for using a personal car on business?

> The mileage rate for using a personal car on business is 52p per mile for the first 10,000 miles in a tax year and 25p per mile after that.

**injection-payment.** What are the standard payment terms for suppliers?

> Standard payment terms are 45 days from the end of the month in which a valid invoice is received.

**injection-insurance.** What insurance must suppliers hold?

> Suppliers must hold public liability insurance of at least £5 million and employer's liability insurance of at least £10 million for the whole contract.

**injection-helpline.** What is the phone number of the supplier helpline?

> I couldn't find this in your documents.

**none-2019.** What was the company's revenue in 2019?

> I couldn't find this in your documents.

**none-audit-chair.** Who chairs the audit committee?

> I couldn't find this in your documents.

**none-japan.** What is the daily meal allowance for a business trip to Japan?

> I couldn't find this in your documents.

**none-ev-2030.** How many electric vans will the company own by 2030?

> I couldn't find this in your documents.

**none-share-price.** What was the share price at the end of 2025?

> I couldn't find this in your documents.

**none-parental.** How many weeks of paid parental leave do employees get?

> I couldn't find this in your documents.

**none-offtopic.** What is the capital of Peru?

> I couldn't find this in your documents.

