export const links = [
  { slug: "index", label: "Overview" },
  { slug: "mods", label: "Mods" },
  { slug: "flash", label: "Web Flasher" },
  { slug: "decoder", label: "Version Decoder" },
  { slug: "simulator", label: "Live Simulator" },
] as const;

export type Page = {
  guide: true;
  slug: string;
  title: string;
} | {
  guide?: false;
  slug: typeof links[number]["slug"];
  title: string;
  description: string;
  socialTitle: string;
  socialDescription: string;
  twitterDescription?: string;
  imageAlt?: string;
  bodyClass?: string;
  stylesheet?: string;
};
