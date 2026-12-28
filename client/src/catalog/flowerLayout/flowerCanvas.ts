/** 从头找一个阵：只有两种亲本的在一张画布上配对，几条配方一起种的按共享的亲本拆开，或者按几种颜色一起找。 */
import {
  resolveSpawnMask, CUSTOM_GARDEN_MAX_SIZE, PAIR_DIRS, NEIGHBOR_DR8, NEIGHBOR_DC8, evaluateGarden,
  type SpaceMode, type BoundaryMode, type FlowerPlantCell, type PlantedGarden,
} from '@/catalog/flowerGarden';
import {
  FLOWER_RECIPES, getMultiRecipeTopology, getFamilyRecipes, getMultiRecipeByproductColors,
  type FlowerFamilyId, type FlowerColorId,
} from '@/catalog/flowerHybrid';
import {
  flowerBudget, summarizeFlowerLayout, type QuantityMode, type SolveObjective, type SolveMultiRecipeParams,
  type SolveMultiRecipeResult,
} from './flowerRequest';
import {
  createFastEvalContext, fastEvaluateGrid, isBetterScore, fastEvaluateMultiGrid, FlowerSearchInterrupted,
  createFastMultiEvalContext, type FastMultiEvalContext, type CandidateScore,
} from './flowerScore';

export interface SolveLayoutParams {
  family: FlowerFamilyId;
  parentA: FlowerColorId;
  parentB: FlowerColorId;
  targetColor: FlowerColorId;
  spaceMode: SpaceMode;
  rows: number;
  cols: number;
  obstacles?: ReadonlyArray<boolean>;
  boundaryMode: BoundaryMode;
  quantityMode: QuantityMode;
  countA: number;
  countB: number;
  totalCount: number;
  strictNoByproduct: boolean;
  objective: SolveObjective;
  effectiveRate: number;
}

export interface SolveLayoutResult extends PlantedGarden {
  usedA: number;
  usedB: number;
  unusedA: number;
  unusedB: number;
  bestSplit?: { countA: number; countB: number };
}

/** 填满模式只尝试清理周围八格均无出苗位的花。是否保留还要比较移除前后的配对收益。 */
function hasSpawnSlot(grid: Int8Array, idx: number, ctx: FastMultiEvalContext): boolean {
  const { rows, cols, openGrass } = ctx;
  const r = Math.floor(idx / cols);
  const c = idx % cols;
  return resolveSpawnMask(r, c, (nr, nc) => {
    if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) return openGrass;
    return grid[nr * cols + nc] === 0;
  }) !== 0;
}

const PAIR_SEARCH_SIDE = 32;
const MULTI_SEARCH_SIDE = 28;
export const EXPANDED_SEARCH_SIDE = 48;
const customSide = (side: number) => Math.max(3, Math.min(CUSTOM_GARDEN_MAX_SIZE, side));

// 每次候选评分扫描整张画布。大田按每个起点的候选数估算开销，
// 在由中心到边缘的序列上分层取样，两轮使用不同偏移，避免只调整中心。
function sampleLargeGarden(
  indices: number[],
  area: number,
  trialsPerCell: number,
  pass: number,
): number[] {
  const limit = Math.max(1, Math.floor(1_200_000 / (area * trialsPerCell)));
  if (indices.length <= limit) return indices;
  const step = indices.length / limit;
  const offset = pass % 2 === 0 ? 0.25 : 0.75;
  return Array.from({ length: limit }, (_, i) => indices[Math.floor((i + offset) * step)]);
}

