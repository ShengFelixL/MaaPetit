/**
 * 一块花田：谁和谁配对，能开出什么、开几朵，摆阵和手绘最大能有多大。
 *
 * 判定模型：
 * - 每株花可与周围 8 格（含斜角）的同花系亲本配对，每个符合配方的邻株对应一次判定。
 * - 出苗优先使用上下左右 4 格空位；当上下左右全部被占据或受阻时，兜底使用四个斜角空位。
 *   仅当周围 8 格均无有效空位时，本株才记为受阻（不发起判定，但仍可作为邻株的配对亲本）。
 * - 浇水加成（核验自客户端官方配置表 BFlowerGuestWaterParticipCfg / BFlowerNpcWaterParticipCfg）：
 *   好友帮浇水 1~4 次：+10% / +25% / +35% / +45%
 *   友邻(NPC)帮浇水 1~4 次：+15% / +25% / +35% / +50%
 */
import {
  trialRecipe, FLOWER_RECIPES, flowerKey, getFamilyColorTiers, getFlowerIconName, type FlowerFamilyId, type FlowerColorId,
  type FlowerRecipe,
} from './flowerHybrid';
import {
  computeMutuallyExclusiveYieldDistribution, type YieldEstimationMethod, type YieldDistributionOptions,
  type YieldPlantInput,
} from './flowerYield';

export interface FlowerPlantCell {
  family: FlowerFamilyId;
  color: FlowerColorId;
}

export type BoundaryMode = 'open_grass' | 'walled';
export type SpaceMode = 'unbounded' | 'custom';

/** 种着花的一块田 */
export interface PlantedGarden {
  rows: number;
  cols: number;
  cells: Array<FlowerPlantCell | null>;
  obstacles: boolean[];
  boundaryMode: BoundaryMode;
}

export const CUSTOM_GARDEN_MAX_SIZE = 32;
export const MAX_PLACEMENT_SIDE = 15;

/** 一个区块的承载，每株花占多少，所以最多放几株 */
export const CHUNK_LOAD_LIMIT = 10_000;
export const FLOWER_LOAD = 75;
export const CHUNK_FLOWER_CAP = Math.floor(CHUNK_LOAD_LIMIT / FLOWER_LOAD);

/** 开放草地外仍有出苗位。仅不限空间的无障碍自动阵型可按花株占地判限。 */
export function canTrimForPlacement(
  spaceMode: SpaceMode, boundary: BoundaryMode,
  garden: Pick<GardenEvaluation, 'obstacleCount' | 'boundingBoxRows' | 'boundingBoxCols'>,
) {
  const { obstacleCount, boundingBoxRows, boundingBoxCols } = garden;
  return spaceMode === 'unbounded' && boundary === 'open_grass' && !obstacleCount &&
    boundingBoxRows > 0 && boundingBoxCols > 0 && Math.max(boundingBoxRows, boundingBoxCols) <= MAX_PLACEMENT_SIDE;
}

export interface CellEvalResult {
  judgments: number;
  targetJudgments: number;
  byproductJudgments: number;
  /** 实际生效的出苗空位数（优先上下左右 1～4 格；四向全堵时兜底统计斜角 1～4 格；全堵为 0）。 */
  openNeighborCount: number;
  /** 是否因上下左右四向全被遮挡而启用了斜角出苗兜底。 */
  diagonalFallback: boolean;
  blocked: boolean;
  producedColors: FlowerColorId[];
}

export interface GardenEvaluationOptions {
  trialRoute?: string;
  obstacles?: ReadonlyArray<boolean>;
  boundaryMode?: BoundaryMode;
  targetFamily?: FlowerFamilyId;
  targetColor?: FlowerColorId;
  /** 多配方混种时可同时指定多个目标产出花色（优先级高于 targetColor） */
  targetColors?: ReadonlyArray<FlowerColorId>;
}

export interface GardenEvaluation {
  totalJudgments: number;
  targetJudgments: number;
  byproductJudgments: number;
  plantedCount: number;
  blockedCount: number;
  obstacleCount: number;
  playableCount: number;
  activeSpawnSlots: number;
  boundingBoxRows: number;
  boundingBoxCols: number;
  spawnCompetition: number[];
  perCell: CellEvalResult[];
  outcomeCounts: Array<{
    family: FlowerFamilyId;
    color: FlowerColorId;
    judgments: number;
    isTarget: boolean;
  }>;
}

export interface YieldDistributionBin {
  count: number;
  label: string;
  prob: number;
}

