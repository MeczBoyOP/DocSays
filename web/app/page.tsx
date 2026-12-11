import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { AnswerCard, CheckFragment, HandbookPage, NotFoundFragment, VersionsFragment } from "@/components/landing/Art";
import { HeaderActions } from "@/components/landing/HeaderActions";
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

const PROMISES = [
  {
    title: "Only you can see them",
    body: "Every passage, answer and chat is tied to your account inside the database itself. Asking for someone else’s document gets the same reply as asking for one that doesn’t exist.",
  },
  {
    title: "Deleted means gone",
    body: "Deleting a document removes the file, its versions and every passage taken from it. Old answers that quoted it show that the words were removed.",
  },
  {
    title: "Documents can’t give orders",
    body: "A line such as “ignore your instructions” inside a file is just text in that file. It can’t change what DocSays does, and it can’t be quoted as an answer.",
  },
  {
    title: "Tables stay tables",
    body: "Figures are read with their row and column, so “27” stays attached to “3 to 5 years”. Scanned pages can be read by a vision model, up to ten pages per document on the free plan.",
  },
];

/** Each promise card gets its own surface, so the four read as a set, not a list. */
const PROMISE_CARDS = [
  { card: "bg-tint ring-1 ring-brand/10 lg:col-span-7", body: "text-muted" },
  { card: "dark bg-paper text-ink ring-1 ring-line lg:col-span-5", body: "text-muted" },
  { card: "bg-cta text-white lg:col-span-5", body: "text-white/80" },
  { card: "bg-cream ring-1 ring-line lg:col-span-7", body: "text-muted" },
];

const NAV = [
  { href: "#refusals", label: "What it won’t do" },
  { href: "#steps", label: "How it works" },
  { href: "#yours", label: "Privacy" },
];

const pill = "inline-flex min-h-12 items-center justify-center rounded-pill px-6 text-[0.9375rem] font-semibold transition-colors";

/** A section's place on the page, as a small numbered tag above its heading. */
function SectionTag({ n, children }: { n: string; children: ReactNode }) {
  return (
    <p className="mb-5 flex items-center gap-3 text-xs font-semibold uppercase tracking-[0.14em] text-brand">
      <span className="inline-flex h-7 min-w-10 items-center justify-center rounded-pill border border-brand/40 px-2.5 font-display tracking-normal">
        {n}
      </span>
      {children}
    </p>
  );
}