/** 在指定画布与数量预算 (maxA, maxB) 内求解最优阵型（核心底层求解器） */
function solveOnCanvas(
  rows: number,
  cols: number,
  obstacles: ReadonlyArray<boolean>,
  openGrass: boolean,
  selfCross: boolean,
  aByproduct: boolean,
  bByproduct: boolean,
  maxA: number,
  maxB: number,
  unlimitedQuantity: boolean,
  strictNoByproduct: boolean,
  objective: SolveObjective,
  effectiveRate: number,
  expanded: boolean,
  fastProbe = false,
  stop?: () => boolean,
): { grid: Int8Array; score: CandidateScore; usedA: number; usedB: number } {
  const total = rows * cols;
  const ctx = createFastEvalContext(
    rows,
    cols,
    openGrass,
    selfCross,
    aByproduct,
    bByproduct,
    effectiveRate,
  );
  ctx.stop = stop;

  const playable: number[] = [];
  for (let i = 0; i < total; i++) {
    if (!obstacles[i]) playable.push(i);
  }

  const baseGrid = new Int8Array(total);
  for (let i = 0; i < total; i++) {
    if (obstacles[i]) baseGrid[i] = -1;
  }

  const effMaxA = unlimitedQuantity ? playable.length : Math.min(playable.length, Math.max(0, maxA));
  const effMaxB = selfCross
    ? 0
    : unlimitedQuantity
      ? playable.length
      : Math.min(playable.length, Math.max(0, maxB));

  if (playable.length === 0 || (effMaxA === 0 && effMaxB === 0)) {
    return { grid: baseGrid, score: fastEvaluateGrid(baseGrid, ctx), usedA: 0, usedB: 0 };
  }

  // 计算可种区域重心，用于居中构造
  let centerR = 0;
  let centerC = 0;
  for (const idx of playable) {
    centerR += Math.floor(idx / cols);
    centerC += idx % cols;
  }
  centerR /= playable.length;
  centerC /= playable.length;

  const orderFrom = (row: number, col: number) => {
    const distance = (idx: number) => Math.hypot(Math.floor(idx / cols) - row, (idx % cols) - col);
    return [...playable].sort((a, b) => distance(a) - distance(b));
  };
  const playableSortedCenter = orderFrom(centerR, centerC);

  const countColors = (g: Int8Array): [number, number] => {
    let a = 0;
    let b = 0;
    for (let i = 0; i < total; i++) {
      if (g[i] === 1) a++;
      else if (g[i] === 2) b++;
    }
    return [a, b];
  };

  /** 将任意初始晶格修剪到 (effMaxA, effMaxB) 预算内 */
  const fitToBudget = (raw: Int8Array, centerOrder = playableSortedCenter): Int8Array => {
    const g = new Int8Array(raw);
    let [ua, ub] = countColors(g);
    const excess = Math.max(0, ua - effMaxA) + Math.max(0, ub - effMaxB);
    if (excess === 0) return g;

    // 大画布或超额较多时保留紧凑核心；若两色配比偏斜，优先保留紧邻稀缺色的另一色以避免外围孤立废株
    if (playable.length > 64 || excess > 16) {
      if (!selfCross && effMaxA !== effMaxB && effMaxA > 0 && effMaxB > 0) {
        const scarceCol = effMaxA < effMaxB ? 1 : 2;
        const abundCol = scarceCol === 1 ? 2 : 1;
        const maxScarce = Math.min(effMaxA, effMaxB);
        const maxAbund = Math.max(effMaxA, effMaxB);

        let keptScarce = 0;
        const abundCandidates: Array<{ idx: number; adj: number; rank: number }> = [];
        for (let rank = 0; rank < centerOrder.length; rank++) {
          const idx = centerOrder[rank];
          const v = g[idx];
          if (v === scarceCol) {
            if (keptScarce < maxScarce) keptScarce++;
            else g[idx] = 0;
          } else if (v === abundCol) {
            abundCandidates.push({ idx, adj: 0, rank });
          }
        }
        if (abundCandidates.length > maxAbund) {
          for (const item of abundCandidates) {
            const r = Math.floor(item.idx / cols);
            const c = item.idx % cols;
            let adj = 0;
            for (let di = 0; di < PAIR_DIRS.length; di++) {
              const nr = r + NEIGHBOR_DR8[di];
              const nc = c + NEIGHBOR_DC8[di];
              if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && g[nr * cols + nc] === scarceCol) {
                adj++;
              }
            }
            item.adj = adj;
          }
          abundCandidates.sort((x, y) => (y.adj !== x.adj ? y.adj - x.adj : x.rank - y.rank));
          for (let i = maxAbund; i < abundCandidates.length; i++) {
            g[abundCandidates[i].idx] = 0;
          }
        }
        return g;
      }

      let keptA = 0;
      let keptB = 0;
      for (const idx of playableSortedCenter) {
        const v = g[idx];
        if (v === 1) {
          if (keptA < effMaxA) keptA++;
          else g[idx] = 0;
        } else if (v === 2) {
          if (keptB < effMaxB) keptB++;
          else g[idx] = 0;
        }
      }
      return g;
    }

    // 小画布小超额时贪心删掉边际贡献最小的对应花色
    while (ua > effMaxA || ub > effMaxB) {
      const targetColor = ua > effMaxA ? 1 : 2;
      let bestIdx = -1;
      let bestSc: CandidateScore | null = null;
      for (const idx of playable) {
        if (g[idx] !== targetColor) continue;
        g[idx] = 0;
        const sc = fastEvaluateGrid(g, ctx);
        g[idx] = targetColor;
        if (!bestSc || isBetterScore(sc, bestSc, strictNoByproduct, objective)) {
          bestSc = sc;
          bestIdx = idx;
        }
      }
      if (bestIdx === -1) break;
      g[bestIdx] = 0;
      if (targetColor === 1) ua--;
      else ub--;
    }
    return g;
  };

  /** 从空画布贪心生长构造（覆盖 1A+7B 环形、不规则地形、紧凑团块等各种非对称场景） */
  const buildGreedySeed = (
    startIdx: number,
    preferOpposite: boolean,
    stepObjective: SolveObjective = objective,
  ): Int8Array => {
    const g = new Int8Array(baseGrid);
    let ua = 0;
    let ub = 0;

    // 先放第一株花（异色时优先放稀缺的那一色到中心）
    const firstColor = selfCross ? 1 : effMaxA <= effMaxB && effMaxA > 0 ? 1 : effMaxB > 0 ? 2 : 1;
    g[startIdx] = firstColor;
    if (firstColor === 1) ua++;
    else ub++;

    let bestGrid = new Int8Array(g);
    let bestScore = fastEvaluateGrid(g, ctx);
    const nearMark = new Uint8Array(total);
    const markNear = (idx: number) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const r0 = Math.max(0, r - 2);
      const r1 = Math.min(rows - 1, r + 2);
      const c0 = Math.max(0, c - 2);
      const c1 = Math.min(cols - 1, c + 2);
      for (let nr = r0; nr <= r1; nr++) {
        const rowOff = nr * cols;
        for (let nc = c0; nc <= c1; nc++) {
          nearMark[rowOff + nc] = 1;
        }
      }
    };
    markNear(startIdx);

    const maxSteps = Math.min(playable.length, effMaxA + effMaxB);
    for (let step = 1; step < maxSteps; step++) {
      const tryColors: number[] = [];
      if (selfCross) {
        if (ua < effMaxA) tryColors.push(1);
      } else {
        if (ua < effMaxA) tryColors.push(1);
        if (ub < effMaxB) tryColors.push(2);
      }
      if (tryColors.length === 0) break;

      // 只考虑已有花朵的 2 格邻域内空位，若全为空则考虑全部可种位
      const candidateCells: number[] = [];
      for (const idx of playableSortedCenter) {
        if (g[idx] === 0 && nearMark[idx] === 1) {
          candidateCells.push(idx);
        }
      }
      const pool = candidateCells.length > 0 ? candidateCells : playableSortedCenter;

      let chosenIdx = -1;
      let chosenColor = 0;
      let chosenScore: CandidateScore | null = null;
      let chosenDist = Infinity;

      for (const idx of pool) {
        if (g[idx] !== 0) continue;
        const dist = Math.hypot(Math.floor(idx / cols) - centerR, (idx % cols) - centerC);
        for (const col of tryColors) {
          g[idx] = col;
          const sc = fastEvaluateGrid(g, ctx);
          g[idx] = 0;

          let better = false;
          if (!chosenScore) {
            better = true;
          } else if (isBetterScore(sc, chosenScore, strictNoByproduct, stepObjective)) {
            better = true;
          } else if (
            !isBetterScore(chosenScore, sc, strictNoByproduct, stepObjective) &&
            (preferOpposite
              ? col !== firstColor && chosenColor === firstColor
              : dist < chosenDist)
          ) {
            better = true;
          }

          if (better) {
            chosenScore = sc;
            chosenIdx = idx;
            chosenColor = col;
            chosenDist = dist;
          }
        }
      }

      if (chosenIdx === -1 || !chosenScore) break;
      g[chosenIdx] = chosenColor;
      markNear(chosenIdx);
      if (chosenColor === 1) ua++;
      else ub++;

      if (isBetterScore(chosenScore, bestScore, strictNoByproduct, objective)) {
        bestScore = chosenScore;
        bestGrid = new Int8Array(g);
      }
    }

    return bestGrid;
  };

  // 构建多起点候选集合
  const candidates: Int8Array[] = [];
  const makeLatticeSeed = (
    isEmptyFn: (r: number, c: number) => boolean,
    colorFn: (r: number, c: number) => number,
    centerOrder?: number[],
  ) => {
    const g = new Int8Array(baseGrid);
    for (const idx of playable) {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      g[idx] = isEmptyFn(r, c) ? 0 : selfCross ? 1 : colorFn(r, c);
    }
    candidates.push(unlimitedQuantity ? g : fitToBudget(g, centerOrder));
  };

  const budgetTotal = selfCross ? effMaxA : effMaxA + effMaxB;
  const effBudget = Math.min(playable.length, budgetTotal);
  const hasObstacles = playable.length < total;
  const skewedSmall = !selfCross && Math.min(effMaxA, effMaxB) <= 6 && budgetTotal <= 60;
  const scarceColor = selfCross ? 1 : effMaxA <= effMaxB ? 1 : 2;
  const abundColor = scarceColor === 1 ? 2 : 1;

  // 起点 1：贪心生长（中小株数、偏斜配比或含地形障碍时效果最佳；期望目标下额外构造紧凑高判定贪心核以防拉出细长单链）
  if (!fastProbe && (budgetTotal <= 36 || skewedSmall || (hasObstacles && playable.length <= 121))) {
    candidates.push(buildGreedySeed(playableSortedCenter[0], true, objective));
    if (objective === 'max_expected' && budgetTotal <= 36) {
      candidates.push(buildGreedySeed(playableSortedCenter[0], true, 'max_judgments'));
    }
    if (playableSortedCenter.length > 2 && budgetTotal <= 28) {
      candidates.push(buildGreedySeed(playableSortedCenter[0], false, objective));
    }
  } else if (fastProbe && (budgetTotal <= 24 || skewedSmall)) {
    candidates.push(buildGreedySeed(playableSortedCenter[0], true, objective));
  }

  // 起点 2：开放草地下高效的 2 行 / 2 列紧凑条带（保持行列转置对称）
  if (openGrass && rows >= 2 && cols >= 2) {
    if (budgetTotal <= cols * 2) {
      const startR = Math.max(0, Math.floor((rows - 2) / 2));
      const stripCols = Math.min(cols, Math.max(2, Math.ceil(budgetTotal / 2)));
      const startC = Math.max(0, Math.floor((cols - stripCols) / 2));
      const inRowStrip = (r: number, c: number) =>
        r >= startR && r < startR + 2 && c >= startC && c < startC + stripCols;
      makeLatticeSeed((r, c) => !inRowStrip(r, c), (r) => ((r - startR) % 2 === 0 ? 1 : 2));
      makeLatticeSeed((r, c) => !inRowStrip(r, c), (r, c) => ((r + c) % 2 === 0 ? 1 : 2));
    }
    if (budgetTotal <= rows * 2) {
      const startC = Math.max(0, Math.floor((cols - 2) / 2));
      const stripRows = Math.min(rows, Math.max(2, Math.ceil(budgetTotal / 2)));
      const startR = Math.max(0, Math.floor((rows - stripRows) / 2));
      const inColStrip = (r: number, c: number) =>
        r >= startR && r < startR + stripRows && c >= startC && c < startC + 2;
      makeLatticeSeed((r, c) => !inColStrip(r, c), (_, c) => ((c - startC) % 2 === 0 ? 1 : 2));
      makeLatticeSeed((r, c) => !inColStrip(r, c), (r, c) => ((r + c) % 2 === 0 ? 1 : 2));
    }
  }

  // 起点 3：两格宽的对角带。更宽的连续花带会堵住中间花株的四向出苗位。
  if (rows >= 3 && cols >= 3) {
    for (const sign of [-1, 1]) {
      const offset = Math.floor(centerC + sign * centerR - 0.5);
      makeLatticeSeed(
        (r, c) => {
          const d = c + sign * r - offset;
          return d < 0 || d > 1;
        },
        (r) => (r % 2 === 0 ? 1 : 2),
      );
      makeLatticeSeed((r, c) => (c + sign * r - offset + 1) % 3 === 0, (r) => (r % 2 === 0 ? 1 : 2));
    }

    // 交错留空的行列。封闭边界不能借用田外空位，边缘也需要间隔。
    if (!selfCross && !openGrass) {
      for (const phase of [0, 1]) {
        const gap = (r: number, c: number) => r % 2 === phase && (Math.floor(r / 2) % 2 + c) % 3 === 1;
        makeLatticeSeed(gap, (r) => (r % 2 === phase ? scarceColor : abundColor));
        makeLatticeSeed((r, c) => gap(c, r), (_, c) => (c % 2 === phase ? scarceColor : abundColor));
      }
    }

    if (!selfCross && effMaxA !== effMaxB) {
      // 隔行错开稀缺色，为中间一排留出上下空位。裁剪时分别对齐到整行和整列。
      const rowOrder = orderFrom(Math.floor(centerR), centerC);
      const colOrder = orderFrom(centerR, Math.floor(centerC));
      for (const phase of [0, 1]) {
        const gap = (r: number, c: number) => r % 2 === phase && (r + c) % 4 >= 2;
        makeLatticeSeed(gap, (r) => (r % 2 === phase ? scarceColor : abundColor), rowOrder);
        makeLatticeSeed((r, c) => gap(c, r), (_, c) => (c % 2 === phase ? scarceColor : abundColor), colOrder);
      }

      // 约 1:3 / 1:4 的配比：稀缺色位于三行带的中间，横向留空，外侧两排向带外出苗。
      if (Math.max(effMaxA, effMaxB) >= 3 * Math.min(effMaxA, effMaxB)) {
        for (const period of [2, 3]) {
          for (let phase = 0; phase < 4; phase++) {
            const middle = (r: number) => (r + 2) % 4 === phase;
            const gap = (r: number, c: number) => r % 4 === phase || (middle(r) && c % period === 0);
            makeLatticeSeed(gap, (r) => (middle(r) ? scarceColor : abundColor));
            makeLatticeSeed((r, c) => gap(c, r), (_, c) => (middle(c) ? scarceColor : abundColor));
          }
        }
      }
    }
  }

  // 起点 4：每五格留一空位。在无障碍的内部区域，每株都能从四向接触到其中一个空位。
  for (let shift = 0; shift < 5; shift += 2) {
    const isEmpty = (r: number, c: number) => (r + 2 * c) % 5 === shift;
    makeLatticeSeed(isEmpty, (r, c) => ((r + c) % 2 === 0 ? 1 : 2));
    if (!selfCross) {
      makeLatticeSeed(isEmpty, (r) => (r % 2 === 0 ? 1 : 2));
      makeLatticeSeed(isEmpty, (_, c) => (c % 2 === 0 ? 1 : 2));
    }
  }

  // 起点 5：3 行/列空位通道 + 全相位棋盘格（适合封闭边界与严格防串色，消除画布奇偶相位偏差）
  for (let shift = 0; shift < 3; shift++) {
    makeLatticeSeed((r) => r % 3 === shift, (r, c) => ((r + c) % 2 === 0 ? 1 : 2));
    makeLatticeSeed((_, c) => c % 3 === shift, (r, c) => ((r + c) % 2 === 0 ? 1 : 2));
  }
  for (const emptyParity of [0, 1] as const) {
    makeLatticeSeed((r, c) => (r + c) % 2 === emptyParity, (r) => (r % 2 === 0 ? 1 : 2));
    if (!selfCross) {
      makeLatticeSeed((r, c) => (r + c) % 2 === emptyParity, (r) => (r % 2 === 1 ? 1 : 2));
      makeLatticeSeed((r, c) => (r + c) % 2 === emptyParity, (_, c) => (c % 2 === 0 ? 1 : 2));
      makeLatticeSeed((r, c) => (r + c) % 2 === emptyParity, (_, c) => (c % 2 === 1 ? 1 : 2));
    }
  }

  // 按实际种植规模而非空白画布面积决定起点数与迭代轮次，避免画布扩大反而降低搜索深度
  // 大总量的自动配比先快速比较各个比例，选中的比例仍会完整求解。
  const largeProbe = fastProbe && budgetTotal > 300;
  const probeDepth = largeProbe ? 1 : 2;
  const maxSeeds = fastProbe ? probeDepth : effBudget <= 48 ? 4 : effBudget <= 120 ? 3 : 2;
  const maxPasses = fastProbe ? probeDepth : effBudget <= 48 ? 5 : effBudget <= 120 ? 3 : 2;
  const scoredSeeds = candidates
    .map((g) => ({ g, sc: fastEvaluateGrid(g, ctx) }))
    .sort((x, y) => (isBetterScore(x.sc, y.sc, strictNoByproduct, objective) ? -1 : 1));

  const seenKeys = new Set<string>();
  const topSeeds: Array<{ g: Int8Array; sc: CandidateScore }> = [];
  for (const item of scoredSeeds) {
    const key = item.g.join(',');
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    topSeeds.push(item);
    if (topSeeds.length >= maxSeeds) break;
  }

  let globalBestGrid = topSeeds[0].g;
  let globalBestScore = topSeeds[0].sc;

  const singleValues: number[] = selfCross ? [0, 1] : [0, 1, 2];
  const activeMark = new Uint8Array(total);

  for (const seed of topSeeds) {
    const cur = new Int8Array(seed.g);
    let curScore = seed.sc;
    // 大画布只抽样编辑部分格子。先一次性释放裁剪晶格后落在外围的孤株，
    // 避免它们占满配比预算或在每个试探比例上逐株搜索整张画布。
    if (largeProbe || total > PAIR_SEARCH_SIDE ** 2) {
      for (const idx of playableSortedCenter) {
        if (cur[idx] === 0) continue;
        const row = Math.floor(idx / cols);
        const col = idx % cols;
        const connected = PAIR_DIRS.some(([dr, dc]) => {
          const r = row + dr;
          const c = col + dc;
          return r >= 0 && r < rows && c >= 0 && c < cols && cur[r * cols + c] > 0;
        });
        if (!connected) cur[idx] = 0;
      }
      curScore = fastEvaluateGrid(cur, ctx);
    }
    let [ua, ub] = countColors(cur);

    for (let pass = 0; pass < maxPasses; pass++) {
      let improved = false;

      // 移动 1：单格调整（在预算允许范围内删除、添加或变色）
      const edits = total > PAIR_SEARCH_SIDE ** 2 || largeProbe
        ? sampleLargeGarden(playableSortedCenter, total, singleValues.length - 1, pass)
        : playableSortedCenter;
      for (const idx of edits) {
        const orig = cur[idx];
        let bestVal = orig;
        let localBest = curScore;

        for (const v of singleValues) {
          if (v === orig) continue;
          const nextUa = ua - (orig === 1 ? 1 : 0) + (v === 1 ? 1 : 0);
          const nextUb = ub - (orig === 2 ? 1 : 0) + (v === 2 ? 1 : 0);
          if (nextUa > effMaxA || nextUb > effMaxB) continue;

          cur[idx] = v;
          const sc = fastEvaluateGrid(cur, ctx);
          if (isBetterScore(sc, localBest, strictNoByproduct, objective)) {
            localBest = sc;
            bestVal = v;
          }
        }
        cur[idx] = bestVal;
        if (bestVal !== orig) {
          ua = ua - (orig === 1 ? 1 : 0) + (bestVal === 1 ? 1 : 0);
          ub = ub - (orig === 2 ? 1 : 0) + (bestVal === 2 ? 1 : 0);
          curScore = localBest;
          improved = true;
        }
      }

      // 移动 2：固定数量下的位置挪动（按已种株数与活跃空位决定搜索范围，不再因画布总格数大而关闭）
      if (!unlimitedQuantity) {
        const plantedList: number[] = [];
        activeMark.fill(0);
        for (const idx of playableSortedCenter) {
          if (cur[idx] > 0) {
            plantedList.push(idx);
            const pr = Math.floor(idx / cols);
            const pc = idx % cols;
            const r0 = Math.max(0, pr - 2);
            const r1 = Math.min(rows - 1, pr + 2);
            const c0 = Math.max(0, pc - 2);
            const c1 = Math.min(cols - 1, pc + 2);
            for (let nr = r0; nr <= r1; nr++) {
              const rowOff = nr * cols;
              for (let nc = c0; nc <= c1; nc++) {
                activeMark[rowOff + nc] = 1;
              }
            }
          }
        }

        const activeEmpties: number[] = [];
        for (const idx of playableSortedCenter) {
          if (cur[idx] === 0 && activeMark[idx] === 1) {
            activeEmpties.push(idx);
          }
        }

        const useGlobalRelocate = plantedList.length * activeEmpties.length <= 2200;
        if (useGlobalRelocate) {
          for (const fromIdx of plantedList) {
            const col = cur[fromIdx];
            if (col <= 0) continue;
            let bestTo = -1;
            let localBest = curScore;
            cur[fromIdx] = 0;
            for (const toIdx of activeEmpties) {
              if (cur[toIdx] !== 0) continue;
              cur[toIdx] = col;
              const sc = fastEvaluateGrid(cur, ctx);
              cur[toIdx] = 0;
              if (isBetterScore(sc, localBest, strictNoByproduct, objective)) {
                localBest = sc;
                bestTo = toIdx;
              }
            }
            if (bestTo !== -1) {
              cur[bestTo] = col;
              curScore = localBest;
              improved = true;
            } else {
              cur[fromIdx] = col;
            }
          }
        } else if (plantedList.length <= 160 || (expanded && !fastProbe)) {
          const allowFringeGlobal = plantedList.length <= 160 && activeEmpties.length <= 160;
          const strictSparseHollow =
            objective === 'max_expected' &&
            strictNoByproduct &&
            (aByproduct || bByproduct) &&
            allowFringeGlobal;
          const origins = plantedList.length <= 160 ? plantedList : sampleLargeGarden(plantedList, total, 24, pass);
          for (const fromIdx of origins) {
            const col = cur[fromIdx];
            if (col <= 0) continue;
            const fr = Math.floor(fromIdx / cols);
            const fc = fromIdx % cols;
            let wantTargetNeighbors = 0;
            if (allowFringeGlobal) {
              const wantCol = selfCross ? 1 : col === 1 ? 2 : 1;
              for (let di = 0; di < PAIR_DIRS.length; di++) {
                const nr = fr + NEIGHBOR_DR8[di];
                const nc = fc + NEIGHBOR_DC8[di];
                if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && cur[nr * cols + nc] === wantCol) {
                  wantTargetNeighbors++;
                }
              }
            }

            let bestTo = -1;
            let localBest = curScore;
            cur[fromIdx] = 0;
            if (
              (allowFringeGlobal && wantTargetNeighbors <= 1) ||
              (strictSparseHollow && col === scarceColor)
            ) {
              for (const toIdx of activeEmpties) {
                if (toIdx === fromIdx || cur[toIdx] !== 0) continue;
                cur[toIdx] = col;
                const sc = fastEvaluateGrid(cur, ctx);
                cur[toIdx] = 0;
                if (isBetterScore(sc, localBest, strictNoByproduct, objective)) {
                  localBest = sc;
                  bestTo = toIdx;
                }
              }
            } else {
              const r0 = Math.max(0, fr - 2);
              const r1 = Math.min(rows - 1, fr + 2);
              const c0 = Math.max(0, fc - 2);
              const c1 = Math.min(cols - 1, fc + 2);
              for (let nr = r0; nr <= r1; nr++) {
                const rowOff = nr * cols;
                for (let nc = c0; nc <= c1; nc++) {
                  const toIdx = rowOff + nc;
                  if (toIdx === fromIdx || cur[toIdx] !== 0) continue;
                  cur[toIdx] = col;
                  const sc = fastEvaluateGrid(cur, ctx);
                  cur[toIdx] = 0;
                  if (isBetterScore(sc, localBest, strictNoByproduct, objective)) {
                    localBest = sc;
                    bestTo = toIdx;
                  }
                }
              }
            }
            if (bestTo !== -1) {
              cur[bestTo] = col;
              curScore = localBest;
              improved = true;
            } else {
              cur[fromIdx] = col;
            }
          }
        }
      }

      // 移动 3：异色 A/B 互换位置（不改变总株数，专治配色局部极值；大株数时退化为邻域互换而不跳过）
      if (!selfCross) {
        const aList: number[] = [];
        const bList: number[] = [];
        for (const idx of playableSortedCenter) {
          if (cur[idx] === 1) aList.push(idx);
          else if (cur[idx] === 2) bList.push(idx);
        }
        const pairCount = aList.length * bList.length;
        const largeSwap = aList.length > 120 || bList.length > 120;
        if (pairCount > 0 && pairCount <= 500) {
          for (const ai of aList) {
            if (cur[ai] !== 1) continue;
            let bestBi = -1;
            let localBest = curScore;
            for (const bi of bList) {
              if (cur[bi] !== 2) continue;
              cur[ai] = 2;
              cur[bi] = 1;
              const sc = fastEvaluateGrid(cur, ctx);
              cur[ai] = 1;
              cur[bi] = 2;
              if (isBetterScore(sc, localBest, strictNoByproduct, objective)) {
                localBest = sc;
                bestBi = bi;
              }
            }
            if (bestBi !== -1) {
              cur[ai] = 2;
              cur[bestBi] = 1;
              curScore = localBest;
              improved = true;
            }
          }
        } else if (pairCount > 500 && (!largeSwap || (expanded && !fastProbe))) {
          const origins = largeSwap ? sampleLargeGarden(aList, total, 48, pass) : aList;
          for (const ai of origins) {
            if (cur[ai] !== 1) continue;
            const ar = Math.floor(ai / cols);
            const ac = ai % cols;
            const r0 = Math.max(0, ar - 3);
            const r1 = Math.min(rows - 1, ar + 3);
            const c0 = Math.max(0, ac - 3);
            const c1 = Math.min(cols - 1, ac + 3);
            let bestBi = -1;
            let localBest = curScore;
            for (let nr = r0; nr <= r1; nr++) {
              const rowOff = nr * cols;
              for (let nc = c0; nc <= c1; nc++) {
                const bi = rowOff + nc;
                if (cur[bi] !== 2) continue;
                cur[ai] = 2;
                cur[bi] = 1;
                const sc = fastEvaluateGrid(cur, ctx);
                cur[ai] = 1;
                cur[bi] = 2;
                if (isBetterScore(sc, localBest, strictNoByproduct, objective)) {
                  localBest = sc;
                  bestBi = bi;
                }
              }
            }
            if (bestBi !== -1) {
              cur[ai] = 2;
              cur[bestBi] = 1;
              curScore = localBest;
              improved = true;
            }
          }
        }
      }

      if (!improved) break;
    }

    // 填满模式兜底清障
    if (unlimitedQuantity) {
      for (const idx of playableSortedCenter) {
        const orig = cur[idx];
        if (orig <= 0) continue;
        if (!hasSpawnSlot(cur, idx, ctx)) {
          cur[idx] = 0;
          const sc = fastEvaluateGrid(cur, ctx);
          if (isBetterScore(sc, curScore, strictNoByproduct, objective)) {
            curScore = sc;
          } else {
            cur[idx] = orig;
          }
        }
      }
    }

    if (isBetterScore(curScore, globalBestScore, strictNoByproduct, objective)) {
      globalBestScore = curScore;
      globalBestGrid = new Int8Array(cur);
    }
  }

  // 最后一轮挪动或换色后，重新检查当前阵型。只处理八邻域无花的孤株，
  // 避免误删自身没有判定、但仍可作为邻株亲本的花。
  const hasNeighbor = (idx: number, color?: number) => {
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    return PAIR_DIRS.some(([dr, dc]) => {
      const nr = r + dr;
      const nc = c + dc;
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) return false;
      const neighbor = globalBestGrid[nr * cols + nc];
      return color === undefined ? neighbor > 0 : neighbor === color;
    });
  };
  for (const from of playableSortedCenter) {
    const color = globalBestGrid[from];
    if (color <= 0 || hasNeighbor(from)) continue;

    // 移除孤株不影响其他花的判定或出苗空位。同分时省下一株，增益时再放回。
    globalBestGrid[from] = 0;
    globalBestScore = fastEvaluateGrid(globalBestGrid, ctx);
    const partner = selfCross ? 1 : color === 1 ? 2 : 1;
    let bestTo = -1;
    for (const to of playableSortedCenter) {
      if (globalBestGrid[to] !== 0 || !hasNeighbor(to, partner)) continue;
      globalBestGrid[to] = color;
      const score = fastEvaluateGrid(globalBestGrid, ctx);
      globalBestGrid[to] = 0;
      if (isBetterScore(score, globalBestScore, strictNoByproduct, objective)) {
        globalBestScore = score;
        bestTo = to;
      }
    }
    if (bestTo !== -1) globalBestGrid[bestTo] = color;
  }

  const [usedA, usedB] = countColors(globalBestGrid);
  return { grid: globalBestGrid, score: globalBestScore, usedA, usedB };
}