export interface PerTargetYield {
  family: FlowerFamilyId;
  color: FlowerColorId;
  judgments: number;
  expectedYield: number;
}

export interface YieldEstimate {
  baseRate: number;
  guestBonusPct: number;
  npcBonusPct: number;
  effectiveRate: number;
  rawExpectedTarget: number;
  expectedTargetYield: number;
  collisionLoss: number;
  atLeastOneProb: number;
  activeSpawnSlots: number;
  maxPossibleYield: number;
  estimationMethod: YieldEstimationMethod;
  sampleCount?: number;
  pmf: number[];
  distribution: YieldDistributionBin[];
  perTargetYields: PerTargetYield[];
}

export const WATER_BONUS_INFO = {
  guest: [
    { count: 1, percent: 10 },
    { count: 2, percent: 25 },
    { count: 3, percent: 35 },
    { count: 4, percent: 45 },
  ],
  npc: [
    { count: 1, percent: 15 },
    { count: 2, percent: 25 },
    { count: 3, percent: 35 },
    { count: 4, percent: 50 },
  ],
} as const;

function findMatchingRecipes(
  a: FlowerPlantCell,
  b: FlowerPlantCell,
  trialRoute?: string,
): FlowerRecipe[] {
  if (a.family !== b.family) return [];
  // A disputed alternative replaces the product of that pair for this simulation only.
  const trial = trialRecipe(trialRoute);
  if (trial?.family === a.family && ((a.color === trial.parentA && b.color === trial.parentB) ||
    (a.color === trial.parentB && b.color === trial.parentA))) return [trial];
  return FLOWER_RECIPES.filter(
    (r) =>
      r.family === a.family &&
      ((r.parentA === a.color && r.parentB === b.color) ||
        (r.parentA === b.color && r.parentB === a.color)),
  );
}

/** 根据官方浇水次数表查询加成百分比（0~4 次） */
export function getWaterBonusPct(type: 'guest' | 'npc', count: number): number {
  const clamped = Math.max(0, Math.min(4, Math.floor(count)));
  if (clamped === 0) return 0;
  return WATER_BONUS_INFO[type][clamped - 1].percent;
}

/** 结合可调基础参考概率与官方浇水倍率，计算单次判定参考成功率 */
export function computeEffectiveBreedingRate(
  baseRate: number,
  guestWaterCount: number,
  npcWaterCount: number,
): number {
  const safeBase = Math.max(0.005, Math.min(0.5, baseRate));
  const guestPct = getWaterBonusPct('guest', guestWaterCount);
  const npcPct = getWaterBonusPct('npc', npcWaterCount);
  return Math.min(0.95, safeBase * (1 + (guestPct + npcPct) / 100));
}

const SPAWN_DIRS = [[-1, 0], [0, -1], [0, 1], [1, 0]] as const;
const DIAG_SPAWN_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const;
// 快速评分在一次遍历中检查配对和空位：前四个方向优先出苗，四向全堵时后四个斜角方向兜底出苗。
export const PAIR_DIRS = [...SPAWN_DIRS, ...DIAG_SPAWN_DIRS] as const;
export const NEIGHBOR_DR8 = new Int8Array(PAIR_DIRS.map(([dr]) => dr));
export const NEIGHBOR_DC8 = new Int8Array(PAIR_DIRS.map(([, dc]) => dc));

