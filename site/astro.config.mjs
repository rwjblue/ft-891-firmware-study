import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://ft891.n1rwj.com",
  output: "static",
  build: { format: "preserve" },
  trailingSlash: "never",
  publicDir: "./.stage/public",
  compressHTML: false,
});
