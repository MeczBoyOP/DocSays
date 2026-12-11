/**
 * The landing page's pictures, drawn in code rather than photographed: a page from a
 * (fictional) staff handbook, and pieces of the real answer interface. The wording of the
 * interface pieces is the app's own, so the page shows what people will actually see.
 * Each picture is decorative to assistive technology; its caption carries the meaning.
 *
 * Sizes are in the picture unit (`text-art-*`, and spacing inside an `art-spacing` parent),
 * so a picture scales as a whole to fit the screen beside it.
 */

const SOURCE = "harbour-finch-handbook.pdf";

function Chip({ n, tone = "brand" }: { n: number; tone?: "brand" | "solid" }) {
  return (
    <span
      className={`relative -top-px mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-pill px-1 align-middle text-art-11 font-semibold ${
        tone === "solid" ? "bg-brand text-on-brand" : "bg-brand/10 text-brand"
      }`}
    >
      {n}
    </span>
  );
}

/** Table 4.1 of the handbook, with the quoted row marked and numbered in the margin. */
function LeaveTable() {
  return (
    <>
      <p className="mt-4 text-art-11 font-semibold">Table 4.1 Annual leave by length of service</p>
      <div className="relative mt-1.5">
        <table className="w-full border-collapse text-left text-art-12 leading-tight">
          <thead>
            <tr className="border-y border-ink/70 text-art-11">
              <th className="py-1.5 pr-2 font-semibold">Length of service</th>
              <th className="py-1.5 pr-2 text-right font-semibold">Days a year</th>
              <th className="py-1.5 text-right font-semibold">Carry over</th>
            </tr>
          </thead>
          <tbody className="text-ink/85">
            <tr className="border-b border-ink/10">
              <td className="py-1.5 pr-2">Under 3 years</td>
              <td className="py-1.5 pr-2 text-right tabular-nums">25</td>
              <td className="py-1.5 text-right">up to 5 days</td>
            </tr>
            <tr className="border-b border-ink/10 text-ink">
              <td className="marker relative py-1.5 pl-1 pr-2 [--marker-delay:600ms]">
                {/* A footnote mark in the margin, matching the citation in the answer. */}
                <span className="absolute -left-6 top-1/2 inline-flex size-4.5 -translate-y-1/2 items-center justify-center rounded-full bg-brand font-sans text-art-10 font-semibold text-white sm:-left-7">
                  1
                </span>
                3 to 5 years
              </td>
              <td className="marker py-1.5 pr-2 text-right font-semibold tabular-nums [--marker-delay:820ms]">27</td>
              <td className="marker py-1.5 pr-1 text-right [--marker-delay:1040ms]">up to 5 days</td>
            </tr>
            <tr className="border-b border-ink/70">
              <td className="py-1.5 pr-2">Over 5 years</td>
              <td className="py-1.5 pr-2 text-right tabular-nums">30</td>
              <td className="py-1.5 text-right">up to 8 days</td>
            </tr>
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Just the quoted table, cut from page 14: the source an answer's citation opens. */
export function SourceExcerpt({ className = "" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`light-scope relative w-full max-w-104 rounded-md bg-white px-7 pb-5 pt-4 text-ink shadow-[0_1px_0_var(--color-paper-edge),0_1.5rem_3rem_-1.75rem_rgba(23,23,28,0.45)] sm:px-9 ${className}`}
    >
      <div className="flex items-baseline justify-between gap-3 border-b border-ink/15 pb-2 text-art-10 text-muted">
        <span>{SOURCE}</span>
        <span className="shrink-0">page 14</span>
      </div>
      <div className="font-doc">
        <LeaveTable />
      </div>
    </div>
  );
}

/** Page 14 of the handbook, with the quoted table row marked. */
export function HandbookPage({ className = "" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`light-scope relative w-full max-w-116 rounded-md bg-white px-7 pb-0 pt-6 text-ink shadow-[0_1px_0_var(--color-paper-edge),0_1.5rem_3rem_-1.75rem_rgba(23,23,28,0.45)] sm:px-9 sm:pt-8 ${className}`}
    >
      <div className="flex items-baseline justify-between border-b border-ink/15 pb-2 text-art-10 text-muted">
        <span>Harbour &amp; Finch staff handbook, 2026 edition</span>
        <span>14</span>
      </div>

      <div className="font-doc">
        <p className="mt-5 text-art-11 text-muted">Section 4: Time off</p>
        <h3 className="mt-1 text-art-19 font-semibold leading-snug">4.2 Annual leave</h3>
        <p className="mt-2 text-art-12.5 leading-[1.6] text-ink/85">
          The leave year runs from 1 January to 31 December. Your entitlement grows with your length of continuous
          service, as set out in Table 4.1.{" "}
          <span className="marker rounded-xs px-0.5 [--marker-delay:1350ms]">
            Public holidays are given in addition to this entitlement.
          </span>
        </p>

        <LeaveTable />

        <h3 className="mt-5 text-art-15 font-semibold">4.3 Asking for leave</h3>
        <div className="relative">
          <p className="mt-1.5 pb-4 text-art-12.5 leading-[1.6] text-ink/85">
            Ask your line manager at least two weeks before the first day you plan to take. Longer requests need a
            month&rsquo;s notice.
          </p>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-linear-to-b from-white/0 to-white" />
        </div>
      </div>
    </div>
  );
}

