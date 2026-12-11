import Image from "next/image";
import { documentSerif } from "@/lib/fonts";
import { AnswerCard, SourceExcerpt } from "./landing/Art";

/**
 * The left half of the sign-in pages on wide screens: the promise, then the proof as a
 * picture (an answer, and the table row its citation points to), over the landing page's
 * desk-at-dusk photo. Decorative pictures; the sentence under the headline says the same
 * thing in words.
 *
 * The panel is always in the dark style (`dark` scope), whatever the theme, because its type
 * sits on a photo: a wash darkens the top behind the headline and the foot behind the cards,
 * and leaves the middle of the picture clear.
 */
export function AuthShowcase() {
  return (
    <section
      className={`${documentSerif.variable} dark relative isolate flex flex-col gap-8 overflow-hidden rounded-panel bg-[#07110e] p-10 text-ink ring-1 ring-white/8 max-lg:hidden xl:p-12`}
    >
      <Image
        src="/landing/how-it-works.webp"
        alt=""
        fill
        priority
        sizes="50vw"
        className="-z-20 object-cover object-[center_45%]"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-10 bg-[linear-gradient(180deg,rgb(7_17_14/0.92)_0%,rgb(7_17_14/0.72)_28%,rgb(7_17_14/0.35)_55%,rgb(7_17_14/0.55)_78%,rgb(7_17_14/0.85)_100%)]"
      />

      <div className="flex flex-col gap-3">
        <p className="max-w-[22ch] font-display text-[clamp(1.85rem,2.5vw,2.4rem)] font-semibold leading-[1.08] tracking-[-0.03em] text-balance">
          <span className="text-heading">Answers from your documents, with </span>
          <span className="text-brand-sweep">the proof attached.</span>
        </p>
        <p className="max-w-[46ch] leading-relaxed text-white/80">
          Every sentence links to the exact words it came from. If your documents don&rsquo;t say it, you are told so.
        </p>
      </div>
      {/* The picture takes whatever height is left and scales to fit it: it is about 30
          units tall and 27 wide, and a size container lets its unit follow both. */}
      <div className="min-h-0 flex-1 @container-size">
        <div className="art-spacing flex h-full flex-col justify-end gap-3 [--art:clamp(0.6rem,min(100cqh/30,100cqw/27),1rem)]">
          <AnswerCard className="relative z-10 shadow-[0_1.5rem_3rem_-1rem_rgb(0_0_0/0.6)]" />
          <SourceExcerpt className="ml-auto rotate-[1.2deg] shadow-[0_1.5rem_3rem_-1rem_rgb(0_0_0/0.6)]" />
        </div>
      </div>
    </section>
  );
}