/**
 * 空间 + 数量双约束最优杂交阵型求解器。
 * 支持：不限空间（无限草地自动紧凑裁剪）、自由圈定地形（含障碍物 + 开放/封闭边界切换）、
 * 指定亲本数量、按总株数自动配比 A:B、避串色/严格防串色，以及最高判定 / 最高期望双目标。
 */
export function solveOptimalFlowerLayout(
  params: SolveLayoutParams, expanded = false, stop?: () => boolean,
): SolveLayoutResult {
  const selfCross = params.parentA === params.parentB;
  const aByproduct =
    !selfCross &&
    FLOWER_RECIPES.some(
      (r) =>
        r.family === params.family &&
        r.parentA === params.parentA &&
        r.parentB === params.parentA &&
        r.result !== params.targetColor,
    );
  const bByproduct =
    !selfCross &&
    FLOWER_RECIPES.some(
      (r) =>
        r.family === params.family &&
        r.parentA === params.parentB &&
        r.parentB === params.parentB &&
        r.result !== params.targetColor,
    );

  const unbounded = params.spaceMode === 'unbounded';
  const effectiveQuantityMode: QuantityMode =
    unbounded && params.quantityMode === 'unlimited' ? 'fixed_pair' : params.quantityMode;
  const openGrass = unbounded ? true : params.boundaryMode === 'open_grass';

  const targetTotal =
    effectiveQuantityMode === 'auto_split'
      ? Math.max(2, params.totalCount)
      : selfCross
        ? Math.max(1, params.countA)
        : Math.max(1, params.countA) + Math.max(1, params.countB);

  const needsSparse = params.strictNoByproduct && (aByproduct || bByproduct);
  const areaFactor = needsSparse ? 2.6 : params.objective === 'max_expected' ? 2.2 : 1.8;
  const maxSide = expanded ? EXPANDED_SEARCH_SIDE : PAIR_SEARCH_SIDE;
  const baseSide = Math.min(maxSide, Math.ceil(Math.sqrt(targetTotal * areaFactor)) + 3);
  const workRows = unbounded ? Math.max(6, baseSide) : customSide(params.rows);
  const workCols = unbounded
    ? targetTotal <= 22
      ? Math.max(7, Math.min(14, Math.max(workRows, Math.ceil(targetTotal / 2) + 2)))
      : Math.max(7, baseSide)
    : customSide(params.cols);
  const workObstacles = unbounded
    ? new Array<boolean>(workRows * workCols).fill(false)
    : Array.from({ length: workRows * workCols }, (_, i) => Boolean(params.obstacles?.[i]));

  let bestSolution: {
    grid: Int8Array;
    score: CandidateScore;
    usedA: number;
    usedB: number;
    reqA: number;
    reqB: number;
  } | null = null;

  if (!selfCross && effectiveQuantityMode === 'auto_split') {
    const N = Math.max(2, params.totalCount);
    const minA = Math.max(1, Math.floor(N / 3));
    const maxA = aByproduct === bByproduct ? Math.floor(N / 2) : N - minA;
    const tested = new Set<number>();

    const trySplit = (ca: number, fastProbe = false) => {
      const cb = N - ca;
      if (ca < minA || ca > maxA || cb < 1) return;
      if (fastProbe && tested.has(ca)) return;
      tested.add(ca);
      const sol = solveOnCanvas(
        workRows,
        workCols,
        workObstacles,
        openGrass,
        false,
        aByproduct,
        bByproduct,
        ca,
        cb,
        false,
        params.strictNoByproduct,
        params.objective,
        params.effectiveRate,
        expanded,
        fastProbe,
        stop,
      );
      if (
        !bestSolution ||
        isBetterScore(sol.score, bestSolution.score, params.strictNoByproduct, params.objective)
      ) {
        bestSolution = { ...sol, reqA: ca, reqB: cb };
      }
    };

    if (maxA - minA <= 6) {
      for (let ca = minA; ca <= maxA; ca++) {
        trySplit(ca, maxA - minA > 3);
      }
      if (maxA - minA > 3 && bestSolution) {
        const peakA = (bestSolution as { reqA: number }).reqA;
        trySplit(peakA, false);
      }
    } else {
      const coarse = new Set<number>([minA, maxA, Math.floor(N / 2)]);
      const midCeil = Math.ceil(N / 2);
      if (midCeil >= minA && midCeil <= maxA) coarse.add(midCeil);
      const probes = 5;
      for (let k = 1; k < probes; k++) {
        coarse.add(Math.round(minA + ((maxA - minA) * k) / probes));
      }
      for (const ca of coarse) {
        trySplit(ca, true);
      }
      const peakA = (bestSolution as { reqA: number } | null)?.reqA ?? Math.floor(N / 2);
      for (let delta = -2; delta <= 2; delta++) {
        trySplit(peakA + delta, delta !== 0);
      }
      const finalPeakA = (bestSolution as { reqA: number } | null)?.reqA ?? peakA;
      trySplit(finalPeakA, false);
    }
  } else {
    const reqA = Math.max(0, params.countA);
    const reqB = selfCross ? 0 : Math.max(0, params.countB);
    const sol = solveOnCanvas(
      workRows,
      workCols,
      workObstacles,
      openGrass,
      selfCross,
      aByproduct,
      bByproduct,
      reqA,
      reqB,
      effectiveQuantityMode === 'unlimited',
      params.strictNoByproduct,
      params.objective,
      params.effectiveRate,
      expanded,
      false,
      stop,
    );
    bestSolution = { ...sol, reqA, reqB };
  }

  if (!bestSolution) {
    return {
      rows: workRows,
      cols: workCols,
      cells: new Array(workRows * workCols).fill(null),
      obstacles: workObstacles,
      boundaryMode: openGrass ? 'open_grass' : 'walled',
      usedA: 0,
      usedB: 0,
      unusedA: 0,
      unusedB: 0,
    };
  }

  // 不限空间模式：自动紧凑裁剪到花朵外接矩形（最小 3×3）
  if (unbounded) {
    let minR = workRows;
    let maxR = -1;
    let minC = workCols;
    let maxC = -1;
    for (let r = 0; r < workRows; r++) {
      for (let c = 0; c < workCols; c++) {
        if (bestSolution.grid[r * workCols + c] > 0) {
          if (r < minR) minR = r;
          if (r > maxR) maxR = r;
          if (c < minC) minC = c;
          if (c > maxC) maxC = c;
        }
      }
    }
    const rawR = maxR >= minR ? maxR - minR + 1 : 3;
    const rawC = maxC >= minC ? maxC - minC + 1 : 3;
    const outRows = Math.max(2, rawR);
    const outCols = Math.max(2, rawC);
    const padTop = Math.floor((outRows - rawR) / 2);
    const padLeft = Math.floor((outCols - rawC) / 2);
    const outCells = new Array<FlowerPlantCell | null>(outRows * outCols).fill(null);

    if (maxR >= minR) {
      for (let r = minR; r <= maxR; r++) {
        for (let c = minC; c <= maxC; c++) {
          const v = bestSolution.grid[r * workCols + c];
          if (v > 0) {
            const nr = r - minR + padTop;
            const nc = c - minC + padLeft;
            outCells[nr * outCols + nc] = {
              family: params.family,
              color: v === 1 ? params.parentA : params.parentB,
            };
          }
        }
      }
    }

    return {
      rows: outRows,
      cols: outCols,
      cells: outCells,
      obstacles: new Array<boolean>(outRows * outCols).fill(false),
      boundaryMode: 'open_grass',
      usedA: bestSolution.usedA,
      usedB: bestSolution.usedB,
      unusedA: Math.max(0, bestSolution.reqA - bestSolution.usedA),
      unusedB: Math.max(0, bestSolution.reqB - bestSolution.usedB),
      bestSplit:
        !selfCross && effectiveQuantityMode === 'auto_split'
          ? { countA: bestSolution.reqA, countB: bestSolution.reqB }
          : undefined,
    };
  }

  const outCells = Array.from(bestSolution.grid, (v) =>
    v <= 0 ? null : { family: params.family, color: v === 1 ? params.parentA : params.parentB },
  );

  return {
    rows: workRows,
    cols: workCols,
    cells: outCells,
    obstacles: workObstacles,
    boundaryMode: openGrass ? 'open_grass' : 'walled',
    usedA: bestSolution.usedA,
    usedB: bestSolution.usedB,
    unusedA:
      effectiveQuantityMode === 'unlimited'
        ? 0
        : Math.max(0, bestSolution.reqA - bestSolution.usedA),
    unusedB:
      effectiveQuantityMode === 'unlimited'
        ? 0
        : Math.max(0, bestSolution.reqB - bestSolution.usedB),
    bestSplit:
      !selfCross && effectiveQuantityMode === 'auto_split'
        ? { countA: bestSolution.reqA, countB: bestSolution.reqB }
        : undefined,
  };
}

