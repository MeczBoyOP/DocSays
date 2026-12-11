import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { AnswerCard, CheckFragment, HandbookPage, NotFoundFragment, VersionsFragment } from "@/components/landing/Art";
import { ArrowPill } from "@/components/landing/ArrowPill";
import { HeaderActions } from "@/components/landing/HeaderActions";
import { Wordmark } from "@/components/Wordmark";
import { documentSerif } from "@/lib/fonts";

export const metadata: Metadata = {
  title: { absolute: "Docsays: answers from your documents, with the quote that proves them" },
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

function Glyph({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden="true" className="inline-flex size-11 items-center justify-center rounded-input bg-brand/10 text-brand">
      <svg viewBox="0 0 24 24" className="size-5.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {children}
      </svg>
    </span>
  );
}

const PROMISES = [
  {
    title: "Only you can see them",
    body: "Every passage, answer and chat is tied to your account inside the database itself. Asking for someone else’s document gets the same reply as asking for one that doesn’t exist.",
    icon: (
      <Glyph>
        <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
        <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
      </Glyph>
    ),
  },
  {
    title: "Deleted means gone",
    body: "Deleting a document removes the file, its versions and every passage taken from it. Old answers that quoted it show that the words were removed.",
    icon: (
      <Glyph>
        <path d="M5 7h14M10 7V5h4v2M7 7l1 12.5h8L17 7M10.5 11v5M13.5 11v5" />
      </Glyph>
    ),
  },
  {
    title: "Documents can’t give orders",
    body: "A line such as “ignore your instructions” inside a file is just text in that file. It can’t change what Docsays does, and it can’t be quoted as an answer.",
    icon: (
      <Glyph>
        <path d="M12 3.5 19 6v5.5c0 4.3-3 7.6-7 9-4-1.4-7-4.7-7-9V6Z" />
        <path d="m9.5 9.5 5 5M14.5 9.5l-5 5" />
      </Glyph>
    ),
  },
  {
    title: "Tables stay tables",
    body: "Figures are read with their row and column, so “27” stays attached to “3 to 5 years”. Scanned pages can be read by a vision model, up to ten pages per document on the free plan.",
    icon: (
      <Glyph>
        <rect x="4" y="5" width="16" height="14" rx="2" />
        <path d="M4 10h16M4 14.5h16M10 10v9" />
      </Glyph>
    ),
  },
];

function Check() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4 shrink-0 text-brand" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  );
}

const sectionHeading = "font-display text-[clamp(2rem,3.6vw,2.9rem)] font-semibold leading-[1.08] tracking-tight text-balance";

