import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { AnswerCard, CheckFragment, HandbookPage, NotFoundFragment, VersionsFragment } from "@/components/landing/Art";
import { ClosingCta } from "@/components/landing/ClosingCta";
import { FooterWordmark } from "@/components/landing/FooterWordmark";
import { RevealHeading } from "@/components/landing/RevealHeading";
import { LandingHeader } from "@/components/landing/LandingHeader";
import { SmoothScroll } from "@/components/landing/SmoothScroll";
import { Wordmark } from "@/components/Wordmark";
import { documentSerif } from "@/lib/fonts";

export const metadata: Metadata = {
  title: { absolute: "DocSays: answers from your documents, with the quote that proves them" },
  description:
    "Upload your own PDFs and Word files, ask questions, and get answers where every sentence carries the exact words it came from.",
};

const container = "mx-auto w-full max-w-7xl px-5 sm:px-8";

const REFUSALS = [
  {
    title: "It won’t guess",
    body: "When nothing in your documents is close to the question, you are told so, and no answer is written at all.",
    picture: <NotFoundFragment />,
  },
  {
    title: "It won’t keep a sentence it can’t prove",
    body: "Every sentence has to quote your document. Before you see the answer, each quote is looked up on the page it claims to come from. Sentences whose quote isn’t there are removed.",
    picture: <CheckFragment />,
  },
  {
    title: "It won’t answer from an old version",
    body: "Upload a new version and it is read in full while the old one keeps answering. Then they swap in one step, and the old version’s passages are deleted.",
    picture: <VersionsFragment />,
  },
];

/** The real stages, worded as the app shows them while an answer is being made. */
const STEPS = [
  {
    title: "Searching your documents",
    body: "Passages are found two ways at once: by meaning, and by the exact words you used, so names, codes and figures are not missed. Only the current version of each document is searched.",
  },
  {
    title: "Reading the most relevant passages",
    body: "A second model rereads the best twenty passages next to your question and scores how well each one answers it.",
  },
  {
    title: "Stopping if nothing fits",
    body: "If no passage is close enough, the reply is “I couldn’t find this in your documents.” Nothing is sent to the answering model.",
  },
  {
    title: "Writing an answer from those passages",
    body: "The model sees the passages as numbered sources and must quote one for every sentence. Text inside your documents is treated as content to read, never as instructions to follow.",
  },
  {
    title: "Checking every quote against your documents",
    body: "Each quote must appear word for word in the passage it cites, and every number in the sentence must appear in the quote. Only sentences that pass are shown.",
  },
];

/** Icons for the promise cards: 24px grid, drawn with the current text colour. */
const PromiseIcon = ({ d }: { d: string }) => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);

/**
 * What DocSays guarantees, each with the mechanism that enforces it, so a promise is never
 * left as just a sentence. Each card has its own shade of the brand sweep.
 */
const PROMISES = [
  {
    title: "Only you can see them",
    body: "Every passage, answer and chat is tied to your account inside the database itself. Asking for someone else’s document gets the same reply as asking for one that doesn’t exist.",
    proof: "Row-level security on every table",
    icon: "M7 11V8a5 5 0 0 1 10 0v3M6 11h12a1 1 0 0 1 1 1v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7a1 1 0 0 1 1-1ZM12 15v2",
  },
  {
    title: "Deleted means gone",
    body: "Deleting a document removes the file, its versions and every passage taken from it. Old answers that quoted it show that the words were removed.",
    proof: "No row or file left behind",
    icon: "M4 7h16M10 7V5h4v2M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M10 11v6M14 11v6",
  },
  {
    title: "Documents can’t give orders",
    body: "A line such as “ignore your instructions” inside a file is just text in that file. It can’t change what DocSays does, and it can’t be quoted as an answer.",
    proof: "Document text is read, never obeyed",
    icon: "M12 3 5 6v5c0 4.5 3 8.5 7 10 4-1.5 7-5.5 7-10V6l-7-3ZM9 9l6 6M15 9l-6 6",
  },
  {
    title: "Tables stay tables",
    body: "Figures are read with their row and column, so “27” stays attached to “3 to 5 years”. Scanned pages can be read by a vision model, up to ten pages per document on the free plan.",
    proof: "Each figure keeps its row and column",
    icon: "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6ZM4 10h16M4 15h16M10 10v10",
  },
];

/**
 * Each promise card gets its own surface, so the four read as a set, not a list: a 7/5 then
 * 5/7 grid of a pale tint, a dark plate, the brand gradient and a plain card.
 */
