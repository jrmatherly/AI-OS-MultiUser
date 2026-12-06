// Times marked's lexer + walkTokens (as linksOf does) on crafted 1 MiB inputs.
const { Marked } = await import(process.argv[2]);
const N = 1_048_576;
const fill = (unit) => unit.repeat(Math.ceil(N / unit.length)).slice(0, N);
const cases = {
  plain: fill("hello world. "),
  "unmatched *": fill("*a "),
  "unmatched _": fill("_a "),
  "open [": fill("["),
  "open ![": fill("!["),
  "adjacent links": fill("[a](b)"),
  "email local part": fill("a") + "@",
  "nested >": fill(">"),
  "nested - lists": Array.from({ length: 2000 }, (_, i) => " ".repeat(i * 2) + "- x").join("\n").slice(0, N),
  "html <": fill("<a "),
  "backticks": fill("`a"),
  "table": "|a|b|\n|-|-|\n" + fill("|x|y|\n"),
  "link refs": fill("[a]: b\n"),
  "autolink <": fill("<http://a"),
  "entities": fill("&#"),
};
for (const [name, text] of Object.entries(cases)) {
  const p = new Marked();
  const t = performance.now();
  let n = 0;
  try { p.walkTokens(p.lexer(text), () => { n++; }); } catch (e) { console.log(name.padEnd(18), "THREW", e.constructor.name); continue; }
  console.log(name.padEnd(18), `${(performance.now() - t).toFixed(0)} ms`, `${n} tokens`);
}