/** 计算整块花田的杂交判定次数、串色副产物与产出分布。 */
export function evaluateGarden(
  rows: number,
  cols: number,
  cells: ReadonlyArray<FlowerPlantCell | null>,
  options: GardenEvaluationOptions = {},
): GardenEvaluation {
  const total = rows * cols;
  const obstacles = options.obstacles;
  const boundaryMode: BoundaryMode = options.boundaryMode ?? 'walled';
  const targetColorSet =
    options.targetColors && options.targetColors.length > 0
      ? new Set<FlowerColorId>(options.targetColors)
      : options.targetColor !== undefined
        ? new Set<FlowerColorId>([options.targetColor])
        : null;
  const hasTarget = options.targetFamily !== undefined && targetColorSet !== null;

  const spawnCompetition = new Array<number>(total).fill(0);
  const perCell: CellEvalResult[] = new Array(total);
  let totalJudgments = 0;
  let targetJudgments = 0;
  let byproductJudgments = 0;
  let plantedCount = 0;
  let blockedCount = 0;
  let obstacleCount = 0;
  let minR = rows;
  let maxR = -1;
  let minC = cols;
  let maxC = -1;

  const activeSpawnKeys = new Set<string>();
  const outcomeMap = new Map<
    string,
    { family: FlowerFamilyId; color: FlowerColorId; judgments: number; isTarget: boolean }
  >();

  const isEmpty = (r: number, c: number): boolean => {
    if (r < 0 || r >= rows || c < 0 || c >= cols) {
      return boundaryMode === 'open_grass';
    }
    const idx = r * cols + c;
    return !obstacles?.[idx] && cells[idx] === null;
  };

  for (let i = 0; i < total; i++) {
    if (obstacles?.[i]) {
      obstacleCount++;
      perCell[i] = {
        judgments: 0,
        targetJudgments: 0,
        byproductJudgments: 0,
        openNeighborCount: 0,
        diagonalFallback: false,
        blocked: false,
        producedColors: [],
      };
      continue;
    }
    const plant = cells[i];
    if (!plant) {
      perCell[i] = {
        judgments: 0,
        targetJudgments: 0,
        byproductJudgments: 0,
        openNeighborCount: 0,
        diagonalFallback: false,
        blocked: false,
        producedColors: [],
      };
      continue;
    }
    plantedCount++;
    const r = Math.floor(i / cols);
    const c = i % cols;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;

    const mask = resolveSpawnMask(r, c, isEmpty);
    const diagonalFallback = mask > 15;
    const openNeighborCoords: Array<[number, number]> = [];
    for (let di = 0; di < PAIR_DIRS.length; di++) {
      if (mask & (1 << di)) openNeighborCoords.push([r + NEIGHBOR_DR8[di], c + NEIGHBOR_DC8[di]]);
    }

    if (openNeighborCoords.length === 0) {
      blockedCount++;
      perCell[i] = {
        judgments: 0,
        targetJudgments: 0,
        byproductJudgments: 0,
        openNeighborCount: 0,
        diagonalFallback: false,
        blocked: true,
        producedColors: [],
      };
      continue;
    }

    let count = 0;
    let cellTarget = 0;
    let cellByproduct = 0;
    const produced = new Set<FlowerColorId>();

    for (const [dr, dc] of PAIR_DIRS) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
      const nIdx = nr * cols + nc;
      if (obstacles?.[nIdx]) continue;
      const neighbor = cells[nIdx];
      if (!neighbor) continue;
      const matches = findMatchingRecipes(plant, neighbor, options.trialRoute);
      if (matches.length === 0) continue;
      count++;
      totalJudgments++;
      let matchedTarget = false;
      for (const m of matches) {
        const isT =
          !hasTarget ||
          (m.family === options.targetFamily && (targetColorSet?.has(m.result) ?? false));
        if (isT) matchedTarget = true;
        produced.add(m.result);
        const key = flowerKey(m.family, m.result);
        const existing = outcomeMap.get(key);
        if (existing) {
          existing.judgments++;
        } else {
          outcomeMap.set(key, {
            family: m.family,
            color: m.result,
            judgments: 1,
            isTarget: isT,
          });
        }
      }
      if (matchedTarget) {
        cellTarget++;
        targetJudgments++;
      } else {
        cellByproduct++;
        byproductJudgments++;
      }
    }

    if (count > 0) {
      for (const [er, ec] of openNeighborCoords) {
        if (er >= 0 && ec >= 0 && er < rows && ec < cols) spawnCompetition[er * cols + ec] += count;
        activeSpawnKeys.add(`${er},${ec}`);
      }
    }

    perCell[i] = {
      judgments: count,
      targetJudgments: cellTarget,
      byproductJudgments: cellByproduct,
      openNeighborCount: openNeighborCoords.length,
      diagonalFallback,
      blocked: false,
      producedColors: Array.from(produced),
    };
  }

  const outcomeCounts = Array.from(outcomeMap.values()).sort((a, b) => {
    if (a.isTarget !== b.isTarget) return a.isTarget ? -1 : 1;
    return b.judgments - a.judgments;
  });

  return {
    totalJudgments,
    targetJudgments: hasTarget ? targetJudgments : totalJudgments,
    byproductJudgments: hasTarget ? byproductJudgments : 0,
    plantedCount,
    blockedCount,
    obstacleCount,
    playableCount: total - obstacleCount,
    activeSpawnSlots: activeSpawnKeys.size,
    boundingBoxRows: maxR >= minR ? maxR - minR + 1 : 0,
    boundingBoxCols: maxC >= minC ? maxC - minC + 1 : 0,
    spawnCompetition,
    perCell,
    outcomeCounts,
  };
}

