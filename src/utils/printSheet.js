// Print a coloring page from a mounted PrintSheet (components/PrintSheet.jsx).
// Swap the sheet to `bigSrc`, wait (at most 5 s) for it to decode, then print.
export async function printWhenDecoded(img, bigSrc, fallbackSrc) {
  if (img && bigSrc) {
    img.src = bigSrc;
    try {
      await Promise.race([img.decode(), new Promise((_, reject) => window.setTimeout(() => reject(new Error("slow")), 5000))]);
    } catch {
      if (fallbackSrc) {
        img.src = fallbackSrc;
        try { await img.decode(); } catch { /* print what there is */ }
      }
    }
  }
  window.print();
}