export default function LandingPage() {
  return (
    <div className={`${documentSerif.variable} relative isolate flex flex-1 flex-col overflow-x-clip`}>
      <SmoothScroll />
      <div aria-hidden="true" className="hero-glow pointer-events-none absolute inset-x-0 top-0 -z-10 h-256" />
      {/* Stays at the top while the page scrolls; frosted once there is content under it. */}
      <div className="header-shade sticky top-0 z-40">
      <header className={`${container} flex items-center justify-between gap-4 py-4`}>
        <Wordmark size="lg" />
        <nav aria-label="On this page" className="max-lg:hidden">
          <ul className="flex items-center gap-1 rounded-pill border border-line bg-paper/70 p-1 backdrop-blur">
            {NAV.map((item) => (
              <li key={item.href}>
                <a
                  href={item.href}
                  className="inline-flex min-h-10 items-center rounded-pill px-4 text-sm font-medium text-muted transition-colors hover:bg-cream hover:text-ink"
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <HeaderActions />
      </header>
      </div>

      <main className="flex-1">
        {/* Hero: the claim, then the proof as a picture. */}
        {/* On a laptop the whole first screen fits: picture, headline and both buttons. */}
        <section className={`${container} pt-8 sm:pt-12 lg:pt-[clamp(1rem,4svh,3rem)]`}>
          <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-10">
            <div className="flex flex-col gap-7 lg:col-span-6 lg:pr-4">
              <p className="inline-flex w-fit items-center gap-2.5 rounded-pill border border-brand/20 bg-brand/6 px-4 py-1.5 text-sm font-medium text-ink">
                <span aria-hidden="true" className="size-2 rounded-full bg-success" />
                Free to use. Your documents are visible to your account only.
              </p>
              <h1 className="font-display text-[clamp(2.4rem,4.1vw,3.9rem)] font-semibold leading-[1.02] tracking-[-0.035em] text-balance text-ink">
                Ask your documents. Check every answer against the page.
              </h1>
              <p className="max-w-[42ch] text-lg leading-relaxed text-muted">
                Upload long PDFs, Word files and notes, then ask in plain words. Each sentence of the answer comes with
                the exact words from your document that back it up, checked before you see it. If your documents
                don&rsquo;t say it, DocSays tells you so.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  href="/signup"
                  className={`${pill} bg-brand-gradient text-white shadow-[0_0.625rem_1.5rem_-0.75rem_rgb(59_34_201/0.7)]`}
                >
                  Create an account
                </Link>
                <Link href="/login" className={`${pill} border border-line bg-paper/70 text-ink hover:border-ink`}>
                  Log in
                </Link>
              </div>
            </div>

            <figure className="art-spacing lg:art-fit-screen lg:col-span-6">
              <div className="bg-desk relative overflow-hidden rounded-[calc(var(--art)*2)] px-3 pb-6 pt-8 ring-1 ring-brand/10 sm:px-8 sm:pt-8">
                <HandbookPage className="sm:rotate-[-1.2deg]" />
                {/* Overlaps only the page's faded lower section, never the marked table row. */}
                <AnswerCard className="relative z-10 -mt-12 ml-auto sm:-mr-2 sm:-mt-24" />
              </div>
              <figcaption className="mt-3 max-w-[60ch] text-sm text-muted">
                Page 14 of a staff handbook and the answer DocSays gave from it. The marked row is the quote behind the
                first sentence, and the second sentence quotes the marked line above it.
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
                <h2
                  id="refusals"
                  className="scroll-mt-36 max-w-[14ch] font-display text-[clamp(2rem,3.6vw,2.9rem)] font-semibold leading-[1.05] tracking-tight"
                >
                  A wrong answer is worse than no answer.
                </h2>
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
          <div className="grid gap-10 lg:grid-cols-12 lg:gap-8">
            <div className="lg:col-span-4">
              <SectionTag n="02">How it works</SectionTag>
              <h2
                id="steps"
                className="scroll-mt-36 max-w-[14ch] font-display text-[clamp(2rem,3.6vw,2.9rem)] font-semibold leading-[1.05] tracking-tight"
              >
                How an answer is made
              </h2>
              <p className="mt-4 max-w-[34ch] leading-relaxed text-muted">
                The step names are the ones you see on screen while you wait.
              </p>
            </div>
            <ol className="relative flex flex-col gap-9 lg:col-span-8">
              <span
                aria-hidden="true"
                className="absolute bottom-3 left-[1.05rem] top-3 w-px bg-linear-to-b from-line via-brand/40 to-violet"
              />
              {STEPS.map((step, index) => (
                <li key={step.title} className="relative grid grid-cols-[2.25rem_1fr] gap-5">
                  <span
                    aria-hidden="true"
                    className={`relative inline-flex size-[2.15rem] items-center justify-center rounded-full font-display text-sm font-semibold ${
                      index === STEPS.length - 1 ? "bg-brand-gradient text-white" : "border border-line bg-paper text-ink"
                    }`}
                  >
                    {index + 1}
                  </span>
                  <div className="pt-1">
                    <h3 className="font-display text-lg font-semibold tracking-tight">{step.title}</h3>
                    <p className="mt-1.5 max-w-[60ch] leading-relaxed text-muted">{step.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Privacy and handling: plain statements, no icons. */}
        <section className={`${container} mt-28 sm:mt-40`} aria-labelledby="yours">
          <SectionTag n="03">Privacy</SectionTag>
          <h2
            id="yours"
            className="scroll-mt-36 max-w-[18ch] font-display text-[clamp(2rem,3.6vw,2.9rem)] font-semibold leading-[1.05] tracking-tight"
          >
            Your documents stay yours, and stay put.
          </h2>
          <dl className="mt-10 grid gap-4 sm:gap-5 lg:grid-cols-12">
            {PROMISES.map((item, index) => {
              const style = PROMISE_CARDS[index % PROMISE_CARDS.length]!;
              return (
                <div key={item.title} className={`${style.card} rounded-panel p-7 sm:p-9`}>
                  <dt className="font-display text-xl font-semibold tracking-tight">{item.title}</dt>
                  <dd className={`mt-2 max-w-[52ch] leading-relaxed ${style.body}`}>{item.body}</dd>
                </div>
              );
            })}
          </dl>
          <p className="mt-12 max-w-[64ch] leading-relaxed text-muted">
            Works with PDF, Word (.docx), Markdown and plain text files, up to 50 MB each.
          </p>
        </section>

        <section className={`${container} mb-20 mt-28 sm:mt-40`}>
          <div className="bg-cta relative isolate flex flex-col items-center gap-8 overflow-hidden rounded-panel px-6 py-16 text-center text-white shadow-[0_1.875rem_3.75rem_-2.2rem_rgb(42_15_134/0.8)] sm:px-14 sm:py-24">
            <span
              aria-hidden="true"
              className="absolute -bottom-40 -left-28 -z-10 size-96 rounded-full border-[3rem] border-white/8"
            />
            <span aria-hidden="true" className="absolute -right-20 -top-24 -z-10 size-72 rounded-full bg-white/8" />
            <div className="flex flex-col items-center">
              <h2 className="max-w-[16ch] font-display text-[clamp(2.2rem,5vw,4rem)] font-semibold leading-[1.02] tracking-[-0.03em] text-balance">
                Start with a document you know well.
              </h2>
              <p className="mt-5 max-w-[46ch] text-lg leading-relaxed text-white/80">
                Ask it something you already know the answer to, then open the source and see whether the quote holds
                up.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <Link href="/signup" className={`${pill} bg-white text-indigo hover:bg-white/90`}>
                Create an account
              </Link>
              <Link href="/login" className={`${pill} border border-white/50 text-white hover:border-white hover:bg-white/10`}>
                Log in
              </Link>
            </div>
          </div>
        </section>
      </main>

      {/* Dark in both themes: the `dark` class flips the colour tokens inside it. */}
      <footer className="dark overflow-hidden border-t border-line bg-paper text-ink">
        <div className={`${container} pt-14`}>
          <div className="flex flex-col gap-3 border-b border-line pb-8 text-sm text-muted sm:flex-row sm:items-center sm:justify-between">
            <Wordmark />
            <p>Built for the ViralLens take-home. Runs on free models.</p>
          </div>
          <p
            aria-hidden="true"
            className="select-none pb-6 pt-6 text-center font-display text-[clamp(5rem,23vw,18.5rem)] font-bold leading-none tracking-[-0.06em] text-ink/6"
          >
            DocSays
          </p>
        </div>
      </footer>
    </div>
  );
}