/**
 * 基于互斥单次判定模型（连通分量 + 精确前沿 DP / 固定种子确定性蒙特卡洛抽样），
 * 估算当前阵型在给定参考概率与浇水加成下的次日目标花色产出期望与概率分布。
 */
export function estimateYieldDistribution(
  rows: number,
  cols: number,
  cells: ReadonlyArray<FlowerPlantCell | null>,
  options: GardenEvaluationOptions &
    YieldDistributionOptions & {
      baseRate: number;
      guestWaterCount: number;
      npcWaterCount: number;
    },
): YieldEstimate {
  const boundaryMode: BoundaryMode = options.boundaryMode ?? 'walled';
  const obstacles = options.obstacles;
  const guestBonusPct = getWaterBonusPct('guest', options.guestWaterCount);
  const npcBonusPct = getWaterBonusPct('npc', options.npcWaterCount);
  const effectiveRate = computeEffectiveBreedingRate(
    options.baseRate,
    options.guestWaterCount,
    options.npcWaterCount,
  );
  const evalResult = evaluateGarden(rows, cols, cells, options);
  const targetColorSet =
    options.targetColors && options.targetColors.length > 0
      ? new Set<FlowerColorId>(options.targetColors)
      : options.targetColor !== undefined
        ? new Set<FlowerColorId>([options.targetColor])
        : null;
  const hasTarget = options.targetFamily !== undefined && targetColorSet !== null;

  const isEmpty = (r: number, c: number): boolean => {
    if (r < 0 || r >= rows || c < 0 || c >= cols) {
      return boundaryMode === 'open_grass';
    }
    const idx = r * cols + c;
    return !obstacles?.[idx] && cells[idx] === null;
  };

  const targetOutcomes = evalResult.outcomeCounts.filter((o) => o.isTarget);
  const targetKeyToIdx = new Map<string, number>();
  for (let i = 0; i < targetOutcomes.length; i++) {
    targetKeyToIdx.set(flowerKey(targetOutcomes[i].family, targetOutcomes[i].color), i);
  }

  const slotKeyToId = new Map<string, number>();
  const yieldPlants: YieldPlantInput[] = [];

  for (let i = 0; i < rows * cols; i++) {
    const info = evalResult.perCell[i];
    if (!info || info.blocked || info.judgments <= 0 || info.openNeighborCount <= 0) continue;
    const plant = cells[i];
    if (!plant) continue;
    const r = Math.floor(i / cols);
    const c = i % cols;

    // 优先收集上下左右空位；四向全堵时收集斜角兜底空位
    const mask = resolveSpawnMask(r, c, isEmpty);
    const plantSlots: number[] = [];
    for (let di = 0; di < PAIR_DIRS.length; di++) {
      if (!(mask & (1 << di))) continue;
      const er = r + NEIGHBOR_DR8[di];
      const ec = c + NEIGHBOR_DC8[di];
      const key = `${er},${ec}`;
      let slotId = slotKeyToId.get(key);
      if (slotId === undefined) {
        slotId = slotKeyToId.size;
        slotKeyToId.set(key, slotId);
      }
      plantSlots.push(slotId);
    }
    if (plantSlots.length === 0) continue;

    // 统计本株对各目标花色的判定次数
    const targetCheckCounts = new Map<number, number>();
    if (info.targetJudgments > 0) {
      for (const [dr, dc] of PAIR_DIRS) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const nIdx = nr * cols + nc;
        if (obstacles?.[nIdx]) continue;
        const neighbor = cells[nIdx];
        if (!neighbor) continue;
        const matches = findMatchingRecipes(plant, neighbor, options.trialRoute);
        for (const m of matches) {
          const isT =
            !hasTarget ||
            (m.family === options.targetFamily && (targetColorSet?.has(m.result) ?? false));
          if (!isT) continue;
          const tk = flowerKey(m.family, m.result);
          const idx = targetKeyToIdx.get(tk);
          if (idx === undefined) continue;
          targetCheckCounts.set(idx, (targetCheckCounts.get(idx) ?? 0) + 1);
        }
      }
    }

    const targetChecks: Array<{ targetIdx: number; count: number }> = [];
    for (const [targetIdx, count] of targetCheckCounts) {
      targetChecks.push({ targetIdx, count });
    }

    yieldPlants.push({
      slots: plantSlots,
      targetChecks,
      totalTargetChecks: info.targetJudgments,
      byproductChecks: info.byproductJudgments,
    });
  }

  const distRes = computeMutuallyExclusiveYieldDistribution(
    yieldPlants,
    slotKeyToId.size,
    targetOutcomes.length,
    effectiveRate,
    { seed: options.seed, sampleCount: options.sampleCount },
  );

  const expectedTargetYield = distRes.expectedTargetYield;
  const rawExpectedTarget = evalResult.targetJudgments * effectiveRate;
  const collisionLoss = Math.max(0, rawExpectedTarget - expectedTargetYield);
  const atLeastOneProb = distRes.atLeastOneProb;
  const pmf = distRes.pmf;

  // 合并展示柱状桶：0, 1, 2, ..., maxExplicit (超出时合并为 maxExplicit+)
  const maxYield = Math.max(0, pmf.length - 1);
  const maxExplicit = Math.min(5, maxYield);
  const distribution: YieldDistributionBin[] = [];
  for (let k = 0; k < maxExplicit; k++) {
    distribution.push({
      count: k,
      label: `${k}`,
      prob: pmf[k] ?? 0,
    });
  }
  let tailProb = 0;
  for (let k = maxExplicit; k < pmf.length; k++) {
    tailProb += pmf[k];
  }
  distribution.push({
    count: maxExplicit,
    label: maxYield > maxExplicit ? `${maxExplicit}+` : `${maxExplicit}`,
    prob: tailProb,
  });

  const perTargetYields: PerTargetYield[] = targetOutcomes.map((o, idx) => ({
    family: o.family,
    color: o.color,
    judgments: o.judgments,
    expectedYield: distRes.perTargetExpected[idx] ?? 0,
  }));

  return {
    baseRate: options.baseRate,
    guestBonusPct,
    npcBonusPct,
    effectiveRate,
    rawExpectedTarget,
    expectedTargetYield,
    collisionLoss,
    atLeastOneProb,
    activeSpawnSlots: evalResult.activeSpawnSlots,
    maxPossibleYield: distRes.maxPossibleYield,
    estimationMethod: distRes.estimationMethod,
    ...(distRes.sampleCount !== undefined ? { sampleCount: distRes.sampleCount } : {}),
    pmf,
    distribution,
    perTargetYields,
  };
}

