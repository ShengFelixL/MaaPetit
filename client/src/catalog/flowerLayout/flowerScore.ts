/** 一种摆法好不好。搜索时每秒要评很多次，所以不走 `flowerGarden.ts`，但算出来的和它一样（`flowerFastScore.test.ts`）。 */
import { PAIR_DIRS } from '@/catalog/flowerGarden';
import {
  trialRecipe, getFamilyRecipes, type FlowerFamilyId, type FlowerColorId,
} from '@/catalog/flowerHybrid';
import { slotMissProbability, computeExactSlotTargetProb } from '@/catalog/flowerYield';
import type { SolveObjective, SolveMultiRecipeParams } from './flowerRequest';

export interface CandidateScore {
  targetJudgments: number;
  checksByRank?: number[];
  byproductJudgments: number;
  expectedYield: number;
  planted: number;
  bboxArea: number;
  bboxPerim: number;
}

/** 判断两个候选阵型谁更优（支持最高判定 / 最高期望，严格防串色，以及同分避串色/少撞格/少废株/紧凑度排序） */
export function isBetterScore(
  a: CandidateScore,
  b: CandidateScore,
  strictNoByproduct: boolean,
  objective: SolveObjective,
): boolean {
  if (strictNoByproduct) {
    const aValid = a.byproductJudgments === 0;
    const bValid = b.byproductJudgments === 0;
    if (aValid !== bValid) return aValid;
    if (!aValid && a.byproductJudgments !== b.byproductJudgments) {
      return a.byproductJudgments < b.byproductJudgments;
    }
  }

  const differentYield = Math.abs(a.expectedYield - b.expectedYield) > 1e-6;
  if (objective === 'max_expected' && differentYield) return a.expectedYield > b.expectedYield;
  if (a.targetJudgments !== b.targetJudgments) return a.targetJudgments > b.targetJudgments;
  if (a.byproductJudgments !== b.byproductJudgments) {
    return a.byproductJudgments < b.byproductJudgments;
  }
  // 链式混种不能任意互换亲本。同等总判定和串色下，按目标优先级逐档比较。
  if (a.checksByRank && b.checksByRank) {
    for (let i = a.checksByRank.length - 1; i > 0; i--) {
      if (a.checksByRank[i] !== b.checksByRank[i]) return a.checksByRank[i] > b.checksByRank[i];
    }
  }
  if (differentYield) return a.expectedYield > b.expectedYield;

  if (a.planted !== b.planted) return a.planted < b.planted;
  if (a.bboxArea !== b.bboxArea) return a.bboxArea < b.bboxArea;
  if (a.bboxPerim !== b.bboxPerim) return a.bboxPerim < b.bboxPerim;
  return false;
}

export const SPAWN_COUNT = new Uint8Array(256);
for (let mask = 1; mask < 256; mask++) SPAWN_COUNT[mask] = SPAWN_COUNT[mask >> 1] + (mask & 1);

// 一个空位至多被 8 株邻花各判定 7 次。每种出苗度数用 6 位计数，四组共 24 位。
function createSlotBuffer(size: number, effectiveRate: number) {
  const rate = Math.max(0.005, Math.min(0.95, effectiveRate));
  const miss = new Float64Array(4 * 64);
  for (let i = 0; i < miss.length; i++) miss[i] = slotMissProbability(rate, (i >> 6) + 1, i & 63);
  return {
    rate, miss,
    total: new Uint32Array(size),
    target: new Uint32Array(size),
    byColor: new Uint32Array(0),
    touched: new Int32Array(size),
    totalByDegree: new Int32Array(5),
    targetByDegree: new Int32Array(5),
    dp: new Float64Array(57),
    reduced: new Int32Array(5),
    cache: new Map<number, number>(),
  };
}

type SlotBuffer = ReturnType<typeof createSlotBuffer>;

