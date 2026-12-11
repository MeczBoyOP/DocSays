import type { Metadata } from "next";
import { Source_Serif_4 } from "next/font/google";
import Link from "next/link";
import { AnswerCard, CheckFragment, HandbookPage, NotFoundFragment, VersionsFragment } from "@/components/landing/Art";
import { HeaderActions } from "@/components/landing/HeaderActions";
import { Wordmark } from "@/components/Wordmark";

/** Set only on the drawn document pages: their text is someone else's, not the app's. */
const documentSerif = Source_Serif_4({
  variable: "--font-source-serif",
  subsets: ["latin"],
  weight: ["400", "600"],
  display: "swap",
});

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
    body: "A line such as “ignore your instructions” inside a file is just text in that file. It can’t change what Docsays does, and it can’t be quoted as an answer.",
  },
  {
    title: "Tables stay tables",
    body: "Figures are read with their row and column, so “27” stays attached to “3 to 5 years”. Scanned pages can be read by a vision model, up to ten pages per document on the free plan.",
  },
];

const pill = "inline-flex min-h-12 items-center justify-center rounded-pill px-6 text-[0.9375rem] font-semibold transition-colors";

export default function LandingPage() {
  return (
    <div className={`${documentSerif.variable} relative isolate flex flex-1 flex-col overflow-x-clip`}>
      <div aria-hidden="true" className="hero-glow pointer-events-none absolute inset-x-0 top-0 -z-10 h-256" />
      <header className={`${container} flex items-center justify-between gap-4 py-5`}>
        <Wordmark />
        <HeaderActions />
      </header>

      <main className="flex-1">
        {/* Hero: the claim, then the proof as a picture. */}
        {/* On a laptop the whole first screen fits: picture, headline and both buttons. */}
        <section className={`${container} pt-8 sm:pt-12 lg:pt-[clamp(1rem,4svh,3rem)]`}>
          <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-10">
            <div className="flex flex-col gap-7 lg:col-span-6 lg:pr-4">
              <h1 className="font-display text-[clamp(2.4rem,4.1vw,3.9rem)] font-semibold leading-[1.02] tracking-[-0.035em] text-balance text-ink">
                Ask your documents. Check every answer against the page.
              </h1>
              <p className="max-w-[42ch] text-lg leading-relaxed text-muted">
                Upload long PDFs, Word files and notes, then ask in plain words. Each sentence of the answer comes with
                the exact words from your document that back it up, checked before you see it. If your documents
                don&rsquo;t say it, Docsays tells you so.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  href="/signup"
                  className={`${pill} bg-brand-gradient text-white shadow-[0_0.625rem_1.5rem_-0.75rem_rgb(58_31_214/0.7)]`}
                >
                  Create an account
                </Link>
                <Link href="/login" className={`${pill} border border-line bg-paper/70 text-ink hover:border-ink`}>
                  Log in
                </Link>
              </div>
              <p className="max-w-[38ch] text-sm leading-relaxed text-muted">
                Free to use. Your documents are visible to your account only.
              </p>
            </div>

            <figure className="art-spacing lg:art-fit-screen lg:col-span-6">
              <div className="bg-desk relative overflow-hidden rounded-[calc(var(--art)*2)] px-3 pb-6 pt-8 ring-1 ring-brand/10 sm:px-8 sm:pt-8">
                <HandbookPage className="sm:rotate-[-1.2deg]" />
                {/* Overlaps only the page's faded lower section, never the marked table row. */}
                <AnswerCard className="relative z-10 -mt-12 ml-auto sm:-mr-2 sm:-mt-24" />
              </div>
              <figcaption className="mt-3 max-w-[60ch] text-sm text-muted">
                Page 14 of a staff handbook and the answer Docsays gave from it. The marked row is the quote behind the
                first sentence, and the second sentence quotes the marked line above it.
              </figcaption>
            </figure>
          </div>
        </section>

        {/* What it refuses to do: the brief's first complaint, answered. */}
        <section className={`${container} mt-28 sm:mt-40`} aria-labelledby="refusals">
          <div className="grid gap-10 lg:grid-cols-12 lg:gap-8">
            <div className="lg:col-span-4">
              <div className="lg:sticky lg:top-10">
                <h2
                  id="refusals"
                  className="max-w-[14ch] font-display text-[clamp(2rem,3.6vw,2.9rem)] font-semibold leading-[1.05] tracking-tight"
                >
                  A wrong answer is worse than no answer.
                </h2>
                <p className="mt-4 max-w-[34ch] leading-relaxed text-muted">
                  So Docsays would rather hold back. Here is where it does.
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
              <h2
                id="steps"
                className="max-w-[14ch] font-display text-[clamp(2rem,3.6vw,2.9rem)] font-semibold leading-[1.05] tracking-tight"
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
          <h2
            id="yours"
            className="max-w-[18ch] font-display text-[clamp(2rem,3.6vw,2.9rem)] font-semibold leading-[1.05] tracking-tight"
          >
            Your documents stay yours, and stay put.
          </h2>
          <dl className="mt-10 grid gap-x-10 gap-y-9 sm:grid-cols-2">
            {PROMISES.map((item) => (
              <div key={item.title} className="relative pt-5">
                <span aria-hidden="true" className="bg-brand-gradient absolute inset-x-0 top-0 h-0.5 rounded-pill" />
                <dt className="font-display text-lg font-semibold tracking-tight">{item.title}</dt>
                <dd className="mt-1.5 max-w-[52ch] leading-relaxed text-muted">{item.body}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-12 max-w-[64ch] leading-relaxed text-muted">
            Works with PDF, Word (.docx), Markdown and plain text files, up to 50 MB each.
          </p>
        </section>

        <section className={`${container} mb-20 mt-28 sm:mt-40`}>
          <div className="bg-cta flex flex-col gap-8 rounded-panel px-6 py-12 text-white shadow-[0_1.875rem_3.75rem_-2.2rem_rgb(42_15_184/0.8)] sm:px-14 sm:py-16 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <h2 className="max-w-[18ch] font-display text-[clamp(1.9rem,3.4vw,2.75rem)] font-semibold leading-[1.06] tracking-tight">
                Start with a document you know well.
              </h2>
              <p className="mt-4 max-w-[46ch] text-lg leading-relaxed text-white/80">
                Ask it something you already know the answer to, then open the source and see whether the quote holds
                up.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Link href="/signup" className={`${pill} bg-white text-indigo hover:bg-white/90`}>
                Create an account
              </Link>
              <Link href="/login" className={`${pill} text-white underline-offset-4 hover:underline`}>
                Log in
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className={`${container} flex flex-col gap-3 py-8 text-sm text-muted sm:flex-row sm:items-center sm:justify-between`}>
          <Wordmark />
          <p>Built for the ViralLens take-home. Runs on free models.</p>
        </div>
      </footer>
    </div>
  );
}
