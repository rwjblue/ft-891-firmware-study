import { PATCH_BY_ID, catalogSelectionQuery } from "./catalog.js";

// Reviewing a replacement never selects it. Carry the original catalog choices
// into Mods, but never turn an incomplete report into a different recipe.
export function appendSupersession(host, mod, selection, openDetails) {
  if (!mod.supersededBy) return;
  const target = PATCH_BY_ID[mod.supersededBy];
  const note = document.createElement("p");
  note.className = "supersession small";
  const link = document.createElement("a");
  const params = new URLSearchParams(selection ? catalogSelectionQuery(selection) : "");
  params.set("mod", target.id);
  link.href = `./mods.html?${params}`;
  link.textContent = `Superseded by ${target.shortName}`;
  if (openDetails) {
    link.setAttribute("aria-haspopup", "dialog");
    link.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openDetails(target.id, link);
    });
  }
  note.append(mod.shortName + " · ", link, ". " + mod.supersessionReason);
  host.append(note);
  return link;
}