/** 既可计算全部目标胜出率，也可只传入一种目标色的计数，其他颜色同样参与竞争。 */
export function packedSlotProbability(buf: SlotBuffer, total: number, target: number): number {
  if (!target) return 0;
  if (total === target) {
    const m = buf.miss;
    return 1 - m[total & 63] * m[64 + ((total >>> 6) & 63)] *
      m[128 + ((total >>> 12) & 63)] * m[192 + (total >>> 18)];
  }
  // 目标与副产物或多色竞争仍按命中来源等概率分配。48 位组合键可用双精度无损表示。
  const key = total * 2 ** 24 + target;
  let prob = buf.cache.get(key);
  if (prob === undefined) {
    for (let d = 1; d <= 4; d++) {
      buf.totalByDegree[d] = (total >>> (6 * (d - 1))) & 63;
      buf.targetByDegree[d] = (target >>> (6 * (d - 1))) & 63;
    }
    prob = computeExactSlotTargetProb(buf.totalByDegree, buf.targetByDegree, buf.rate, buf.dp, buf.reduced);
    if (buf.cache.size < 8192) buf.cache.set(key, prob);
  }
  return prob;
}

function createScoringContext(
  rows: number, cols: number, openGrass: boolean, effectiveRate: number,
  stride: number, pairRel: Int8Array, targetCount: number, pairTargets: Int8Array, rankCount: number,
  pairRanks: Uint8Array,
) {
  const padCols = cols + 2;
  const paddedGrid = new Int8Array((rows + 2) * padCols);
  if (!openGrass) paddedGrid.fill(-1);
  const neighborOffsets = Int32Array.from(PAIR_DIRS, ([r, c]) => r * padCols + c);
  // 每行左侧多留一项，邻位取值 -1（墙）、0（空）或正数（亲本）均可直接查表。
  // 八项之和的低 4 位为目标判定，次 4 位为副产物判定，高位为邻花数。
  const contributions = new Uint16Array((stride + 1) * stride);
  for (let a = 1; a < stride; a++) {
    for (let b = 1; b < stride; b++) {
      const rel = pairRel[a * stride + b];
      contributions[a * (stride + 1) + b] = 256 + (rel === 1 ? 1 : rel === 2 ? 16 : 0);
    }
  }
  return {
    rows, cols, openGrass, numColors: stride - 1, stride, pairRel, pairRanks, rankCount,
    targetCount, pairTargets, neighborRanks: new Uint8Array(8), neighborTargets: new Uint8Array(8),
    padCols, paddedGrid, neighborOffsets, contributions, slots: createSlotBuffer(paddedGrid.length, effectiveRate),
    source: { mask: 0, targets: 0, others: 0, neighbors: 0 },
    stop: undefined as (() => boolean) | undefined, evaluations: 0,
  };
}

export type FastMultiEvalContext = ReturnType<typeof createScoringContext>;

export function createFastEvalContext(
  rows: number,
  cols: number,
  openGrass: boolean,
  selfCross: boolean,
  aByproduct: boolean,
  bByproduct: boolean,
  effectiveRate: number,
): FastMultiEvalContext {
  const pairRel = selfCross
    ? new Int8Array([0, 0, 0, 0, 1, 0, 0, 1, 0])
    : new Int8Array([0, 0, 0, 0, aByproduct ? 2 : 0, 1, 0, 1, bByproduct ? 2 : 0]);
  return createScoringContext(rows, cols, openGrass, effectiveRate, 3, pairRel, 1,
    pairRel.map(rel => rel === 1 ? 0 : -1), 1, new Uint8Array(9));
}