// PAIR_DIRS 的低四位为正交方向，高四位为斜角。快速评估在扫描配对时同时收集空位。
export function preferredSpawnMask(empty: number): number {
  return (empty & 15) || empty;
}

export function resolveSpawnMask(r: number, c: number, isEmpty: (r: number, c: number) => boolean): number {
  let mask = 0;
  for (let di = 0; di < PAIR_DIRS.length; di++) {
    if (isEmpty(r + NEIGHBOR_DR8[di], c + NEIGHBOR_DC8[di])) mask |= 1 << di;
  }
  return preferredSpawnMask(mask);
}

export const CUSTOM_GARDEN_MIN_SIZE = 3;

export function exceedsPlacementLimit(rows: number, cols: number) {
  return rows > MAX_PLACEMENT_SIDE || cols > MAX_PLACEMENT_SIDE;
}

/** 只调整展示和摆放的矩形，保留原始搜索窗口及其逐格续算键。 */
export function flowerPlacementLayout(spaceMode: SpaceMode, layout: PlantedGarden): PlantedGarden {
  const { rows, cols, cells, obstacles, boundaryMode } = layout;
  if (!exceedsPlacementLimit(rows, cols) || spaceMode !== 'unbounded' ||
      cells.length !== rows * cols || obstacles.length !== cells.length) return layout;

  let top = rows, left = cols, bottom = -1, right = -1, obstacleCount = 0;
  cells.forEach((cell, i) => {
    if (obstacles[i]) obstacleCount++;
    if (!cell) return;
    const row = Math.floor(i / cols), col = i % cols;
    top = Math.min(top, row);
    bottom = Math.max(bottom, row);
    left = Math.min(left, col);
    right = Math.max(right, col);
  });
  const boundingBoxRows = bottom - top + 1, boundingBoxCols = right - left + 1;
  if (!canTrimForPlacement(spaceMode, boundaryMode, { obstacleCount, boundingBoxRows, boundingBoxCols })) return layout;

  // 窄阵尽量保留到手绘可恢复的最小边长，不扩大原阵。
  const height = Math.min(rows, Math.max(CUSTOM_GARDEN_MIN_SIZE, boundingBoxRows));
  const width = Math.min(cols, Math.max(CUSTOM_GARDEN_MIN_SIZE, boundingBoxCols));
  top = Math.min(top, rows - height);
  left = Math.min(left, cols - width);
  const trimmed = Array.from({ length: height * width }, (_, i) =>
    cells[(top + Math.floor(i / width)) * cols + left + i % width]);
  return { rows: height, cols: width, cells: trimmed, obstacles: Array<boolean>(trimmed.length).fill(false), boundaryMode };
}