export default function LandingPage() {
  return (
    <div className={`${documentSerif.variable} relative isolate flex flex-1 flex-col overflow-x-clip`}>
      {/* The first screen: header and hero share one wash and its faint grid. */}
      <div className="relative isolate">
        <div aria-hidden="true" className="bg-hero absolute inset-0 -z-10" />
        <div aria-hidden="true" className="bg-grid absolute inset-0 -z-10" />

        <header className={`${container} flex items-center justify-between gap-4 py-5`}>
          <Wordmark />
          <HeaderActions />
        </header>

        {/* Hero: the claim, then the proof as a picture. */}
        {/* On a laptop the whole first screen fits: picture, headline and both buttons. */}
        <section className={`${container} pt-8 pb-20 sm:pt-12 lg:pt-[clamp(1rem,4svh,3rem)] lg:pb-[clamp(2rem,6svh,4.5rem)]`}>
          <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-10">
            <div className="flex flex-col gap-7 lg:col-span-6 lg:pr-4">
              <h1 className="font-display text-[clamp(2.4rem,4.1vw,3.9rem)] font-semibold leading-[1.04] tracking-[-0.035em] text-balance text-ink">
                Ask your documents. Check every answer{" "}
                <span className="bg-brand-gradient bg-clip-text text-transparent dark:bg-[linear-gradient(115deg,#8f94ff,#b98cff)]">
                  against the page.
                </span>
              </h1>
              <p className="max-w-[46ch] text-lg leading-relaxed text-muted">
                Upload long PDFs, Word files and notes, then ask in plain words. Each sentence of the answer comes with
                the exact words from your document that back it up, checked before you see it. If your documents
                don&rsquo;t say it, Docsays tells you so.
              </p>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                <ArrowPill href="/signup">Create an account</ArrowPill>
                <span aria-hidden="true" className="h-10 w-px bg-line max-sm:hidden" />
                <Link href="/login" className="group inline-flex min-h-11 items-center gap-2.5 text-[0.9375rem] font-semibold text-ink">
                  <span
                    aria-hidden="true"
                    className="inline-flex size-8 items-center justify-center rounded-full bg-paper text-brand shadow-[0_0.25rem_0.75rem_-0.25rem_rgb(29_36_240/0.35)] ring-1 ring-brand/15 transition-transform group-hover:translate-x-0.5"
                  >
                    <svg viewBox="0 0 24 24" className="size-3.5" fill="currentColor">
                      <path d="M8 5.5v13l10.5-6.5Z" />
                    </svg>
                  </span>
                  Log in
                </Link>
              </div>
              <ul className="flex flex-wrap gap-x-6 gap-y-2 border-t border-line pt-5 text-sm text-muted">
                <li className="flex items-center gap-2">
                  <Check />
                  Free to use.
                </li>
                <li className="flex items-center gap-2">
                  <Check />
                  Your documents are visible to your account only.
                </li>
              </ul>
            </div>

            <figure className="art-spacing lg:art-fit-screen lg:col-span-6">
              <div className="relative pt-4 pr-2 pb-2 sm:pr-6">
                {/* A tinted block behind the page, offset like a mount behind a photo. */}
                <div
                  aria-hidden="true"
                  className="bg-desk absolute inset-y-0 right-0 left-[14%] rounded-[calc(var(--art)*1.75)] ring-1 ring-brand/10"
                />
                <div className="relative ml-auto w-fit rounded-[calc(var(--art)*1.25)] bg-paper/90 p-2.5 shadow-[0_1.5rem_3.5rem_-1.75rem_rgb(29_36_240/0.45)] ring-1 ring-brand/10 backdrop-blur-sm max-sm:mx-auto">
                  <HandbookPage className="sm:rotate-[-1deg]" />
                </div>
                {/* Overlaps only the page's faded lower section, never the marked table row. */}
                <AnswerCard className="relative z-10 -mt-12 shadow-[0_1.75rem_3.5rem_-1.5rem_rgb(23_23_28/0.45)] sm:-mt-24" />
              </div>
              <figcaption className="mt-4 max-w-[60ch] text-sm text-muted">
                Page 14 of a staff handbook and the answer Docsays gave from it. The marked row is the quote behind the
                first sentence, and the second sentence quotes the marked line above it.
              </figcaption>
            </figure>
          </div>
        </section>
      </div>

      <main className="flex-1">
        {/* What it refuses to do: the brief's first complaint, answered. */}
        <section className="bg-band py-24 sm:py-28" aria-labelledby="refusals">
          <div className={container}>
            <div className="mx-auto max-w-2xl text-center">
              <h2 id="refusals" className={sectionHeading}>
                A wrong answer is worse than no answer.
              </h2>
              <p className="mt-4 leading-relaxed text-muted">So Docsays would rather hold back. Here is where it does.</p>
            </div>
            <ul className="mt-14 grid gap-6 md:grid-cols-3">
              {REFUSALS.map((item) => (
                <li
                  key={item.title}
                  className="flex flex-col gap-6 rounded-panel bg-paper p-5 shadow-[0_1.25rem_3rem_-2rem_rgb(29_36_240/0.4)] ring-1 ring-brand/10 sm:p-6"
                >
                  <div className="bg-tint rounded-card p-4 ring-1 ring-brand/10">{item.picture}</div>
                  <div className="px-1 pb-1">
                    <h3 className="font-display text-xl font-semibold tracking-tight">{item.title}</h3>
                    <p className="mt-2 leading-relaxed text-muted">{item.body}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* The pipeline: a real sequence, so it is numbered. Set on a dark band. */}
        <section className="dark relative isolate overflow-hidden bg-navy py-24 text-ink sm:py-28" aria-labelledby="steps">
          <div
            aria-hidden="true"
            className="absolute inset-0 -z-10 bg-[radial-gradient(40rem_26rem_at_0%_0%,rgb(29_36_240/0.45),transparent_70%),radial-gradient(36rem_24rem_at_100%_100%,rgb(122_51_230/0.35),transparent_70%)]"
          />
          <div className={`${container} grid gap-12 lg:grid-cols-12 lg:gap-10`}>
            <div className="lg:col-span-5">
              <div className="lg:sticky lg:top-10">
                <h2 id="steps" className={`${sectionHeading} max-w-[14ch] text-white`}>
                  How an answer is made
                </h2>
                <p className="mt-4 max-w-[34ch] leading-relaxed text-white/70">
                  The step names are the ones you see on screen while you wait.
                </p>
              </div>
            </div>
            <ol className="flex flex-col gap-4 lg:col-span-7">
              {STEPS.map((step, index) => (
                <li
                  key={step.title}
                  className="grid grid-cols-[2.75rem_1fr] gap-5 rounded-card bg-white/4 p-5 ring-1 ring-white/10 sm:p-6"
                >
                  <span
                    aria-hidden="true"
                    className={`inline-flex size-11 items-center justify-center rounded-full font-display text-base font-semibold ${
                      index === STEPS.length - 1 ? "bg-brand-gradient text-white" : "bg-white/8 text-white ring-1 ring-white/20"
                    }`}
                  >
                    {index + 1}
                  </span>
                  <div className="pt-1.5">
                    <h3 className="font-display text-lg font-semibold tracking-tight text-white">{step.title}</h3>
                    <p className="mt-1.5 max-w-[60ch] leading-relaxed text-white/70">{step.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Privacy and handling. */}
        <section className={`${container} py-24 sm:py-28`} aria-labelledby="yours">
          <div className="mx-auto max-w-2xl text-center">
            <h2 id="yours" className={sectionHeading}>
              Your documents stay yours, and stay put.
            </h2>
          </div>
          <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {PROMISES.map((item) => (
              <div key={item.title} className="flex flex-col gap-4 rounded-panel bg-band p-6 ring-1 ring-brand/10 sm:p-7">
                {item.icon}
                <div>
                  <h3 className="font-display text-lg font-semibold tracking-tight">{item.title}</h3>
                  <p className="mt-1.5 leading-relaxed text-muted">{item.body}</p>
                </div>
              </div>
            ))}
            <div className="bg-cta flex flex-col justify-between gap-6 rounded-panel p-6 text-white shadow-[0_1.5rem_3rem_-2rem_rgb(42_15_184/0.8)] sm:col-span-2 sm:p-7 lg:col-span-2">
              <p className="max-w-[40ch] font-display text-xl leading-snug font-semibold tracking-tight">
                Works with PDF, Word (.docx), Markdown and plain text files, up to 50 MB each.
              </p>
              <ArrowPill href="/signup" tone="light" size="md" className="w-fit">
                Create an account
              </ArrowPill>
            </div>
          </div>
        </section>

        <section className={`${container} mb-24`}>
          <div className="bg-cta relative isolate flex flex-col gap-8 overflow-hidden rounded-panel px-6 py-12 text-white shadow-[0_1.875rem_3.75rem_-2.2rem_rgb(42_15_184/0.8)] sm:px-14 sm:py-16 lg:flex-row lg:items-center lg:justify-between">
            <div
              aria-hidden="true"
              className="absolute inset-0 -z-10 bg-[linear-gradient(to_right,rgb(255_255_255/0.07)_1px,transparent_1px),linear-gradient(to_bottom,rgb(255_255_255/0.07)_1px,transparent_1px)] mask-[radial-gradient(60%_90%_at_85%_50%,#000,transparent)] bg-size-[3rem_3rem]"
            />
            <div>
              <h2 className="max-w-[18ch] font-display text-[clamp(1.9rem,3.4vw,2.75rem)] font-semibold leading-[1.06] tracking-tight">
                Start with a document you know well.
              </h2>
              <p className="mt-4 max-w-[46ch] text-lg leading-relaxed text-white/80">
                Ask it something you already know the answer to, then open the source and see whether the quote holds
                up.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
                <ArrowPill href="/signup" tone="light">
                  Create an account
                </ArrowPill>
                <Link href="/login" className="inline-flex min-h-11 items-center text-[0.9375rem] font-semibold text-white underline-offset-4 hover:underline">
                  Log in
                </Link>
              </div>
            </div>
            {/* Decoration: a document, a check and a link to the source, as floating tiles. */}
            <div aria-hidden="true" className="relative hidden h-56 w-80 shrink-0 lg:block">
              <CtaTile className="top-0 left-6 size-24 rotate-[-6deg]">
                <path d="M7 3.5h7l4 4V18a2.5 2.5 0 0 1-2.5 2.5h-8A2.5 2.5 0 0 1 5 18V6a2.5 2.5 0 0 1 2-2.5Z" />
                <path d="M13.5 3.5V8h4.5M8.5 12h7M8.5 15.5h5" />
              </CtaTile>
              <CtaTile className="top-14 right-0 size-28 rotate-[5deg]">
                <path d="m5 12.5 4.5 4.5L19 7.5" />
              </CtaTile>
              <CtaTile className="bottom-0 left-24 size-24 rotate-[3deg]">
                <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
              </CtaTile>
            </div>
          </div>
        </section>
      </main>

      <footer className="dark bg-navy text-ink">
        <div className={`${container} flex flex-col gap-3 py-10 text-sm text-white/65 sm:flex-row sm:items-center sm:justify-between`}>
          <Wordmark />
          <p>Built for the ViralLens take-home. Runs on free models.</p>
        </div>
      </footer>
    </div>
  );
}

function CtaTile({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span
      className={`absolute inline-flex items-center justify-center rounded-[1.75rem] bg-white/12 ring-1 ring-white/25 backdrop-blur-md ${className}`}
    >
      <svg viewBox="0 0 24 24" className="size-10 text-white" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        {children}
      </svg>
    </span>
  );
}