/** 在带外圈的画布上扫描一株。返回值及分色、分档暂存数组只在下次扫描前有效。 */
export function scanPaddedFlower(ctx: FastMultiEvalContext, i: number, details = true) {
  const { paddedGrid: g, padCols: w, contributions: pairs, source } = ctx;
  const up = g[i - w], left = g[i - 1], right = g[i + 1], down = g[i + w];
  const ul = g[i - w - 1], ur = g[i - w + 1], dl = g[i + w - 1], dr = g[i + w + 1];
  const orthogonal = Number(up === 0) | (Number(left === 0) << 1) |
    (Number(right === 0) << 2) | (Number(down === 0) << 3);
  source.mask = orthogonal || (Number(ul === 0) << 4) | (Number(ur === 0) << 5) |
    (Number(dl === 0) << 6) | (Number(dr === 0) << 7);
  const base = g[i] * (ctx.stride + 1);
  const sum = pairs[base + up] + pairs[base + left] + pairs[base + right] + pairs[base + down] +
    pairs[base + ul] + pairs[base + ur] + pairs[base + dl] + pairs[base + dr];
  source.neighbors = sum >> 8;
  source.targets = source.mask ? sum & 15 : 0;
  source.others = source.mask ? (sum >> 4) & 15 : 0;
  if (details && source.targets) {
    const offset = g[i] * ctx.stride;
    let count = 0;
    for (let di = 0; di < 8; di++) {
      const neighbor = g[i + ctx.neighborOffsets[di]];
      if (neighbor <= 0) continue;
      const pair = offset + neighbor;
      if (ctx.pairRel[pair] !== 1) continue;
      ctx.neighborRanks[count] = ctx.pairRanks[pair];
      ctx.neighborTargets[count++] = ctx.pairTargets[pair];
    }
  }
  return source;
}

/** 高速评估（grid: -1=障碍, 0=空位, 1=A, 2=B）。 */
export function fastEvaluateGrid(grid: Int8Array, ctx: FastMultiEvalContext): CandidateScore {
  return evaluatePaddedGrid(grid, ctx);
}

/** 原求解路径未完整结束。限时调用方应保留原阵，不能将中途的局部最优作为保护基线。 */
export class FlowerSearchInterrupted extends Error {}

function evaluatePaddedGrid(
  grid: Int8Array, ctx: FastMultiEvalContext, checksByRank?: number[], expectedByTarget?: number[],
  checksByTarget?: number[],
): CandidateScore {
  // 单配方、星形和通用混种的配比探测、种子评分与局部搜索均经过这里。
  if (ctx.stop && (ctx.evaluations++ & 63) === 0 && ctx.stop()) throw new FlowerSearchInterrupted();
  const { rows, cols, padCols, paddedGrid, slots, targetCount } = ctx;
  const byColor = expectedByTarget !== undefined && targetCount > 1;
  if (byColor && !slots.byColor.length) slots.byColor = new Uint32Array(slots.total.length * targetCount);
  const details = byColor || checksByRank !== undefined || checksByTarget !== undefined;
  let targetJudgments = 0;
  let byproductJudgments = 0;
  let planted = 0;
  let minR = rows, maxR = -1, minC = cols, maxC = -1;
  let touchedCount = 0;

  for (let r = 0, k = 0; r < rows; r++) {
    const start = (r + 1) * padCols + 1;
    for (let c = 0; c < cols; c++) paddedGrid[start + c] = grid[k++];
  }

  for (let r = 0; r < rows; r++) {
    const start = (r + 1) * padCols + 1;
    for (let c = 0; c < cols; c++) {
      const i = start + c;
      if (paddedGrid[i] <= 0) continue;
      planted++;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
      if (c < minC) minC = c;
      if (c > maxC) maxC = c;

      const { targets, others, mask } = scanPaddedFlower(ctx, i, details);
      if (!targets && !others) continue;
      targetJudgments += targets;
      byproductJudgments += others;
      if (checksByRank) {
        for (let k = 0; k < targets; k++) checksByRank[ctx.neighborRanks[k]]++;
      }
      if (checksByTarget) {
        for (let k = 0; k < targets; k++) checksByTarget[ctx.neighborTargets[k]]++;
      }
      const shift = (SPAWN_COUNT[mask] - 1) * 6;
      // 保持方向和首次访问落点的次序，避免累加顺序改变退火路径。
      for (let bits = mask; bits; bits &= bits - 1) {
        const index = i + ctx.neighborOffsets[31 - Math.clz32(bits & -bits)];
        if (!slots.total[index]) slots.touched[touchedCount++] = index;
        slots.total[index] += (targets + others) << shift;
        slots.target[index] += targets << shift;
        if (byColor) {
          for (let k = 0; k < targets; k++) slots.byColor[index * targetCount + ctx.neighborTargets[k]] += 1 << shift;
        }
      }
    }
  }

  let expectedYield = 0;
  for (let k = 0; k < touchedCount; k++) {
    const index = slots.touched[k];
    const total = slots.total[index];
    expectedYield += packedSlotProbability(slots, total, slots.target[index]);
    slots.total[index] = slots.target[index] = 0;
    if (byColor && expectedByTarget) {
      for (let t = 0; t < targetCount; t++) {
        const pos = index * targetCount + t;
        expectedByTarget[t] += packedSlotProbability(slots, total, slots.byColor[pos]);
        slots.byColor[pos] = 0;
      }
    }
  }
  if (expectedByTarget && targetCount === 1) expectedByTarget[0] = expectedYield;
  const bboxRows = maxR >= minR ? maxR - minR + 1 : 0;
  const bboxCols = maxC >= minC ? maxC - minC + 1 : 0;
  return {
    targetJudgments, byproductJudgments, expectedYield, planted,
    bboxArea: bboxRows * bboxCols, bboxPerim: bboxRows + bboxCols,
  };
}

