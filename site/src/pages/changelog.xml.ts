import feeds from "../../.stage/feeds.json";

export function GET() {
  return new Response(feeds.changelog, {
    headers: { "Content-Type": "application/atom+xml; charset=utf-8" },
  });
}