/** 通用 K 色（链式 / 含串色风险星形 / 复合多配方）花田阵型求解器 */
function solveMultiColorOnCanvas(
  ctx: FastMultiEvalContext,
  obstacles: ReadonlyArray<boolean>,
  quantityMode: QuantityMode,
  perColorBudget: Int32Array,
  totalBudget: number,
  strictNoByproduct: boolean,
  objective: SolveObjective,
  expanded: boolean,
  balancedGrid?: Int8Array,
): { grid: Int8Array; score: CandidateScore; counts: Int32Array } {
  const { rows, cols, numColors: K, pairRel, stride } = ctx;
  const total = rows * cols;

  // 局部搜索复用分档计数，只为保留的候选复制快照，避免后续试探改写已有分数。
  const trialChecks = ctx.rankCount > 1 ? new Array<number>(ctx.rankCount) : undefined;
  const improvedScore = (grid: Int8Array, best: CandidateScore | null, goal = objective) => {
    const score = fastEvaluateMultiGrid(grid, ctx, trialChecks);
    if (best && !isBetterScore(score, best, strictNoByproduct, goal)) return null;
    if (trialChecks) score.checksByRank = trialChecks.slice();
    return score;
  };

  const playable: number[] = [];
  for (let i = 0; i < total; i++) {
    if (!obstacles[i]) playable.push(i);
  }
  const baseGrid = new Int8Array(total);
  for (let i = 0; i < total; i++) {
    if (obstacles[i]) baseGrid[i] = -1;
  }

  const isUnlimited = quantityMode === 'unlimited';
  const isAutoSplit = quantityMode === 'auto_split';
  const effMaxTotal = isUnlimited
    ? playable.length
    : isAutoSplit
      ? Math.min(playable.length, Math.max(K, totalBudget))
      : Math.min(
          playable.length,
          perColorBudget.reduce((s, v) => s + Math.max(0, v), 0),
        );

  const minPerColor = new Int32Array(K + 1);
  const maxPerColor = new Int32Array(K + 1);
  if (isUnlimited) {
    const floorEach = playable.length >= K * 3 ? Math.max(1, Math.floor(playable.length / (K * 3))) : 0;
    for (let c = 1; c <= K; c++) {
      minPerColor[c] = floorEach;
      maxPerColor[c] = playable.length;
    }
  } else if (isAutoSplit) {
    const floorEach = effMaxTotal >= K ? Math.max(1, Math.floor(effMaxTotal / (K * 2))) : 0;
    const capEach = Math.max(1, effMaxTotal - floorEach * (K - 1));
    for (let c = 1; c <= K; c++) {
      minPerColor[c] = floorEach;
      maxPerColor[c] = capEach;
    }
  } else {
    for (let c = 1; c <= K; c++) {
      minPerColor[c] = 0;
      maxPerColor[c] = Math.min(playable.length, Math.max(0, perColorBudget[c - 1] ?? 0));
    }
  }

  if (playable.length === 0 || effMaxTotal === 0) {
    return {
      grid: baseGrid,
      score: fastEvaluateMultiGrid(baseGrid, ctx),
      counts: new Int32Array(K + 1),
    };
  }

  let centerR = 0;
  let centerC = 0;
  for (const idx of playable) {
    centerR += Math.floor(idx / cols);
    centerC += idx % cols;
  }
  centerR /= playable.length;
  centerC /= playable.length;

  const playableSortedCenter = [...playable].sort((ia, ib) => {
    const da = Math.hypot(Math.floor(ia / cols) - centerR, (ia % cols) - centerC);
    const db = Math.hypot(Math.floor(ib / cols) - centerR, (ib % cols) - centerC);
    return da - db;
  });

  const countAll = (g: Int8Array): [Int32Array, number] => {
    const cnt = new Int32Array(K + 1);
    let sum = 0;
    for (let i = 0; i < total; i++) {
      const v = g[i];
      if (v > 0 && v <= K) {
        cnt[v]++;
        sum++;
      }
    }
    return [cnt, sum];
  };

  // BFS 二分染色目标配方图：将链式/树形 K 色拆成两组 (side0, side1)，并保持链上拓扑顺序
  const targetDeg = new Int32Array(K + 1);
  for (let c1 = 1; c1 <= K; c1++) {
    for (let c2 = 1; c2 <= K; c2++) {
      if (c1 !== c2 && pairRel[c1 * stride + c2] === 1) targetDeg[c1]++;
    }
  }
  let bfsRoot = 1;
  for (let c = 1; c <= K; c++) {
    if (targetDeg[c] === 1) {
      bfsRoot = c;
      break;
    }
  }
  const sideOf = new Int8Array(K + 1);
  sideOf.fill(-1);
  const side0: number[] = [];
  const side1: number[] = [];
  for (let start = 0; start <= K; start++) {
    const root = start === 0 ? bfsRoot : start;
    if (root < 1 || root > K || sideOf[root] !== -1) continue;
    sideOf[root] = 0;
    side0.push(root);
    const q = [root];
    while (q.length > 0) {
      const u = q.shift()!;
      for (let v = 1; v <= K; v++) {
        if (v === u || pairRel[u * stride + v] !== 1 || sideOf[v] !== -1) continue;
        sideOf[v] = sideOf[u] === 0 ? 1 : 0;
        if (sideOf[v] === 0) side0.push(v);
        else side1.push(v);
        q.push(v);
      }
    }
  }
  if (side1.length === 0 && side0.length > 1) {
    side1.push(side0.pop()!);
  }

  // 计算每色用于构造初始种子的目标配额（固定配比用给定预算；自动配比/填满按配方度数加权）
  const seedTargetBudget = new Int32Array(K + 1);
  if (isAutoSplit || isUnlimited) {
    let weightSum = 0;
    const weights = new Float64Array(K + 1);
    for (let c = 1; c <= K; c++) {
      weights[c] = Math.max(1, targetDeg[c] + (pairRel[c * stride + c] === 1 ? 1 : 0));
      weightSum += weights[c];
    }
    let assigned = 0;
    for (let c = 1; c <= K; c++) {
      const share = Math.max(minPerColor[c], Math.floor((effMaxTotal * weights[c]) / weightSum));
      seedTargetBudget[c] = share;
      assigned += share;
    }
    let idxC = 1;
    while (assigned < effMaxTotal) {
      seedTargetBudget[idxC]++;
      assigned++;
      idxC = (idxC % K) + 1;
    }
    while (assigned > effMaxTotal) {
      let bestC = -1;
      for (let c = 1; c <= K; c++) {
        if (seedTargetBudget[c] > minPerColor[c] && (bestC === -1 || seedTargetBudget[c] > seedTargetBudget[bestC])) {
          bestC = c;
        }
      }
      if (bestC === -1) break;
      seedTargetBudget[bestC]--;
      assigned--;
    }
  } else {
    for (let c = 1; c <= K; c++) seedTargetBudget[c] = maxPerColor[c];
  }

  const side0Budget = side0.reduce((s, c) => s + seedTargetBudget[c], 0);
  const side1Budget = side1.reduce((s, c) => s + seedTargetBudget[c], 0);

  /** 将二值骨架 (1=side0, 2=side1) 按空间渐变（链式分段）或交替轮询（防自交串色）映射为 K 色 */
  const mapBinarySkeletonToMulti = (
    isEmptyFn: (r: number, c: number) => boolean,
    groupFn: (r: number, c: number) => 1 | 2,
    axisMode: 'col' | 'row' | 'diag' | 'interleave',
  ): Int8Array => {
    const g = new Int8Array(baseGrid);
    const cells0: number[] = [];
    const cells1: number[] = [];
    for (const idx of playableSortedCenter) {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      if (isEmptyFn(r, c)) continue;
      if (groupFn(r, c) === 1) cells0.push(idx);
      else cells1.push(idx);
    }

    const kept0 = isUnlimited ? cells0 : cells0.slice(0, side0Budget);
    const kept1 = isUnlimited ? cells1 : cells1.slice(0, side1Budget);

    const assignGroup = (cells: number[], colors: number[]) => {
      if (cells.length === 0 || colors.length === 0) return;
      if (colors.length === 1) {
        const col = colors[0];
        const limit = isUnlimited ? cells.length : Math.min(cells.length, seedTargetBudget[col]);
        for (let i = 0; i < limit; i++) g[cells[i]] = col;
        return;
      }

      const ordered = [...cells];
      if (axisMode !== 'interleave') {
        ordered.sort((ia, ib) => {
          const ra = Math.floor(ia / cols);
          const ca = ia % cols;
          const rb = Math.floor(ib / cols);
          const cb = ib % cols;
          const ka = axisMode === 'col' ? ca * rows + ra : axisMode === 'row' ? ia : (ra + ca) * cols + ca;
          const kb = axisMode === 'col' ? cb * rows + rb : axisMode === 'row' ? ib : (rb + cb) * cols + cb;
          return ka - kb;
        });
      }

      const totalDesired = colors.reduce((s, col) => s + seedTargetBudget[col], 0);
      if (axisMode === 'interleave') {
        const rem = new Map<number, number>();
        for (const col of colors) {
          rem.set(
            col,
            isUnlimited
              ? Math.max(1, Math.round((cells.length * seedTargetBudget[col]) / Math.max(1, totalDesired)))
              : seedTargetBudget[col],
          );
        }
        let cursor = 0;
        for (const idx of ordered) {
          let chosen = 0;
          for (let tries = 0; tries < colors.length; tries++) {
            const col = colors[(cursor + tries) % colors.length];
            if ((rem.get(col) ?? 0) > 0) {
              chosen = col;
              rem.set(col, (rem.get(col) ?? 0) - 1);
              cursor = (cursor + tries + 1) % colors.length;
              break;
            }
          }
          if (chosen === 0) chosen = colors[cursor++ % colors.length];
          g[idx] = chosen;
        }
      } else {
        let offset = 0;
        for (let ci = 0; ci < colors.length; ci++) {
          const col = colors[ci];
          const quota =
            ci === colors.length - 1
              ? ordered.length - offset
              : isUnlimited
                ? Math.round((ordered.length * seedTargetBudget[col]) / Math.max(1, totalDesired))
                : Math.min(seedTargetBudget[col], ordered.length - offset);
          const take = Math.max(0, Math.min(quota, ordered.length - offset));
          for (let k = 0; k < take; k++) {
            g[ordered[offset + k]] = col;
          }
          offset += take;
        }
      }
    };

    assignGroup(kept0, side0);
    assignGroup(kept1, side1);
    return g;
  };

  /** K 色贪心生长种子（从度数最高的核心亲本开始逐步扩张） */
  const buildMultiGreedySeed = (stepObjective: SolveObjective): Int8Array => {
    const g = new Int8Array(baseGrid);
    const cnt = new Int32Array(K + 1);
    let planted = 0;
    let firstCol = 1;
    for (let c = 1; c <= K; c++) {
      if (seedTargetBudget[c] > 0 && (targetDeg[c] > targetDeg[firstCol] || seedTargetBudget[firstCol] === 0)) {
        firstCol = c;
      }
    }
    const startIdx = playableSortedCenter[0];
    g[startIdx] = firstCol;
    cnt[firstCol] = 1;
    planted = 1;

    let bestGrid = new Int8Array(g);
    let bestScore = fastEvaluateMultiGrid(g, ctx);
    const nearMark = new Uint8Array(total);
    const markNear = (idx: number) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const r0 = Math.max(0, r - 2);
      const r1 = Math.min(rows - 1, r + 2);
      const c0 = Math.max(0, c - 2);
      const c1 = Math.min(cols - 1, c + 2);
      for (let nr = r0; nr <= r1; nr++) {
        const ro = nr * cols;
        for (let nc = c0; nc <= c1; nc++) nearMark[ro + nc] = 1;
      }
    };
    markNear(startIdx);

    const maxSteps = Math.min(playable.length, effMaxTotal);
    for (let step = 1; step < maxSteps; step++) {
      const tryColors: number[] = [];
      for (let c = 1; c <= K; c++) {
        const lim = isAutoSplit ? seedTargetBudget[c] : maxPerColor[c];
        if (cnt[c] < lim) tryColors.push(c);
      }
      if (tryColors.length === 0 || planted >= effMaxTotal) break;

      const pool: number[] = [];
      for (const idx of playableSortedCenter) {
        if (g[idx] === 0 && nearMark[idx] === 1) pool.push(idx);
      }
      const cellsToTry = pool.length > 0 ? pool : playableSortedCenter;

      let chosenIdx = -1;
      let chosenCol = 0;
      let chosenSc: CandidateScore | null = null;
      for (const idx of cellsToTry) {
        if (g[idx] !== 0) continue;
        for (const col of tryColors) {
          g[idx] = col;
          const sc = improvedScore(g, chosenSc, stepObjective);
          g[idx] = 0;
          if (sc) {
            chosenSc = sc;
            chosenIdx = idx;
            chosenCol = col;
          }
        }
      }
      if (chosenIdx === -1 || !chosenSc) break;
      g[chosenIdx] = chosenCol;
      cnt[chosenCol]++;
      planted++;
      markNear(chosenIdx);
      if (isBetterScore(chosenSc, bestScore, strictNoByproduct, objective)) {
        bestScore = chosenSc;
        bestGrid = new Int8Array(g);
      }
    }
    return bestGrid;
  };

  // 构建多色候选起点集
  const candidates: Int8Array[] = balancedGrid ? [balancedGrid] : [];
  if (!isUnlimited && effMaxTotal <= 36) {
    candidates.push(buildMultiGreedySeed(objective));
    if (objective === 'max_expected') {
      candidates.push(buildMultiGreedySeed('max_judgments'));
    }
  }

  const mainOff = Math.floor(centerC - centerR - 0.5);
  const skeletons: Array<{
    isEmpty: (r: number, c: number) => boolean;
    group: (r: number, c: number) => 1 | 2;
    axes: ReadonlyArray<'col' | 'row' | 'diag' | 'interleave'>;
  }> = [
    // 两格宽的单条对角带和周期平行带
    {
      isEmpty: (r, c) => {
        const d = c - r - mainOff;
        return d < 0 || d > 1;
      },
      group: (r) => (r % 2 === 0 ? 1 : 2),
      axes: ['diag', 'interleave'],
    },
    {
      isEmpty: (r, c) => (c - r - mainOff + 1) % 3 === 0,
      group: (r) => (r % 2 === 0 ? 1 : 2),
      axes: ['col', 'diag', 'interleave'],
    },
    // 两个方向的错位空格
    {
      isEmpty: (r, c) => (2 * r + c) % 5 === 0,
      group: (_, c) => (c % 2 === 0 ? 1 : 2),
      axes: ['col', 'row', 'interleave'],
    },
    {
      isEmpty: (r, c) => (r + 2 * c) % 5 === 0,
      group: (r) => (r % 2 === 0 ? 1 : 2),
      axes: ['col', 'row', 'interleave'],
    },
    // 双相位棋盘格（适合严格防串色）
    {
      isEmpty: (r, c) => (r + c) % 2 === 0,
      group: (r) => (r % 2 === 0 ? 1 : 2),
      axes: ['col', 'row', 'interleave'],
    },
    {
      isEmpty: (r, c) => (r + c) % 2 === 1,
      group: (r) => (r % 2 === 0 ? 1 : 2),
      axes: ['col', 'interleave'],
    },
  ];

  for (const sk of skeletons) {
    for (const ax of sk.axes) {
      candidates.push(mapBinarySkeletonToMulti(sk.isEmpty, sk.group, ax));
    }
  }

  // 小规模混种多保留几种起点，避免初始空位充足的稀疏阵型挤掉可继续优化的紧凑阵型。
  const maxSeeds = effMaxTotal <= 36 ? 8 : effMaxTotal <= 48 ? 4 : effMaxTotal <= 120 ? 3 : 2;
  const maxPasses = effMaxTotal <= 48 ? 5 : effMaxTotal <= 120 ? 3 : 2;
  const scoredSeeds = candidates
    .map((g) => ({ g, sc: fastEvaluateMultiGrid(g, ctx) }))
    .sort((x, y) => (isBetterScore(x.sc, y.sc, strictNoByproduct, objective) ? -1 : 1));

  const seenKeys = new Set<string>();
  const topSeeds: Array<{ g: Int8Array; sc: CandidateScore }> = [];
  for (const item of scoredSeeds) {
    const key = item.g.join(',');
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    topSeeds.push(item);
    if (topSeeds.length >= maxSeeds) break;
  }

  let globalBestGrid = topSeeds[0].g;
  let globalBestScore = topSeeds[0].sc;
  const activeMark = new Uint8Array(total);

  for (const seed of topSeeds) {
    const cur = new Int8Array(seed.g);
    let curScore = seed.sc;
    const [cnt, initSum] = countAll(cur);
    let curTotal = initSum;

    for (let pass = 0; pass < maxPasses; pass++) {
      let improved = false;

      // 移动 1：单格添加 / 删除 / 换色（自动配比与填满模式下同时优化 K 色比例）
      const edits = total > MULTI_SEARCH_SIDE ** 2
        ? sampleLargeGarden(playableSortedCenter, total, K, pass)
        : playableSortedCenter;
      for (const idx of edits) {
        const orig = cur[idx];
        let bestVal = orig;
        let localBest = curScore;

        for (let v = 0; v <= K; v++) {
          if (v === orig) continue;
          if (orig > 0 && cnt[orig] - 1 < minPerColor[orig]) continue;
          if (v > 0 && cnt[v] + 1 > maxPerColor[v]) continue;
          const nextTotal = curTotal - (orig > 0 ? 1 : 0) + (v > 0 ? 1 : 0);
          if (nextTotal > effMaxTotal) continue;

          cur[idx] = v;
          const sc = improvedScore(cur, localBest);
          if (sc) {
            localBest = sc;
            bestVal = v;
          }
        }
        cur[idx] = bestVal;
        if (bestVal !== orig) {
          if (orig > 0) {
            cnt[orig]--;
            curTotal--;
          }
          if (bestVal > 0) {
            cnt[bestVal]++;
            curTotal++;
          }
          curScore = localBest;
          improved = true;
        }
      }

      // 移动 2：固定数量 / 自动配比下的位置挪动
      if (!isUnlimited) {
        const plantedList: number[] = [];
        activeMark.fill(0);
        for (const idx of playableSortedCenter) {
          if (cur[idx] > 0) {
            plantedList.push(idx);
            const pr = Math.floor(idx / cols);
            const pc = idx % cols;
            const r0 = Math.max(0, pr - 2);
            const r1 = Math.min(rows - 1, pr + 2);
            const c0 = Math.max(0, pc - 2);
            const c1 = Math.min(cols - 1, pc + 2);
            for (let nr = r0; nr <= r1; nr++) {
              const ro = nr * cols;
              for (let nc = c0; nc <= c1; nc++) activeMark[ro + nc] = 1;
            }
          }
        }
        const activeEmpties: number[] = [];
        for (const idx of playableSortedCenter) {
          if (cur[idx] === 0 && activeMark[idx] === 1) activeEmpties.push(idx);
        }

        const useGlobal = plantedList.length * activeEmpties.length <= 2000;
        if (useGlobal) {
          for (const fromIdx of plantedList) {
            const col = cur[fromIdx];
            if (col <= 0) continue;
            let bestTo = -1;
            let localBest = curScore;
            cur[fromIdx] = 0;
            for (const toIdx of activeEmpties) {
              if (cur[toIdx] !== 0) continue;
              cur[toIdx] = col;
              const sc = improvedScore(cur, localBest);
              cur[toIdx] = 0;
              if (sc) {
                localBest = sc;
                bestTo = toIdx;
              }
            }
            if (bestTo !== -1) {
              cur[bestTo] = col;
              curScore = localBest;
              improved = true;
            } else {
              cur[fromIdx] = col;
            }
          }
        } else if (plantedList.length <= 160 || expanded) {
          const origins = plantedList.length <= 160 ? plantedList : sampleLargeGarden(plantedList, total, 24, pass);
          for (const fromIdx of origins) {
            const col = cur[fromIdx];
            if (col <= 0) continue;
            const fr = Math.floor(fromIdx / cols);
            const fc = fromIdx % cols;
            const r0 = Math.max(0, fr - 2);
            const r1 = Math.min(rows - 1, fr + 2);
            const c0 = Math.max(0, fc - 2);
            const c1 = Math.min(cols - 1, fc + 2);
            let bestTo = -1;
            let localBest = curScore;
            cur[fromIdx] = 0;
            for (let nr = r0; nr <= r1; nr++) {
              const ro = nr * cols;
              for (let nc = c0; nc <= c1; nc++) {
                const toIdx = ro + nc;
                if (toIdx === fromIdx || cur[toIdx] !== 0) continue;
                cur[toIdx] = col;
                const sc = improvedScore(cur, localBest);
                cur[toIdx] = 0;
                if (sc) {
                  localBest = sc;
                  bestTo = toIdx;
                }
              }
            }
            if (bestTo !== -1) {
              cur[bestTo] = col;
              curScore = localBest;
              improved = true;
            } else {
              cur[fromIdx] = col;
            }
          }
        }
      }

      // 移动 3：任意两株不同色花朵互换位置（专治链式边界与配色局部极值）
      const plantedAll: number[] = [];
      for (const idx of playableSortedCenter) {
        if (cur[idx] > 0) plantedAll.push(idx);
      }
      if (plantedAll.length * plantedAll.length <= 1200) {
        for (let i = 0; i < plantedAll.length; i++) {
          const i1 = plantedAll[i];
          const c1 = cur[i1];
          if (c1 <= 0) continue;
          let bestJ = -1;
          let localBest = curScore;
          for (let j = i + 1; j < plantedAll.length; j++) {
            const i2 = plantedAll[j];
            const c2 = cur[i2];
            if (c2 <= 0 || c2 === c1) continue;
            cur[i1] = c2;
            cur[i2] = c1;
            const sc = improvedScore(cur, localBest);
            cur[i1] = c1;
            cur[i2] = c2;
            if (sc) {
              localBest = sc;
              bestJ = i2;
            }
          }
          if (bestJ !== -1) {
            const c2 = cur[bestJ];
            cur[i1] = c2;
            cur[bestJ] = c1;
            curScore = localBest;
            improved = true;
          }
        }
      } else if (plantedAll.length <= 160 || expanded) {
        const origins = plantedAll.length <= 160 ? plantedAll : sampleLargeGarden(plantedAll, total, 48, pass);
        for (const i1 of origins) {
          const c1 = cur[i1];
          if (c1 <= 0) continue;
          const r1c = Math.floor(i1 / cols);
          const c1c = i1 % cols;
          const r0 = Math.max(0, r1c - 3);
          const r1 = Math.min(rows - 1, r1c + 3);
          const c0 = Math.max(0, c1c - 3);
          const c1m = Math.min(cols - 1, c1c + 3);
          let bestJ = -1;
          let localBest = curScore;
          for (let nr = r0; nr <= r1; nr++) {
            const ro = nr * cols;
            for (let nc = c0; nc <= c1m; nc++) {
              const i2 = ro + nc;
              const c2 = cur[i2];
              if (i2 <= i1 || c2 <= 0 || c2 === c1) continue;
              cur[i1] = c2;
              cur[i2] = c1;
              const sc = improvedScore(cur, localBest);
              cur[i1] = c1;
              cur[i2] = c2;
              if (sc) {
                localBest = sc;
                bestJ = i2;
              }
            }
          }
          if (bestJ !== -1) {
            const c2 = cur[bestJ];
            cur[i1] = c2;
            cur[bestJ] = c1;
            curScore = localBest;
            improved = true;
          }
        }
      }

      if (!improved) break;
    }

    // 填满模式兜底清障
    if (isUnlimited) {
      for (const idx of playableSortedCenter) {
        const orig = cur[idx];
        if (orig <= 0 || cnt[orig] - 1 < minPerColor[orig]) continue;
        if (!hasSpawnSlot(cur, idx, ctx)) {
          cur[idx] = 0;
          const sc = improvedScore(cur, curScore);
          if (sc) {
            curScore = sc;
            cnt[orig]--;
            curTotal--;
          } else {
            cur[idx] = orig;
          }
        }
      }
    }

    if (isBetterScore(curScore, globalBestScore, strictNoByproduct, objective)) {
      globalBestScore = curScore;
      globalBestGrid = new Int8Array(cur);
    }
  }

  const [finalCounts] = countAll(globalBestGrid);
  return { grid: globalBestGrid, score: globalBestScore, counts: finalCounts };
}