export function createFastMultiEvalContext(
  rows: number,
  cols: number,
  openGrass: boolean,
  family: FlowerFamilyId,
  parentColors: ReadonlyArray<FlowerColorId>,
  targetColorSet: ReadonlySet<FlowerColorId>,
  effectiveRate: number,
  targetRanks: SolveMultiRecipeParams['targetRanks'],
  trialRoute?: string,
): FastMultiEvalContext {
  const numColors = parentColors.length;
  const stride = numColors + 1;
  const pairRel = new Int8Array(stride * stride);
  const pairRanks = new Uint8Array(pairRel.length);
  const pairTargets = new Int8Array(pairRel.length).fill(-1);
  const targets = [...targetColorSet];
  const levels = [...new Set(targets.map(c => targetRanks?.[c] ?? 0))].sort((a, b) => a - b);
  const trial = trialRecipe(trialRoute);
  const famRecipes = getFamilyRecipes(family);
  if (trial?.family === family) famRecipes.unshift(trial);
  for (let i = 0; i < numColors; i++) {
    for (let j = i; j < numColors; j++) {
      const c1 = parentColors[i];
      const c2 = parentColors[j];
      const ab = (i + 1) * stride + j + 1;
      const ba = (j + 1) * stride + i + 1;
      for (const r of famRecipes) {
        if ((r.parentA === c1 && r.parentB === c2) || (r.parentA === c2 && r.parentB === c1)) {
          if (targetColorSet.has(r.result)) {
            pairRel[ab] = pairRel[ba] = 1;
            pairRanks[ab] = pairRanks[ba] = levels.indexOf(targetRanks?.[r.result] ?? 0);
            pairTargets[ab] = pairTargets[ba] = targets.indexOf(r.result);
            break;
          }
          pairRel[ab] = pairRel[ba] = 2;
          if (r === trial) break;
        }
      }
    }
  }
  return createScoringContext(rows, cols, openGrass, effectiveRate, stride, pairRel, targets.length,
    pairTargets, levels.length, pairRanks);
}

/** 通用 K 色高速评估。可选输出数组按建上下文时目标集合的迭代顺序回填逐色解析期望。 */
export function fastEvaluateMultiGrid(
  grid: Int8Array,
  ctx: FastMultiEvalContext,
  checksByRank = ctx.rankCount > 1 ? new Array<number>(ctx.rankCount) : undefined,
  expectedByTarget?: number[],
  checksByTarget?: number[],
): CandidateScore {
  checksByRank?.fill(0);
  if (expectedByTarget) {
    expectedByTarget.length = ctx.targetCount;
    expectedByTarget.fill(0);
  }
  if (checksByTarget) {
    checksByTarget.length = ctx.targetCount;
    checksByTarget.fill(0);
  }
  const score = evaluatePaddedGrid(grid, ctx, checksByRank, expectedByTarget, checksByTarget);
  score.checksByRank = checksByRank;
  return score;
}
