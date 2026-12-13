export const links = [
  { slug: "index", label: "Overview" },
  { slug: "mods", label: "Mods" },
  { slug: "flash", label: "Web Flasher" },
  { slug: "decoder", label: "Version Decoder" },
  { slug: "simulator", label: "Live Simulator" },
] as const;

export function ogImagePath(slug: string): string {
  return slug === "index" ? "/og-card.png" : `/og-${slug}.png`;
}

export type Page = {
  guide: true;
  slug: string;
  title: string;
  description: string;
  socialTitle: string;
  socialDescription: string;
  imageAlt: string;
  ogImage?: string;
} | {
  guide?: false;
  slug: typeof links[number]["slug"];
  title: string;
  description: string;
  socialTitle: string;
  socialDescription: string;
  twitterDescription?: string;
  imageAlt?: string;
  ogImage?: string;
  bodyClass?: string;
  stylesheet?: string;
};