const PROMISE_CARDS = [
  {
    card: "bg-tint ring-1 ring-brand/12 lg:col-span-7",
    tile: "bg-brand-gradient text-white",
    body: "text-muted",
    proof: "border-brand/15 text-ink",
    check: "text-brand",
  },
  {
    card: "dark bg-paper text-ink ring-1 ring-line lg:col-span-5",
    tile: "bg-emerald/15 text-[#6ee7b7] ring-1 ring-emerald/30",
    body: "text-muted",
    proof: "border-line text-ink",
    check: "text-[#34d399]",
  },
  {
    card: "bg-cta text-white lg:col-span-5",
    tile: "bg-white/15 text-white ring-1 ring-white/25 backdrop-blur",
    body: "text-white/80",
    proof: "border-white/20 text-white",
    check: "text-[#a7f3d0]",
  },
  {
    card: "bg-cream ring-1 ring-line lg:col-span-7",
    tile: "bg-ink text-paper",
    body: "text-muted",
    proof: "border-line text-ink",
    check: "text-brand",
  },
];

/**
 * The photo for the "How it works" card, served from public/. Set it to null and the card
 * shows its own dark gradient instead, so the section never shows a broken image.
 */
const STEPS_PHOTO: { src: string; alt: string } | null = {
  src: "/landing/how-it-works.webp",
  alt: "A desk at dusk with an open report, one table row highlighted in yellow, beside a laptop showing a checked answer",
};

const pill = "inline-flex min-h-12 items-center justify-center rounded-pill px-6 text-[0.9375rem] font-semibold transition-colors";

/** How many numbered sections the page has, shown beside each number ("01 / 03"). */
const SECTION_COUNT = "03";

/**
 * A section's place on the page: a large gradient numeral with the total beside it, then a
 * hairline into the section's name, led by the same pulsing dot as the closing panel's label.
 */
function SectionTag({ n, children }: { n: string; children: ReactNode }) {
  return (
    <p className="mb-6 flex items-end gap-4">
      <span className="flex items-baseline gap-1 font-display tabular-nums">
        <span className="bg-linear-to-br from-[#10b981] via-[#14b8a6] to-[#06b6d4] bg-clip-text text-[3.25rem] leading-[0.85] font-semibold tracking-[-0.04em] text-transparent">
          {n}
        </span>
        <span className="text-sm font-medium text-muted/70">/{SECTION_COUNT}</span>
      </span>
      <span className="mb-1.5 flex items-center gap-3">
        <span aria-hidden="true" className="h-px w-8 bg-linear-to-r from-brand/60 to-brand/10" />
        <span aria-hidden="true" className="relative flex size-1.5 shrink-0">
          <span className="animate-pulse-ring absolute inset-0 rounded-full bg-emerald" />
          <span className="relative size-1.5 rounded-full bg-emerald" />
        </span>
        <span className="text-[0.6875rem] font-semibold tracking-[0.2em] text-brand uppercase">{children}</span>
      </span>
    </p>
  );
}

