// Текстове прев'ю протоколу і порядкове порівняння «було / стане»,
// щоб Claude показав Татьяні правку до запису в Drive.
import { layout, blockText } from "./render.js";

export function protocolText(p, settings = {}, style) {
  if (!p) return "";
  return layout(p, settings, style).map(blockText).filter((t, i, arr) => t || arr[i - 1]).join("\n");
}

// Простий LCS-диф по рядках. Протоколи невеликі, тож O(n·m) достатньо.
export function lineDiff(before, after) {
  const a = before ? before.split("\n") : [];
  const b = after.split("\n");
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const out = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push(`  ${a[i]}`); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(`- ${a[i++]}`);
    else out.push(`+ ${b[j++]}`);
  }
  while (i < a.length) out.push(`- ${a[i++]}`);
  while (j < b.length) out.push(`+ ${b[j++]}`);
  // Стискаємо довгі незмінні ділянки, лишаючи по 2 рядки контексту.
  const keep = out.map((l, k) => l[0] !== " " || out.slice(Math.max(0, k - 2), k + 3).some((x) => x[0] !== " "));
  const res = [];
  out.forEach((l, k) => { if (keep[k]) res.push(l); else if (res.at(-1) !== "  …") res.push("  …"); });
  return res.join("\n");
}
