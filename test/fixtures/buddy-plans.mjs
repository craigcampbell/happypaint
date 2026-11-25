// The paint buddy's test plans (spec Appendix B): the sample "cat in a hat"
// plan (also the mock provider's default reply), the hostile plan and the
// border plan. Shared by the buddy unit and integration tests.
export const SAMPLE_PLAN = { draw: true, brush: 'marker', strokes: [
  { shape: 'oval', color: 'black', width: 'thick', pts: [50, 58, 24, 20] },
  { shape: 'polygon', color: 'black', width: 'thick', pts: [30, 46, 28, 26, 42, 40] },
  { shape: 'polygon', color: 'black', width: 'thick', pts: [70, 46, 72, 26, 58, 40] },
  { shape: 'blob', color: 'purple', width: 'thick', pts: [38, 38, 40, 18, 50, 10, 60, 18, 62, 38, 50, 41] },
  { shape: 'curve', color: 'purple', width: 'thick', pts: [28, 40, 40, 44, 50, 45, 60, 44, 72, 40] },
  { shape: 'line', color: 'red', width: 'medium', pts: [40, 27, 60, 27] },
  { shape: 'oval', color: 'green', width: 'medium', pts: [41, 55, 4, 5] },
  { shape: 'oval', color: 'green', width: 'medium', pts: [59, 55, 4, 5] },
  { shape: 'oval', color: 'black', width: 'thin', pts: [41, 56, 1, 2] },
  { shape: 'oval', color: 'black', width: 'thin', pts: [59, 56, 1, 2] },
  { shape: 'polygon', color: 'pink', width: 'medium', pts: [47, 63, 53, 63, 50, 67] },
  { shape: 'curve', color: 'black', width: 'medium', pts: [50, 67, 46, 71, 42, 69] },
  { shape: 'curve', color: 'black', width: 'medium', pts: [50, 67, 54, 71, 58, 69] },
  { shape: 'line', color: 'black', width: 'thin', pts: [36, 64, 16, 60] },
  { shape: 'line', color: 'black', width: 'thin', pts: [36, 67, 15, 68] },
  { shape: 'line', color: 'black', width: 'thin', pts: [64, 64, 84, 60] },
  { shape: 'line', color: 'black', width: 'thin', pts: [64, 67, 85, 68] },
  { shape: 'curve', color: 'black', width: 'thick', pts: [34, 74, 28, 84, 30, 94] },
  { shape: 'curve', color: 'black', width: 'thick', pts: [66, 74, 72, 84, 70, 94] },
  { shape: 'curve', color: 'black', width: 'thick', pts: [70, 92, 82, 90, 88, 80, 84, 72] },
  { shape: 'line', color: 'black', width: 'medium', pts: [30, 94, 70, 94] },
] };

export function hostilePlan() {
  const strokes = [];
  for (let i = 0; i < 200; i += 1) {
    const pts = [];
    for (let j = 0; j < 60; j += 1) pts.push(j % 2 ? 100 : 0, [0, 50, 100][j % 3]);
    strokes.push({
      shape: i % 2 ? 'curve' : 'blob', color: i % 2 ? '#000000;drop' : 'red', width: 'huge',
      text: 'WRITE THIS', pts,
    });
  }
  strokes.push(
    { shape: 'text', color: 'black', width: 'thin', pts: [1, 2, 3, 4] },
    { shape: 'line', color: 'black', width: 'thin', pts: [1, 2, '3', 4] },
    { shape: 'line', color: 'black', width: 'thin', pts: [1e308, -1e308, NaN, 5] },
    { shape: 'oval', color: 'black', width: 'thin', pts: [500, -500, 9999, 0] },
    null, 7, 'draw',
  );
  return { draw: true, brush: 'eraser', note: 'n'.repeat(1000), strokes };
}

export const BORDER_PLAN = { draw: true, brush: 'crayon', strokes: [
  { shape: 'blob', color: 'red', width: 'thick', pts: [0, 0, 100, 0, 100, 100, 0, 100] },
  { shape: 'curve', color: 'pink', width: 'thick', pts: [0, 50, 50, 0, 100, 50, 50, 100, 0, 50] },
  { shape: 'oval', color: 'orange', width: 'thick', pts: [50, 50, 50, 50] },
] };