/** The answer as the app shows it. Its citation matches the mark beside the table row. */
export function AnswerCard({ className = "" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`w-full max-w-100 rounded-card border border-line bg-paper p-4 text-art-13.5 shadow-[0_1.375rem_3.125rem_-1.875rem_rgba(23,23,28,0.55)] sm:p-5 ${className}`}
    >
      <p className="ml-auto w-fit max-w-[85%] rounded-[0.875em] rounded-br-[0.25em] bg-ink px-3.5 py-2 text-paper">
        How much leave do I get after four years here?
      </p>
      <p className="mt-4 leading-relaxed text-ink">
        After four years you get 27 days of annual leave a year, and you can carry up to 5 unused days into the next
        year.
        <Chip n={1} tone="solid" /> Public holidays come on top of that.
        <Chip n={1} />
      </p>
      <p className="mt-3 flex items-start gap-1.5 text-art-11.5 text-success">
        <span>✓</span>
        <span>
          <strong className="font-semibold">Verified.</strong> Every sentence is backed by an exact quote, checked
          against your documents.
        </span>
      </p>
    </div>
  );
}

/** What a question with no support in the documents gets. */
export function NotFoundFragment() {
  return (
    <div aria-hidden="true" className="flex w-full flex-col gap-3 text-art-13.5">
      <p className="ml-auto w-fit max-w-[85%] rounded-[0.875em] rounded-br-[0.25em] bg-ink px-3.5 py-2 text-paper">
        Can I work from another country for a month?
      </p>
      <div className="flex flex-col gap-1.5 rounded-card border border-dashed border-ink/25 bg-paper px-4 py-3.5">
        <p className="font-medium text-ink">I couldn&rsquo;t find this in your documents.</p>
        <p className="text-art-12.5 leading-relaxed text-muted">
          Nothing in your documents was close enough to answer this, so no answer was made up.
        </p>
      </div>
    </div>
  );
}

/** The quote check, shown as it runs: one sentence passes, one is struck out. */
export function CheckFragment() {
  return (
    <div aria-hidden="true" className="flex w-full flex-col gap-2 text-art-13">
      <p className="text-art-11.5 text-muted">Checking every quote against your documents</p>
      <div className="flex flex-col gap-2.5 rounded-card border border-line bg-paper px-4 py-3.5">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-success text-art-10 text-paper">
            ✓
          </span>
          <div>
            <p className="text-ink">You get 27 days of annual leave a year.</p>
            <p className="mt-0.5 text-art-11.5 text-muted">Quote found on page 14, table 4.1.</p>
          </div>
        </div>
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-coral text-art-10 font-bold text-paper">
            ×
          </span>
          <div>
            <p className="text-ink/60 line-through decoration-coral decoration-2">Unused days are paid out each March.</p>
            <p className="mt-0.5 text-art-11.5 text-muted">The quoted words are not on page 14. Removed.</p>
          </div>
        </div>
      </div>
    </div>
  );
}

/** A document with two versions: answers come from the newer one only. */
export function VersionsFragment() {
  return (
    <div aria-hidden="true" className="flex w-full flex-col gap-2 text-art-13">
      <p className="text-art-11.5 font-semibold text-ink">{SOURCE}</p>
      <div className="flex flex-col divide-y divide-line overflow-hidden rounded-card border border-line bg-paper">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div>
            <p className="font-medium text-ink">Version 2</p>
            <p className="text-art-11.5 text-muted">Uploaded 3 March 2026</p>
          </div>
          <span className="shrink-0 rounded-pill bg-brand/10 px-2.5 py-1 text-art-11 font-semibold text-brand">In use</span>
        </div>
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <div>
            <p className="font-medium text-ink/50">Version 1</p>
            <p className="text-art-11.5 text-muted">Replaced 3 March 2026</p>
          </div>
          <span className="shrink-0 rounded-pill bg-line/70 px-2.5 py-1 text-art-11 font-semibold text-muted">
            Passages deleted
          </span>
        </div>
      </div>
      <p className="rounded-input border border-coral/40 bg-coral/5 px-3 py-2 text-art-12 leading-relaxed text-ink">
        An answer given before the switch says <strong className="font-semibold">Based on an older version</strong>.
      </p>
    </div>
  );
}