export function placementCells(cells: readonly (FlowerPlantCell | null)[], obstacles: readonly boolean[]) {
  return cells.map((cell, index) =>
    cell && !obstacles[index] ? getFlowerIconName(cell.family, cell.color) : null);
}

/** 每种花要几株 */
export function requirements(cells: readonly (FlowerPlantCell | null)[], obstacles: readonly boolean[] = []) {
  const result: Record<string, number> = {};
  cells.forEach((cell, i) => {
    if (!cell || obstacles[i]) return;
    const key = flowerKey(cell.family, cell.color);
    result[key] = (result[key] ?? 0) + 1;
  });
  return result;
}

export function cappedYield(pmf: number[], limit: number, used: number) {
  const remaining = Math.max(0, Math.floor(limit - used));
  let expected = 0, hit = 0;
  pmf.forEach((prob, k) => {
    expected += prob * Math.min(k, remaining);
    if (k >= remaining) hit += prob;
  });
  return { remaining, expected, hit };
}

export interface GardenSnapshot {
  family: FlowerFamilyId;
  rows: number;
  cols: number;
  cells: (FlowerColorId | null)[];
  obstacles: boolean[];
  boundaryMode: BoundaryMode;
  targets: FlowerColorId[];
  trialRoute?: string;
}

export function validSnapshot(value: GardenSnapshot): boolean {
  if (!value || typeof value.family !== 'string' || ![value.rows, value.cols].every(n => Number.isInteger(n) && n > 0 && n <= 128) ||
      !Array.isArray(value.cells) || !Array.isArray(value.obstacles) ||
      value.cells.length !== value.rows * value.cols || value.obstacles.length !== value.cells.length ||
      !['open_grass', 'walled'].includes(value.boundaryMode) ||
      !Array.isArray(value.targets) || !value.targets.length || value.targets.length > 32 ||
      !value.obstacles.every(x => typeof x === 'boolean')) return false;
  const colors = new Set(getFamilyColorTiers(value.family).map(({ color }) => color));
  const valid = (c: FlowerColorId) => colors.has(c);
  return value.cells.every(c => c === null || valid(c)) && value.targets.every(valid);
}

/** Older unbounded layouts can be 2×2. Pad them without moving planted cells. */
export function padSnapshotForManualLayout(g: GardenSnapshot): GardenSnapshot {
  const rows = Math.max(3, g.rows);
  const cols = Math.max(3, g.cols);
  if (rows === g.rows && cols === g.cols) return g;
  const top = Math.floor((rows - g.rows) / 2);
  const left = Math.floor((cols - g.cols) / 2);
  const cells = Array<FlowerColorId | null>(rows * cols).fill(null);
  const obstacles = Array<boolean>(rows * cols).fill(false);
  for (let row = 0; row < g.rows; row++) for (let col = 0; col < g.cols; col++) {
    const from = row * g.cols + col;
    const to = (row + top) * cols + col + left;
    cells[to] = g.cells[from];
    obstacles[to] = g.obstacles[from];
  }
  return { ...g, rows, cols, cells, obstacles };
}

// Keep one cell of padding around plants, so clipping never removes a potential spawn slot.
export function compactGarden(g: GardenSnapshot): GardenSnapshot {
  const occupied = g.cells.flatMap((c, i) => c || g.obstacles[i] ? [i] : []);
  if (!occupied.length || Math.min(g.rows, g.cols) < 3) return g;
  const bounds = (coords: number[], size: number) => {
    const start = Math.max(0, Math.min(...coords) - 1);
    const end = Math.min(size, Math.max(3, Math.max(...coords) + 2));
    return [Math.min(start, end - 3), end];
  };
  const [top, bottom] = bounds(occupied.map(i => Math.floor(i / g.cols)), g.rows);
  const [left, right] = bounds(occupied.map(i => i % g.cols), g.cols);
  const rows = bottom - top, cols = right - left;
  const indices = Array.from({ length: rows * cols }, (_, i) => (top + Math.floor(i / cols)) * g.cols + left + i % cols);
  return { ...g, rows, cols, cells: indices.map(i => g.cells[i]), obstacles: indices.map(i => g.obstacles[i]) };
}
