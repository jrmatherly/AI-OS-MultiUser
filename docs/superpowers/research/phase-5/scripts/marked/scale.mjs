const { Marked } = await import(process.argv[2]);
for (const kb of [64, 128, 256, 512, 1024]) {
  const N = kb * 1024; let s = ""; let i = 0;
  while (s.length < N) { s += " ".repeat(i * 2) + "- x\n"; i++; }
  s = s.slice(0, N);
  const p = new Marked(); const t = performance.now();
  p.walkTokens(p.lexer(s), () => {});
  console.log(`${kb} KiB nested list: ${(performance.now() - t).toFixed(0)} ms`);
}