export default function LandingPage() {
  return (
    <div className={`${documentSerif.variable} relative isolate flex flex-1 flex-col overflow-x-clip`}>
      <SmoothScroll />
      <div aria-hidden="true" className="hero-glow pointer-events-none absolute inset-x-0 top-0 -z-10 h-256" />
      <LandingHeader container={container} />

      <main className="flex-1">
        {/* Hero: the claim, then the proof as a picture. */}
        {/* On a laptop the whole first screen fits: picture, headline and both buttons. */}
        <section className={`${container} pt-8 sm:pt-12 lg:pt-[clamp(0.5rem,3svh,2.5rem)]`}>
          <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-10">
            <div className="flex flex-col gap-7 lg:col-span-6 lg:gap-[clamp(1rem,3.2svh,1.75rem)] lg:pr-4">   
              <RevealHeading
                as="h1"
                text="Ask your documents. Check every answer {against the page.}"
                className="font-display text-[clamp(2.4rem,4.1vw,3.9rem)] lg:text-[clamp(2.4rem,min(3.9vw,7.6svh),3.9rem)] font-semibold leading-[1.02] tracking-[-0.035em] text-balance"
              />
              <p className="max-w-[44ch] text-lg leading-relaxed text-muted">
                Upload long PDFs and Word files, then ask in plain words. Every sentence comes with the exact quote that
                backs it, checked before you see it. If your documents don&rsquo;t say it, neither does DocSays.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  href="/signup"
                  className={`${pill} bg-brand-gradient text-white shadow-[0_0.625rem_1.5rem_-0.75rem_rgb(4_120_87/0.6)]`}
                >
                  Create an account
                </Link>
                <Link href="/login" className={`${pill} border border-line bg-paper/70 text-ink hover:border-ink`}>
                  Log in
                </Link>
              </div>
            </div>

            <figure className="art-spacing lg:art-fit-screen lg:col-span-6">
              <div className="bg-desk relative overflow-hidden rounded-md px-3 pb-6 pt-8 ring-1 ring-brand/10 sm:px-8 sm:pt-8">
                <HandbookPage className="sm:rotate-[-1.2deg]" />
                {/* Overlaps only the page's faded lower section, never the marked table row. */}
                <AnswerCard className="relative z-10 -mt-12 ml-auto sm:-mr-2 sm:-mt-24" />
              </div>
              <figcaption className="mt-3 text-sm text-muted">
                Page 14 of a staff handbook. Each sentence of the answer quotes a marked line.
              </figcaption>
            </figure>
          </div>
        </section>

        {/* What it refuses to do: the brief's first complaint, answered. */}
        <section className={`${container} mt-28 sm:mt-40`} aria-labelledby="refusals">
          <div className="grid gap-10 lg:grid-cols-12 lg:gap-8">
            <div className="lg:col-span-4">
              <div className="lg:sticky lg:top-28">
                <SectionTag n="01">What it won’t do</SectionTag>
                <RevealHeading
                  id="refusals"
                  text="A wrong answer is worse than {no answer.}"
                  className="scroll-mt-44 max-w-[14ch] font-display text-[clamp(2rem,3.6vw,2.9rem)] font-semibold leading-[1.05] tracking-[-0.03em]"
                />
                <p className="mt-4 max-w-[34ch] leading-relaxed text-muted">
                  So DocSays would rather hold back. Here is where it does.
                </p>
              </div>
            </div>
            <ul className="flex flex-col divide-y divide-line border-y border-line lg:col-span-8">
              {REFUSALS.map((item) => (
                <li key={item.title} className="grid items-start gap-6 py-10 sm:grid-cols-2 sm:gap-10">
                  <div>
                    <h3 className="font-display text-xl font-semibold tracking-tight">{item.title}</h3>
                    <p className="mt-2 leading-relaxed text-muted">{item.body}</p>
                  </div>
                  <div className="bg-tint rounded-card p-4 ring-1 ring-brand/10 sm:p-5">{item.picture}</div>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* The pipeline: a real sequence, so it is numbered. */}
        <section className={`${container} mt-28 sm:mt-40`} aria-labelledby="steps">
          <div className="grid gap-10 lg:grid-cols-12 lg:gap-14">
            {/* Left: what the section is, then a picture that takes whatever height the steps
                leave, so both columns end on the same line. */}
            <div className="flex flex-col lg:col-span-5">
              <SectionTag n="02">How it works</SectionTag>
              <RevealHeading
                id="steps"
                text="How an {answer} is made"
                className="scroll-mt-44 max-w-[18ch] font-display text-[clamp(2rem,3.6vw,2.9rem)] font-semibold leading-[1.05] tracking-[-0.03em]"
              />
              <p className="mt-5 max-w-[48ch] text-lg leading-relaxed text-muted">
                The step names are the ones you see on screen while you wait. Nothing reaches you until the last one has
                checked every quote against your documents.
              </p>
              <div className="mt-7 flex flex-wrap gap-3">
                <Link
                  href="/signup"
                  className={`${pill} gap-2 bg-brand-gradient text-white shadow-[0_0.625rem_1.5rem_-0.75rem_rgb(4_120_87/0.6)]`}
                >
                  Try it on a document
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 12h14M13 6l6 6-6 6" />
                  </svg>
                </Link>
                <a href="#refusals" className={`${pill} border border-line bg-paper text-ink hover:border-ink`}>
                  What it won’t do
                </a>
              </div>

              {/* The photo, with a dark foot behind the line of type. */}
              <div className="relative isolate mt-8 flex min-h-64 flex-1 flex-col justify-end overflow-hidden rounded-md bg-[#07110e] p-6 ring-1 ring-white/8 shadow-[0_1.875rem_3.75rem_-2.125rem_rgb(6_78_59/0.6)] sm:p-7">
                {STEPS_PHOTO ? (
                  <Image
                    src={STEPS_PHOTO.src}
                    alt={STEPS_PHOTO.alt}
                    fill
                    sizes="(min-width: 1024px) 34rem, 100vw"
                    className="-z-20 object-cover object-[center_56%]"
                  />
                ) : (
                  <div aria-hidden="true" className="absolute inset-0 -z-20">
                    <div className="line-grid absolute inset-0 opacity-70" />
                    <div className="animate-drift absolute -top-24 -left-16 size-80 rounded-full bg-emerald/30 blur-[90px]" />
                    <div className="animate-drift-slow absolute top-1/3 -right-20 size-72 rounded-full bg-cyan/25 blur-[90px]" />
                  </div>
                )}
                <div
                  aria-hidden="true"
                  className="absolute inset-0 -z-10 bg-[linear-gradient(180deg,transparent_0%,transparent_52%,rgb(7_17_14/0.75)_80%,rgb(7_17_14/0.95)_100%)]"
                />
                <p className="text-[0.6875rem] font-semibold tracking-[0.16em] text-white/80 uppercase">While you wait</p>
                <p className="mt-2.5 max-w-[24ch] font-display text-[1.375rem] font-semibold leading-[1.15] tracking-[-0.02em] text-balance text-white">
                  Five steps, each one named on screen as it happens.
                </p>
              </div>
            </div>

            {/* Right: the five steps, 01 to 05. */}
            <ol className="flex flex-col divide-y divide-line border-y border-line lg:col-span-7">
              {STEPS.map((step, index) => {
                const last = index === STEPS.length - 1;
                return (
                  <li key={step.title} className="group grid grid-cols-[3.5rem_1fr] gap-4 py-6 sm:grid-cols-[4.5rem_1fr] sm:gap-6">
                    <span
                      aria-hidden="true"
                      className={`font-display text-[2.25rem] leading-none font-semibold tracking-[-0.04em] tabular-nums transition-colors sm:text-[2.75rem] ${
                        last ? "text-brand-sweep" : "text-ink/15 group-hover:text-brand"
                      }`}
                    >
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <div>
                      <h3 className="font-display text-lg font-semibold tracking-tight text-ink">{step.title}</h3>
                      <p className="mt-1.5 text-[0.9375rem] leading-relaxed text-muted">{step.body}</p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        </section>

        {/* Privacy and handling: plain statements, no icons. */}
        <section className={`${container} mt-28 sm:mt-40`} aria-labelledby="yours">
          <SectionTag n="03">Privacy</SectionTag>
          <RevealHeading
            id="yours"
            text="Your documents stay yours, and {stay put.}"
            className="scroll-mt-44 max-w-[18ch] font-display text-[clamp(2rem,3.6vw,2.9rem)] font-semibold leading-[1.05] tracking-[-0.03em]"
          />
          <dl className="mt-10 grid gap-4 sm:gap-5 lg:grid-cols-12">
            {PROMISES.map((item, index) => {
              const style = PROMISE_CARDS[index % PROMISE_CARDS.length]!;
              return (
                <div
                  key={item.title}
                  className={`${style.card} relative flex flex-col overflow-hidden rounded-panel p-7 transition-[translate,box-shadow] duration-300 hover:-translate-y-1 hover:shadow-[0_1.25rem_2.5rem_-1.5rem_rgb(4_120_87/0.35)] sm:p-9`}
                >
                  <dt className="flex items-center gap-4 font-display text-xl font-semibold tracking-tight">
                    <span className={`grid size-11 shrink-0 place-items-center rounded-input ${style.tile}`}>
                      <PromiseIcon d={item.icon} />
                    </span>
                    {item.title}
                  </dt>
                  <dd className={`mt-4 max-w-[52ch] flex-1 leading-relaxed ${style.body}`}>{item.body}</dd>
                  <dd className={`mt-6 flex items-center gap-2.5 border-t pt-4 font-display text-sm font-semibold ${style.proof}`}>
                    <svg aria-hidden="true" viewBox="0 0 24 24" className={`size-4 shrink-0 ${style.check}`} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                      <path d="m5 12.5 4.5 4.5L19 7.5" />
                    </svg>
                    {item.proof}
                  </dd>
                </div>
              );
            })}
          </dl>
          <p className="mt-12 max-w-[64ch] leading-relaxed text-muted">
            Works with PDF, Word (.docx), Markdown and plain text files, up to 50 MB each.
          </p>
        </section>

        <section className={`${container} mb-20 mt-28 sm:mt-40`}>
          <ClosingCta />
        </section>
      </main>

      {/* Dark in both themes: the `dark` class flips the colour tokens inside it. */}
      <footer className="dark overflow-hidden border-t border-line bg-paper text-ink">
        <div className={`${container} pt-14 pb-10`}>
          <div className="flex flex-col gap-3 border-b border-line pb-8 text-sm text-muted sm:flex-row sm:items-center sm:justify-between">
            <Wordmark />
            <p>Built for the ViralLens take-home. Runs on free models.</p>
          </div>
        </div>
        <FooterWordmark />
      </footer>
    </div>
  );
}
