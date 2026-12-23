import { PATCH_BY_ID, catalogSelectionQuery } from "./catalog.js";

// Reviewing a replacement never selects it. Carry the original catalog choices
// into Mods, but never turn an incomplete report into a different recipe.
export function appendSupersession(host, mod, selection, openDetails) {
  const replacementId = mod.supersededBy || mod.replacedBy;
  if (!replacementId) return;
  const target = PATCH_BY_ID[replacementId];
  if (!target) return;
  const note = document.createElement("p");
  note.className = "supersession small";
  const link = document.createElement("a");
  const params = new URLSearchParams(selection ? catalogSelectionQuery(selection) : "");
  params.set("mod", target.id);
  link.href = `./features.html?${params}`;
  if (mod.supersededBy) {
    link.textContent = `Superseded by ${target.shortName}`;
    note.append(mod.shortName + " · ", link, ". " + mod.supersessionReason);
  } else {
    link.textContent = `Review ${target.shortName}`;
    note.append(mod.shortName + " · ", link, ". " + mod.retirementReason);
  }
  if (openDetails) {
    link.setAttribute("aria-haspopup", "dialog");
    link.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openDetails(target.id, link);
    });
  }
  host.append(note);
  return link;
}
