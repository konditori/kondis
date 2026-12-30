<script lang="ts">
  import { onMount } from "svelte";

  type Point = [number, number];

  let { active = null }: { active?: number | null } = $props();

  // Start, five controls, finish. Indices 1–5 match the steps in the list.
  const course: Point[] = [
    [92, 492],
    [128, 300],
    [246, 118],
    [462, 150],
    [516, 362],
    [338, 318],
    [306, 494],
  ];
  const controlRadius = 17;
  const finishRadius = 15;

  const width = 600;
  const height = 580;

  // A made-up hillside: two hills, a knoll and some noise, traced into
  // contour lines with marching squares so the lines never cross.
  function elevation(x: number, y: number) {
    const bump = (cx: number, cy: number, sx: number, sy: number) =>
      Math.exp(-(((x - cx) / sx) ** 2 + ((y - cy) / sy) ** 2) / 2);
    return (
      1.0 * bump(170, 190, 150, 120) +
      0.85 * bump(500, 380, 120, 150) +
      0.4 * bump(330, 505, 70, 45) +
      0.25 * bump(330, 250, 200, 60) +
      0.07 * Math.sin(x / 41 + y / 67) * Math.cos(y / 37 - x / 83)
    );
  }

  function contourPaths(step: number, levels: number[]) {
    const cols = Math.ceil(width / step) + 1;
    const rows = Math.ceil(height / step) + 1;
    const grid: number[][] = Array.from({ length: rows + 1 }, (_, j) =>
      Array.from({ length: cols + 1 }, (_, i) => elevation(i * step, j * step)),
    );
    const edges: Record<number, [number, number][]> = {
      1: [[3, 2]],
      2: [[2, 1]],
      3: [[3, 1]],
      4: [[0, 1]],
      5: [
        [3, 0],
        [2, 1],
      ],
      6: [[0, 2]],
      7: [[3, 0]],
      8: [[3, 0]],
      9: [[0, 2]],
      10: [
        [0, 1],
        [3, 2],
      ],
      11: [[0, 1]],
      12: [[3, 1]],
      13: [[2, 1]],
      14: [[3, 2]],
    };
    return levels.map((level, n) => {
      let d = "";
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          const v = [
            grid[j][i],
            grid[j][i + 1],
            grid[j + 1][i + 1],
            grid[j + 1][i],
          ];
          const x = i * step;
          const y = j * step;
          const index =
            (v[0] > level ? 8 : 0) |
            (v[1] > level ? 4 : 0) |
            (v[2] > level ? 2 : 0) |
            (v[3] > level ? 1 : 0);
          const point = (edge: number) => {
            const lerp = (a: number, b: number) => (level - a) / (b - a);
            if (edge === 0) return [x + step * lerp(v[0], v[1]), y];
            if (edge === 1) return [x + step, y + step * lerp(v[1], v[2])];
            if (edge === 2) return [x + step * lerp(v[3], v[2]), y + step];
            return [x, y + step * lerp(v[0], v[3])];
          };
          for (const [from, to] of edges[index] ?? []) {
            const a = point(from);
            const b = point(to);
            d += `M${a[0].toFixed(0)} ${a[1].toFixed(0)}L${b[0].toFixed(0)} ${b[1].toFixed(0)}`;
          }
        }
      }
      return { d, index: n % 5 === 4 };
    });
  }

  const contours = contourPaths(
    6,
    Array.from({ length: 13 }, (_, n) => 0.08 + n * 0.075),
  );

  // Course lines stop at the edge of each symbol, like on a printed map.
  const legs = course.slice(1).map((to, i) => {
    const from = course[i];
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const length = Math.hypot(dx, dy);
    const startGap = i === 0 ? 20 : controlRadius + 3;
    const endGap =
      i === course.length - 2 ? finishRadius + 9 : controlRadius + 3;
    const ux = dx / length;
    const uy = dy / length;
    return {
      x1: from[0] + ux * startGap,
      y1: from[1] + uy * startGap,
      x2: to[0] - ux * endGap,
      y2: to[1] - uy * endGap,
    };
  });

  const [sx, sy] = course[0];
  const firstLeg = Math.atan2(course[1][1] - sy, course[1][0] - sx);
  const startTriangle = [0, 1, 2]
    .map((k) => {
      const a = firstLeg + (k * 2 * Math.PI) / 3;
      return `${(sx + Math.cos(a) * 19).toFixed(1)},${(sy + Math.sin(a) * 19).toFixed(1)}`;
    })
    .join(" ");

  // Where each control number sits relative to its circle.
  const labelOffsets: Point[] = [
    [-34, 6],
    [-28, -22],
    [30, -20],
    [32, 18],
    [-14, -28],
  ];

  let figure: HTMLElement;
  let state = $state<"static" | "armed" | "drawn">("static");

  onMount(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const rect = figure.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.85) return;
    state = "armed";
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          state = "drawn";
          observer.disconnect();
        }
      },
      { threshold: 0.45 },
    );
    observer.observe(figure);
    return () => observer.disconnect();
  });
