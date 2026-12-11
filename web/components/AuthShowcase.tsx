import { documentSerif } from "@/lib/fonts";
import { AnswerCard, SourceExcerpt } from "./landing/Art";

/**
 * The left half of the sign-in pages on wide screens: the promise, then the proof as a
 * picture (an answer, and the table row its citation points to). Decorative pictures;
 * the sentence under the headline says the same thing in words.
 */
export function AuthShowcase() {
  return (
    <section className={`${documentSerif.variable} bg-desk relative isolate flex flex-col gap-8 overflow-hidden rounded-panel p-10 ring-1 ring-brand/10 max-lg:hidden xl:p-12`}>
      <div aria-hidden="true" className="hero-glow pointer-events-none absolute inset-0 -z-10" />
      <div className="flex flex-col gap-3">
        <p className="max-w-[22ch] font-display text-[clamp(1.85rem,2.5vw,2.4rem)] font-semibold leading-[1.08] tracking-tight text-balance text-ink">
          Answers from your documents, with the proof attached.
        </p>
        <p className="max-w-[46ch] leading-relaxed text-muted">
          Every sentence links to the exact words it came from. If your documents don&rsquo;t say it, you are told so.
        </p>
      </div>
      {/* The picture takes whatever height is left and scales to fit it: it is about 30
          units tall and 27 wide, and a size container lets its unit follow both. */}
      <div className="min-h-0 flex-1 [container-type:size]">
        <div className="art-spacing flex h-full flex-col justify-center gap-3 [--art:clamp(0.6rem,min(100cqh/30,100cqw/27),1rem)]">
          <AnswerCard className="relative z-10" />
          <SourceExcerpt className="ml-auto rotate-[1.2deg]" />
        </div>
      </div>
    </section>
  );
}
