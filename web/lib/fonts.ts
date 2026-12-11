import { Source_Serif_4 } from "next/font/google";

/**
 * Only for the drawn document pages (landing page, sign-in pictures): their text is someone
 * else's, not the app's. Pages that show those pictures add `documentSerif.variable`.
 */
export const documentSerif = Source_Serif_4({
  variable: "--font-source-serif",
  subsets: ["latin"],
  weight: ["400", "600"],
  display: "swap",
});
