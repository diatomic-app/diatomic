// Conway's Game of Life on a grid of square dots, seeded and kept alive by Perlin noise.
// Cells are green or purple depending on a second, slower noise field. With
// prefers-reduced-motion the page draws one still frame and never animates.
/* global p5 */

const CELL = 14;
const DOT = 0.62; // dot size as a share of the cell
const FPS = 9;
const GREEN = [43, 214, 123];
const PURPLE = [155, 107, 255];

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

function sketch(p) {
  let cols = 0;
  let rows = 0;
  let grid = new Uint8Array(0);
  let next = new Uint8Array(0);
  let age = new Uint16Array(0);
  let t = 0;

  const idx = (x, y) => ((y + rows) % rows) * cols + ((x + cols) % cols);

  function seed() {
    cols = Math.ceil(p.width / CELL);
    rows = Math.ceil(p.height / CELL);
    grid = new Uint8Array(cols * rows);
    next = new Uint8Array(cols * rows);
    age = new Uint16Array(cols * rows);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        // Noise makes clustered islands instead of uniform static.
        const n = p.noise(x * 0.09, y * 0.09);
        grid[idx(x, y)] = n > 0.52 && p.random() < 0.55 ? 1 : 0;
      }
    }
  }

  function step() {
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx || dy) n += grid[idx(x + dx, y + dy)];
          }
        }
        const i = idx(x, y);
        const alive = grid[i] === 1;
        next[i] = (alive && (n === 2 || n === 3)) || (!alive && n === 3) ? 1 : 0;
        age[i] = next[i] ? Math.min(age[i] + 1, 60) : 0;
      }
    }
    // A drifting noise field sparks new life where it peaks, so the board never settles.
    t += 0.03;
    for (let k = 0; k < cols * rows * 0.004; k++) {
      const x = Math.floor(p.random(cols));
      const y = Math.floor(p.random(rows));
      if (p.noise(x * 0.06, y * 0.06, t) > 0.6) next[idx(x, y)] = 1;
    }
    [grid, next] = [next, grid];
  }

  function draw() {
    p.background(10, 10, 15);
    p.noStroke();
    const size = CELL * DOT;
    const pad = (CELL - size) / 2;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = idx(x, y);
        if (!grid[i]) continue;
        const hue = p.noise(x * 0.025 + 100, y * 0.025, t * 0.3);
        const c = hue > 0.5 ? GREEN : PURPLE;
        // New cells glow a little brighter, older ones fade back.
        const alpha = 34 + Math.max(0, 40 - age[i] * 3);
        p.fill(c[0], c[1], c[2], alpha);
        p.rect(x * CELL + pad, y * CELL + pad, size, size, 1.5);
      }
    }
  }

  p.setup = () => {
    p.createCanvas(window.innerWidth, window.innerHeight);
    p.pixelDensity(Math.min(window.devicePixelRatio || 1, 2));
    p.frameRate(FPS);
    p.noiseDetail(4, 0.5);
    seed();
    if (reduceMotion.matches) {
      for (let k = 0; k < 12; k++) step();
      draw();
      p.noLoop();
    }
  };

  p.draw = () => {
    step();
    draw();
  };

  p.windowResized = () => {
    p.resizeCanvas(window.innerWidth, window.innerHeight);
    seed();
    if (reduceMotion.matches) {
      for (let k = 0; k < 12; k++) step();
      draw();
    }
  };

  reduceMotion.addEventListener("change", () => {
    if (reduceMotion.matches) p.noLoop();
    else p.loop();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) p.noLoop();
    else if (!reduceMotion.matches) p.loop();
  });
}

p5.disableFriendlyErrors = true;
new p5(sketch, document.getElementById("life"));
