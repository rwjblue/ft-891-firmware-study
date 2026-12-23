export const links = [
  { slug: "index", label: "Overview" },
  { slug: "features", label: "Features" },
  { slug: "manual", label: "Manual" },
  { slug: "flash", label: "Install" },
  { slug: "decoder", label: "My Firmware" },
  { slug: "presets", label: "Presets" },
  { slug: "changelog", label: "Changelog" },
  { slug: "simulator", label: "Live Simulator" },
] as const;

export function ogImagePath(slug: string): string {
  if (slug === "index") return "/og-card.png";
  if (slug === "features") return "/og-mods.png";
  return `/og-${slug}.png`;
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
  slug: typeof links[number]["slug"] | "sdk";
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
