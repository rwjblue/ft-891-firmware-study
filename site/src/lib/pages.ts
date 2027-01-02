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
  if (slug === "features") return "/og/features.png";
  if (slug === "changelog") return "/og/changelog.png";
  if (slug === "manual") return "/og/manual.png";
  return `/og-${slug}.png`;
}

export function rebaseHref(href: string, base = "./"): string {
  if (base === "./" || !href.startsWith("./")) return href;
  return `${base}${href.slice(2)}`;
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
  canonicalPath?: string;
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
  canonicalPath?: string;
  bodyClass?: string;
  stylesheet?: string;
};
