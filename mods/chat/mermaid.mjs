// node mermaid.mjs <in.mmd> <out.svg> <bg> <fg>
// Herdr's SVG renderer knows no CSS variables, color-mix() or web fonts: resolve them to plain colours.
import { readFileSync, writeFileSync } from "node:fs";
import { renderMermaidSVG } from "beautiful-mermaid";

const [src, out, bg, fg] = process.argv.slice(2);
// beautiful-mermaid misparses arrows glued to node ids: A-->B gives a node "A--".
const spaceArrows = (s) => s.replace(/(\w)(-->|---|==>|-\.->)/g, "$1 $2").replace(/(-->|---|==>|-\.->)(\w)/g, "$1 $2");
let svg = renderMermaidSVG(spaceArrows(readFileSync(src, "utf8")), { bg, fg });

const vars = { "--bg": bg, "--fg": fg };
for (const [, name, expr] of svg.matchAll(/(--[\w-]+):\s*([^;]+);/g)) if (!(name in vars)) vars[name] = expr.trim();

const hex = (c) => c.replace(/^#/, "").match(/../g).map((h) => parseInt(h, 16));
const mix = (a, p, b) => "#" + hex(a).map((x, i) => Math.round(x * p + hex(b)[i] * (1 - p)).toString(16).padStart(2, "0")).join("");

function resolve(expr) {
  for (let prev = null; prev !== expr;) {
    prev = expr;
    expr = expr.replace(/var\((--[\w-]+)(?:,\s*((?:[^()]|\([^()]*\))*))?\)/g, (m, name, fallback) =>
      name in vars && vars[name] !== m ? vars[name] : fallback ?? m);
    expr = expr.replace(/color-mix\(in srgb,\s*(#[0-9a-fA-F]{6})\s+([\d.]+)%,\s*(#[0-9a-fA-F]{6})\)/g, (_m, a, p, b) => mix(a, p / 100, b));
  }
  return expr;
}
for (const k of Object.keys(vars)) vars[k] = resolve(vars[k]);

svg = svg.replace(/<style>[\s\S]*?<\/style>/, "").replace(/ style="[^"]*"/, "");
svg = resolve(svg).replace(/<text /g, '<text font-family="sans-serif" ');
writeFileSync(out, svg);