/**
 * 多配方 / 多色杂交阵型统一求解器（自动兼容单配方 2 色、共享亲本星形 3~5 色，以及链式混种）。
 * - 共享亲本无副产物星形：先求二色布局，再按目标优先级分配高判定位置，同级均衡；
 * - 链式混种或含副产物风险的多配方组合：走通用 K 色拓扑分段 + 局部搜索引擎。
 */
export function solveMultiRecipeFlowerLayout(
  params: SolveMultiRecipeParams, expanded = false, stop?: () => boolean,
): SolveMultiRecipeResult {
  if (stop?.()) throw new FlowerSearchInterrupted();
  const budget = flowerBudget(params);
  const { recipes, quantityMode: effectiveQuantityMode, totalCount, colorCounts } = budget;
  if (recipes.length === 0 || budget.insufficient) {
    const r = customSide(params.rows);
    const c = customSide(params.cols);
    return {
      rows: r,
      cols: c,
      cells: new Array(r * c).fill(null),
      obstacles: Array.from({ length: r * c }, (_, i) => Boolean(params.obstacles?.[i])),
      boundaryMode: params.spaceMode === 'unbounded' ? 'open_grass' : params.boundaryMode,
      parentColors: [],
      usedByColor: {},
      unusedByColor: {},
      totalUsed: 0,
      totalUnused: budget.insufficient ? totalCount : 0,
    };
  }

  const topology = getMultiRecipeTopology(recipes);
  const parentColors = topology.parentColors;
  const targetColorSet = new Set<FlowerColorId>(topology.targetColors);
  const unbounded = params.spaceMode === 'unbounded';

  // 单配方：直接委托成熟的二色求解器
  if (recipes.length === 1) {
    const r0 = recipes[0];
    const selfCross = r0.parentA === r0.parentB;
    const reqA = selfCross && effectiveQuantityMode === 'auto_split' ? totalCount : colorCounts[r0.parentA]!;
    const reqB = selfCross ? 0 : colorCounts[r0.parentB]!;
    const res = solveOptimalFlowerLayout({
      family: params.family,
      parentA: r0.parentA,
      parentB: r0.parentB,
      targetColor: r0.result,
      spaceMode: params.spaceMode,
      rows: params.rows,
      cols: params.cols,
      obstacles: params.obstacles,
      boundaryMode: params.boundaryMode,
      quantityMode: effectiveQuantityMode,
      countA: reqA,
      countB: reqB,
      totalCount,
      strictNoByproduct: params.strictNoByproduct,
      objective: params.objective,
      effectiveRate: params.effectiveRate,
    }, expanded, stop);
    return {
      rows: res.rows,
      cols: res.cols,
      cells: res.cells,
      obstacles: res.obstacles,
      boundaryMode: res.boundaryMode,
      ...summarizeFlowerLayout(budget, res.cells),
    };
  }

  // 检查是否满足「纯星形二部图归约」条件：共享中心亲本 H，且任意副亲本两两/自交均无配方
  const famRecipes = getFamilyRecipes(params.family);
  let canUseStarFastPath = topology.kind === 'star' && topology.hubColor !== undefined;
  let hubHasSelfByproduct = false;
  if (canUseStarFastPath && topology.hubColor) {
    const hub = topology.hubColor;
    const secondaries = parentColors.slice(1);
    for (const r of famRecipes) {
      if (r.parentA === hub && r.parentB === hub) {
        if (targetColorSet.has(r.result)) {
          canUseStarFastPath = false;
          break;
        } else {
          hubHasSelfByproduct = true;
        }
      }
    }
    if (canUseStarFastPath) {
      for (let i = 0; i < secondaries.length && canUseStarFastPath; i++) {
        for (let j = i; j < secondaries.length; j++) {
          const s1 = secondaries[i];
          const s2 = secondaries[j];
          if (
            famRecipes.some(
              (r) =>
                (r.parentA === s1 && r.parentB === s2) || (r.parentA === s2 && r.parentB === s1),
            )
          ) {
            canUseStarFastPath = false;
            break;
          }
        }
      }
    }
  }

  if (canUseStarFastPath && topology.hubColor) {
    const hub = topology.hubColor;
    const secondaries = parentColors.slice(1);
    const rankOf = (color: FlowerColorId) => {
      const recipe = recipes.find(r => r.parentA === color || r.parentB === color);
      return recipe ? params.targetRanks?.[recipe.result] ?? 0 : 0;
    };
    secondaries.sort((a, b) => rankOf(b) - rankOf(a));
    const ranks = secondaries.map(rankOf);
    const reqHub = colorCounts[hub]!;
    const reqSecs = secondaries.map((c) => colorCounts[c]!);
    const sumReqSecs = reqSecs.reduce((s, v) => s + v, 0);

    // 复用二色最优求解器求 (hub, 副亲本合集) 骨架
    const repSec = secondaries[0];
    const repRecipe =
      recipes.find(
        (r) => (r.parentA === hub && r.parentB === repSec) || (r.parentA === repSec && r.parentB === hub),
      ) ?? recipes[0];

    let baseRes = solveOptimalFlowerLayout({
      family: params.family,
      parentA: hub,
      parentB: repSec,
      targetColor: repRecipe.result,
      spaceMode: params.spaceMode,
      rows: params.rows,
      cols: params.cols,
      obstacles: params.obstacles,
      boundaryMode: params.boundaryMode,
      quantityMode: effectiveQuantityMode,
      countA: reqHub,
      countB: sumReqSecs,
      totalCount,
      strictNoByproduct: params.strictNoByproduct && hubHasSelfByproduct,
      objective: params.objective,
      effectiveRate: params.effectiveRate,
    }, expanded, stop);
    if (effectiveQuantityMode === 'auto_split' && baseRes.usedB < secondaries.length) {
      baseRes = solveOptimalFlowerLayout({
        family: params.family,
        parentA: hub,
        parentB: repSec,
        targetColor: repRecipe.result,
        spaceMode: params.spaceMode,
        rows: params.rows,
        cols: params.cols,
        obstacles: params.obstacles,
        boundaryMode: params.boundaryMode,
        quantityMode: 'fixed_pair',
        countA: totalCount - secondaries.length,
        countB: secondaries.length,
        totalCount,
        strictNoByproduct: params.strictNoByproduct && hubHasSelfByproduct,
        objective: params.objective,
        effectiveRate: params.effectiveRate,
      }, expanded, stop);
    }

    // 副亲本贡献包括自身发起的判定和相邻公共亲本发起的判定。受阻只影响发起方。
    const prioritized = ranks[0] !== ranks[ranks.length - 1];
    const { perCell } = evaluateGarden(baseRes.rows, baseRes.cols, baseRes.cells, {
      obstacles: baseRes.obstacles, boundaryMode: baseRes.boundaryMode,
      targetFamily: params.family, targetColor: repRecipe.result,
    });
    const secCells: Array<{ idx: number; checks: number }> = [];
    for (let i = 0; i < baseRes.cells.length; i++) {
      const cell = baseRes.cells[i];
      if (!cell || cell.color === hub) continue;
      const r = Math.floor(i / baseRes.cols);
      const c = i % baseRes.cols;
      let checks = perCell[i].targetJudgments;
      for (const [dr, dc] of PAIR_DIRS) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr < 0 || nr >= baseRes.rows || nc < 0 || nc >= baseRes.cols) continue;
        const neighbor = nr * baseRes.cols + nc;
        if (baseRes.cells[neighbor]?.color === hub && !perCell[neighbor].blocked) checks++;
      }
      secCells.push({ idx: i, checks });
    }
    secCells.sort((a, b) => b.checks - a.checks);

    // 确定每个副亲本最终分配上限与目标权重
    const totalSecPlaced = secCells.length;
    const secQuota = new Int32Array(secondaries.length);
    if (effectiveQuantityMode === 'fixed_pair') {
      if (totalSecPlaced >= sumReqSecs) {
        secQuota.set(reqSecs);
      } else if (prioritized) {
        // 先按优先级为每个目标留一株，余位从高到低补齐，同级均分。
        secQuota.fill(1, 0, totalSecPlaced);
        for (let n = secondaries.length; n < totalSecPlaced; n++) {
          let next = -1;
          for (let k = 0; k < secondaries.length; k++) {
            if (next !== -1 && ranks[k] < ranks[next]) break;
            if (secQuota[k] >= reqSecs[k]) continue;
            if (next === -1 || secQuota[k] < secQuota[next]) next = k;
          }
          if (next === -1) break;
          secQuota[next]++;
        }
      } else {
        // 空间受限时按原配比等比缩减，确保不超预算且总和等于 totalSecPlaced
        let sumAlloc = 0;
        for (let k = 0; k < secondaries.length; k++) {
          secQuota[k] = Math.min(reqSecs[k], Math.floor((totalSecPlaced * reqSecs[k]) / Math.max(1, sumReqSecs)));
          sumAlloc += secQuota[k];
        }
        let cursor = 0;
        while (sumAlloc < totalSecPlaced) {
          if (secQuota[cursor] < reqSecs[cursor]) {
            secQuota[cursor]++;
            sumAlloc++;
          }
          cursor = (cursor + 1) % secondaries.length;
        }
      }
    } else {
      // auto_split / unlimited：将副亲本总数均匀分给各个副色
      const baseEach = Math.floor(totalSecPlaced / secondaries.length);
      let rem = totalSecPlaced - baseEach * secondaries.length;
      for (let k = 0; k < secondaries.length; k++) {
        secQuota[k] = baseEach + (rem > 0 ? 1 : 0);
        if (rem > 0) rem--;
      }
    }

    const assignedCnt = new Int32Array(secondaries.length);
    const assignedChecks = new Float64Array(secondaries.length);
    const outCells = baseRes.cells.map((cell) => (cell ? { ...cell } : null));

    for (const sc of secCells) {
      let bestK = -1;
      let bestRatio = Infinity;
      for (let k = 0; k < secondaries.length; k++) {
        if (assignedCnt[k] >= secQuota[k]) continue;
        if (bestK !== -1 && ranks[k] < ranks[bestK]) break;
        const ratio = assignedChecks[k] / Math.max(1, secQuota[k]);
        if (ratio < bestRatio - 1e-9 || (Math.abs(ratio - bestRatio) <= 1e-9 && assignedCnt[k] < assignedCnt[bestK])) {
          bestRatio = ratio;
          bestK = k;
        }
      }
      if (bestK === -1) bestK = 0;
      outCells[sc.idx] = { family: params.family, color: secondaries[bestK] };
      assignedCnt[bestK]++;
      assignedChecks[bestK] += sc.checks;
    }

    return {
      rows: baseRes.rows,
      cols: baseRes.cols,
      cells: outCells,
      obstacles: baseRes.obstacles,
      boundaryMode: baseRes.boundaryMode,
      ...summarizeFlowerLayout(budget, outCells),
    };
  }

  // 链式混种或含副产物风险的多色组合：走通用 K 色求解器
  const perColorBudget = new Int32Array(parentColors.length);
  let targetTotal = 0;
  for (let i = 0; i < parentColors.length; i++) {
    const v = colorCounts[parentColors[i]]!;
    perColorBudget[i] = v;
    targetTotal += v;
  }
  if (effectiveQuantityMode === 'auto_split') {
    targetTotal = totalCount;
  }

  const openGrass = unbounded ? true : params.boundaryMode === 'open_grass';
  const byproductRisks = getMultiRecipeByproductColors(recipes);
  const needsSparse = params.strictNoByproduct && byproductRisks.length > 0;
  const areaFactor = needsSparse ? 2.6 : params.objective === 'max_expected' ? 2.2 : 1.8;
  const maxSide = expanded ? EXPANDED_SEARCH_SIDE : MULTI_SEARCH_SIDE;
  const baseSide = Math.min(maxSide, Math.ceil(Math.sqrt(targetTotal * areaFactor)) + 3);
  const workRows = unbounded ? Math.max(6, baseSide) : customSide(params.rows);
  const workCols = unbounded ? Math.max(7, baseSide) : customSide(params.cols);
  const workObstacles = unbounded
    ? new Array<boolean>(workRows * workCols).fill(false)
    : Array.from({ length: workRows * workCols }, (_, i) => Boolean(params.obstacles?.[i]));

  const ctx = createFastMultiEvalContext(
    workRows,
    workCols,
    openGrass,
    params.family,
    parentColors,
    targetColorSet,
    params.effectiveRate,
    params.targetRanks,
  );
  ctx.stop = stop;
  const solve = (context: FastMultiEvalContext, balancedGrid?: Int8Array) => solveMultiColorOnCanvas(
    context,
    workObstacles,
    effectiveQuantityMode,
    perColorBudget,
    targetTotal,
    params.strictNoByproduct,
    params.objective,
    expanded,
    balancedGrid,
  );
  // 同分时的优先级会改变局部搜索路径。保留均衡解作为候选，避免降低首要目标。
  const balancedGrid = ctx.rankCount > 1 ? solve({ ...ctx, rankCount: 1 }).grid : undefined;
  const sol = solve(ctx, balancedGrid);

  let outRows = workRows;
  let outCols = workCols;
  let outCells: Array<FlowerPlantCell | null>;
  let outObstacles = workObstacles;

  if (unbounded) {
    let minR = workRows;
    let maxR = -1;
    let minC = workCols;
    let maxC = -1;
    for (let r = 0; r < workRows; r++) {
      for (let c = 0; c < workCols; c++) {
        if (sol.grid[r * workCols + c] > 0) {
          if (r < minR) minR = r;
          if (r > maxR) maxR = r;
          if (c < minC) minC = c;
          if (c > maxC) maxC = c;
        }
      }
    }
    const rawR = maxR >= minR ? maxR - minR + 1 : 3;
    const rawC = maxC >= minC ? maxC - minC + 1 : 3;
    outRows = Math.max(2, rawR);
    outCols = Math.max(2, rawC);
    const padTop = Math.floor((outRows - rawR) / 2);
    const padLeft = Math.floor((outCols - rawC) / 2);
    outCells = new Array<FlowerPlantCell | null>(outRows * outCols).fill(null);
    outObstacles = new Array<boolean>(outRows * outCols).fill(false);
    if (maxR >= minR) {
      for (let r = minR; r <= maxR; r++) {
        for (let c = minC; c <= maxC; c++) {
          const v = sol.grid[r * workCols + c];
          if (v > 0 && v <= parentColors.length) {
            outCells[(r - minR + padTop) * outCols + (c - minC + padLeft)] = {
              family: params.family,
              color: parentColors[v - 1],
            };
          }
        }
      }
    }
  } else {
    outCells = Array.from(sol.grid, (v) =>
      v > 0 && v <= parentColors.length
        ? { family: params.family, color: parentColors[v - 1] }
        : null,
    );
  }

  return {
    rows: outRows,
    cols: outCols,
    cells: outCells,
    obstacles: outObstacles,
    boundaryMode: openGrass ? 'open_grass' : 'walled',
    ...summarizeFlowerLayout(budget, outCells),
  };
}