</script>

<figure class="course-map {state}" bind:this={figure}>
  <svg
    viewBox="0 0 {width} {height}"
    role="img"
    aria-label="An orienteering map with a course from the start triangle through five numbered controls to the finish."
  >
    <defs>
      <clipPath id="map-sheet">
        <rect {width} {height} rx="6" />
      </clipPath>
    </defs>
    <rect class="paper" {width} {height} rx="6" />
    <g clip-path="url(#map-sheet)">
      <path
        class="water"
        d="M432 520c22-26 78-34 112-12 30 20 46 64 20 84H418c-10-24-4-52 14-72Z"
      />
      <path
        class="water"
        d="M14 70c26-30 82-28 98 4 14 28-12 58-50 60-38 2-70-36-48-64Z"
      />
      {#each contours as contour, i (i)}
        <path class="contour" class:index={contour.index} d={contour.d} />
      {/each}
      <path
        class="trail"
        d="M-10 404c60-12 92 18 150 4s84-62 140-58 92 52 156 40 94-60 180-72"
      />
      <path class="trail" d="M368 -10c-8 60 26 102 12 160s-58 82-40 146" />
      {#each [70, 230, 390, 550] as x (x)}
        <line class="north" x1={x} y1="0" x2={x + 18} y2={height} />
      {/each}
    </g>

    <g class="course">
      {#each legs as leg, i (i)}
        <line
          class="leg"
          style="--i: {i}"
          pathLength="1"
          x1={leg.x1}
          y1={leg.y1}
          x2={leg.x2}
          y2={leg.y2}
        />
      {/each}

      <polygon class="symbol" style="--i: -1" points={startTriangle} />

      {#each course.slice(1, -1) as [x, y], i (i)}
        <g class="control" class:active={active === i + 1} style="--i: {i}">
          <circle cx={x} cy={y} r={controlRadius} />
          <text x={x + labelOffsets[i][0]} y={y + labelOffsets[i][1]}
            >{i + 1}</text
          >
        </g>
      {/each}

      <g class="symbol" style="--i: {legs.length - 1}">
        <circle cx={course[6][0]} cy={course[6][1]} r={finishRadius} />
        <circle cx={course[6][0]} cy={course[6][1]} r={finishRadius - 6} />
      </g>
    </g>
  </svg>
</figure>

<style>
  .course-map {
    margin: 0;
    --contour: color-mix(in srgb, var(--accent-text) 30%, var(--page));
    --water: color-mix(in srgb, #6d9bb8 22%, var(--page));
  }
  :global([data-theme="dark"]) .course-map {
    --contour: color-mix(in srgb, var(--accent-text) 24%, var(--page));
    --water: color-mix(in srgb, #6d9bb8 18%, var(--page));
  }
  svg {
    display: block;
    width: 100%;
    height: auto;
    overflow: visible;
  }
  .paper {
    fill: var(--surface);
    stroke: var(--border);
  }
  .north {
    stroke: #4f7fa3;
    stroke-width: 1;
    opacity: 0.35;
  }
  .water {
    fill: var(--water);
  }
  .contour {
    fill: none;
    stroke: var(--contour);
    stroke-width: 1.1;
    stroke-linecap: round;
  }
  .contour.index {
    stroke-width: 2;
  }
  .trail {
    fill: none;
    stroke: var(--text-muted);
    stroke-width: 1.4;
    stroke-dasharray: 7 5;
    opacity: 0.55;
  }
  .leg,
  .symbol,
  .control circle {
    fill: none;
    stroke: var(--course);
    stroke-width: 3;
    stroke-linejoin: round;
  }
  .control text {
    fill: var(--course);
    font-family: var(--font-display);
    font-size: 25px;
    font-weight: 700;
    text-anchor: middle;
    dominant-baseline: middle;
  }
  .control circle {
    transition:
      stroke-width 160ms,
      fill 160ms;
  }
  .control.active circle {
    stroke-width: 5;
    fill: color-mix(in srgb, var(--course) 16%, transparent);
  }

  .armed .leg {
    stroke-dasharray: 1;
    stroke-dashoffset: 1;
  }
  .armed .control,
  .armed .symbol {
    opacity: 0;
  }
  .drawn .leg {
    stroke-dasharray: 1;
    animation: draw 420ms ease-in-out both;
    animation-delay: calc(var(--i) * 420ms + 260ms);
  }
  .drawn .control,
  .drawn .symbol {
    animation: appear 220ms ease-out both;
    animation-delay: calc(var(--i) * 420ms + 680ms);
  }
  @keyframes draw {
    from {
      stroke-dashoffset: 1;
    }
    to {
      stroke-dashoffset: 0;
    }
  }
  @keyframes appear {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
</style>
