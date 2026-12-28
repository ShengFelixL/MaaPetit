import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { stderr } from 'node:process';
import { describe, expect, it, vi } from 'vitest';
import { inLayers, LAYERS } from './layers';
import { report } from './report';

/**
 * Cooking, the handbooks, furniture and outfits, neighbors and starsea stand in layers. Each uses itself and those below it:
 * `catalog` (what the game has, the same for everybody who plays) <- `records` (what is the player's own, and what is worked out
 * from it) <- `runs` (how a task in the game is run, whichever it is) <- `flows` (one thing somebody wants done with several of
 * these, a file each) <- `components/items` (how a thing is shown) <- `features` (pages). Pages do not use each other, and no layer
 * gets to a higher one by way of a module outside the layers. The general controls (`components/ui`) use none of them: they do not
 * know what is put into them.
 *
 * `services` is no layer. It has what runs the whole program and what asks the network, and the two lowest layers stay away from it:
 * looking at a record never takes over the game window and never asks the network.
 *
 * `catalog` answers from its arguments and the UI language alone. Apart from the module of that language, neither it nor
 * anything it loads touches the browser, React, a store or the host.
 *
 * `records` reads and writes what is recorded, on this device or for an account on the host, in the files whose names end in
 * Store or Record, and in hooks. All its other files only calculate, from what they are handed, as `catalog` does.
 *
 * Every task goes through `runs`, so it knows nobody's record. What a task has read is put into one by its flow, or by the host
 * (`maapetit-account/src/scan_reports.rs`).
 *
 * Where a new file goes is asked in `docs/zh-cn/develop/layered-framework.md`. Of a wrong answer this test sees three things. Two
 * are in a folder that sorts by kind: a file whose name says that it is about these pages and that has to do with their files,
 * and one that uses the layers and is used by them alone. A helper that knows nothing of the game is right there, whoever uses
 * it, and so is a service that asks the network. The third is an answer in `catalog` that takes what a player has, has done or
 * wants. What a page works out for itself from a record, and whether something in `records` is the same for everybody, a reviewer
 * has to see.
 *
 * What is wrong inside the layers is refused: which way files use each other, and what nobody can open. What went that way before there
 * were places is on the list `old-crossings.txt`, with the thing that belongs elsewhere. Lines only leave it. A name may mean something
 * else, so it is only reported (`advise`). So is all that is found in a file outside the layers: there somebody may know nothing of
 * them, or this test may be wrong about his file.
 * To refuse that as well is for the maintainers to decide, once nothing of these pages stands in those folders any more: then
 * `refuse` and `misplaced` expect nothing at all.
 *
 * Whatever is refused has two examples in its test: an honest way of writing it differently, which passes, and a mistake that
 * would do harm. A rule for which nobody can write both only advises.
 */
/** The folders that a file of these pages is looked for in vain: those by kind, and the two that the handbooks had before the layers */
const OTHER_FOLDER = /^(?:components(?:\/handbook|\/living)?|hooks|services|stores|utils)\/[^/]+$/;
/** What these pages are about: the word that the name of such a file starts with. Alone it says too little: the album is the photo album, too */
const WORDS = new Set(('album backpack bag clothing cook cooking craft creature cuisine dish furniture gift handbook ingredient '
  + 'islet living material neighbor recipe starsea stock wish wishlist').split(' '));
/** Words that the glossary (`docs/zh-cn/develop/layered-framework.md`) has another one for */
const RETIRED = { cuisine: 'cooking', bag: 'backpack', owned: 'collected', tier: 'quality or proficiency' };
/** All of `records` that is the same whatever a task is about: whose a reading is and what became of it, and how something is kept on this device */
const OF_ANY_TASK = /^records\/(?:reading|device)(?:\/|$)/;
/** What asks the network, by itself or by way of the host: the search of the community market, and the download of pictures */
const ASKS_NETWORK = ['services/aggregatorService', 'services/livingIconService'];
/** Components outside the layers that the layers may use: general controls, and the item icons and names kept with the community market */
const SHARED = ['components/ui/', 'components/ConfirmDialog', 'components/FormControls', 'components/aggregator/aggregatorIcons', 'components/aggregator/aggregatorLocale'];
/** What `runs` may use instead: how the game window is connected, and how one waits for the end of a task */
const CONNECTION = ['components/connection/'];

/** What may be asked by whoever answers from his arguments. The market's name module is plain data too: the official item names in every UI language */
const PLAIN = ['catalog/', 'utils/', 'i18n/', 'components/aggregator/aggregatorLocale'];
/** The one part of that with state, not looked into: names are given in the UI language, which the browser remembers */
const UI_LANGUAGE = 'i18n/index.ts';
const PLAIN_PACKAGES = ['pinyin-pro'];
const BROWSER = /\b(?:localStorage|sessionStorage|indexedDB|(?:window|document|navigator)(?=\??\.)|fetch(?=\())/g;

/** Who shows whichever page is open, and so loads all of them */
const OPEN_PAGES = ['components/shell/DesktopAppShell.tsx', 'App.tsx'];

/** Two files, or a file and what it must not touch: the first uses the second */
const OLD_CROSSINGS = new Set(readFileSync('tests/old-crossings.txt', 'utf8').split(/\r?\n/).filter((line) => line.includes(' -> ')).map((line) => line.trim()));

/** In no page yet, and why */
const HELD_BACK = { 'features/cooking/DishShopPanel.tsx': 'the maintainers have not opened the dish shop to players yet (#1542)' };

/** Path under `src` -> source */
type Sources = ReadonlyMap<string, string>;

const isControl = (file: string) => file.startsWith('components/ui/');
const layerOf = (file: string) => LAYERS.findIndex((layer) => file.startsWith(`${layer}/`));
const pageOf = (file: string) => file.split('/')[1];
/** The words of a file's name: `useBagItems` is use, bag and items, and `frontierScan` has no tier in it */
const wordsOf = (file: string) =>
  (path.posix.basename(file).replace(/\.tsx?$/, '').match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])/g) ?? []).map((word) => word.toLowerCase());

const importNames = (source: string) => [...source.matchAll(/\b(?:from|import\s*\(?)\s*['"]([^'"]+)['"]/g)].map(([, name]) => name);

/** The modules under `src` that a file imports, without their extension */
function importsOf(file: string, source: string): string[] {
  return importNames(source).flatMap((name) => {
    if (name.startsWith('@/')) return [name.slice(2)];
    return name.startsWith('.') ? [path.posix.join(path.posix.dirname(file), name)] : [];
  });
}

const fileOf = (sources: Sources, module: string) =>
  ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map((end) => module + end).find((file) => sources.has(file));

const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

/** Where something lies now, when all that a file does is pass it on to those who still import it by its old name */
const movedTo = (source: string) => /^export (?:\*|\{[^}]*\}) from '@\/([^']+)';$/.exec(withoutComments(source).trim())?.[1];

/** Whether a service asks the network, itself or by one of those that do */
const asksNetwork = (sources: Sources, file: string) => file.startsWith('services/')
  && [file.replace(/\.ts$/, ''), ...importsOf(file, sources.get(file)!)].some((module) => ASKS_NETWORK.includes(module));

/** The questions of the guide, in short */
const WHERE = 'what the game has, the same for everybody, goes to catalog/. A task in the game, and what takes two modules or more and changes what is kept for the '
  + 'player, goes to flows/, however many pages use it. What is the player\'s own, or worked out from it, goes to records/, how a thing is shown to '
  + 'components/items/, and what is a page\'s own to features/<page>/. How a task is run, whichever it is, goes to runs/, and only what asks the network to services/.';
/** What is somebody's own, by the names it has as an argument */
const SOMEBODYS = /\b(owned|collected|marked|met|visited|caught|planted|inventory|stock|wishes|wanted|wants)\??:/g;

/** What to do about each file that is about these pages and was put into another folder */
function misplaced(sources: Sources): string[] {
  const users = new Map<string, string[]>();
  for (const [file, source] of sources) {
    for (const module of importsOf(file, source)) {
      const target = fileOf(sources, module);
      if (target) users.set(target, [...users.get(target) ?? [], file]);
    }
  }
  const usesLayers = (file: string) => importsOf(file, sources.get(file)!).some((module) => inLayers(`${module}/`));
  const ours = (file: string) => {
    const [first, second] = wordsOf(file);
    const named = WORDS.has(first === 'use' ? second : first);
    return /^components\/(?:handbook|living)\//.test(file) || (named && (usesLayers(file) || !!users.get(file)?.some(inLayers)))
      || (usesLayers(file) && !!users.get(file)?.every(inLayers));
  };
  return [...sources.keys()].filter((file) => OTHER_FOLDER.test(file) && ours(file) && !asksNetwork(sources, file)).map((file) => `${file}: ${WHERE}`);
}

/** Who gets into `runs` past its one opening, `index.ts`. An old name outside the layers, which only passes on what has moved, does not */
const pastRuns = (sources: Sources): string[] => [...sources].filter(([file, source]) => !file.startsWith('runs/') && (inLayers(file) || !movedTo(source)))
  .flatMap(([file, source]) => importsOf(file, source).map((module) => fileOf(sources, module) ?? module).filter((target) => target.startsWith('runs/') && target !== 'runs/index.ts')
    .map((target) => `${file} uses ${target}: ask runs/ for it, by its index.ts`));

/** What `runs` takes from the record of one task. The next task would bring its own, and who changes how a task ends would have to know them all */
const recordsInRuns = (sources: Sources): string[] => [...sources].filter(([file]) => file.startsWith('runs/')).flatMap(([file, source]) =>
  importsOf(file, source).filter((module) => module.startsWith('records/') && !OF_ANY_TASK.test(module))
    .map((module) => `${file} uses ${module}: every task goes through runs/, so it knows nobody's record. The flow (flows/) that runs the task asks that `
      + 'record, and hands in what is needed of it here'));

/** Type imports are gone at run time: they cannot bring in state */
const atRunTime = (source: string) => source.replace(/^(?:import|export) type [^;'"]*\bfrom\s*['"][^'"]+['"]/gm, '');

function problem(file: string, target: string): string | null {
  const own = layerOf(file);
  const other = layerOf(target);
  if (isControl(file)) return other >= 0 ? `${file} is a general control and uses ${target}` : null;
  if (other > own) return `${file} uses ${target} of a higher layer`;
  if (own < layerOf('runs/') && target.startsWith('services/')) return `${file} uses ${target}: looking at a record neither runs the program nor asks the network. The flow or the page does that, and hands on what comes of it`;
  if (LAYERS[own] === 'features') return other === own && pageOf(file) !== pageOf(target) ? `${file} uses ${target} of another page` : null;
  const shared = LAYERS[own] === 'catalog' ? PLAIN : LAYERS[own] === 'runs' ? CONNECTION : SHARED;
  const page = other < 0 && target.startsWith('components/') && !shared.some((place) => target.startsWith(place));
  return page ? `${file} uses the page component ${target}` : null;
}

/** Every file that these load, themselves included, with the shortest way there. `enter` says whose imports are followed, `read` which of them */
function loadedBy(sources: Sources, from: readonly string[], enter: (file: string) => boolean = () => true, read = atRunTime, but = OLD_CROSSINGS): Map<string, string> {
  const ways = new Map(from.map((file) => [file, file]));
  for (const [file, way] of ways) {
    if (!enter(file)) continue;
    for (const module of importsOf(file, read(sources.get(file)!))) {
      const next = fileOf(sources, module);
      if (next && !ways.has(next) && !but.has(`${file} -> ${next}`)) ways.set(next, `${way} -> ${next}`);
    }
  }
  return ways;
}

/** The file that an import means, by its old name or by the new one: it is the same thing */
const nowAt = (sources: Sources, module: string) => {
  const file = fileOf(sources, module);
  return file ? movedTo(sources.get(file)!) ?? file : module;
};

/** `a -> b` for each file that uses something it must not, and why */
const crossings = (sources: Sources) => new Map([...sources].filter(([file]) => layerOf(file) >= 0 || isControl(file)).flatMap(([file, source]) =>
  importsOf(file, source).flatMap((module) => {
    const target = nowAt(sources, module);
    const why = problem(file, target);
    return why ? [[`${file} -> ${target}`, why] as const] : [];
  })));

/** The ways from a layer to a higher one, and from a record to the network. The log and the store load services of the program: those a record only may not name itself */
function detours(sources: Sources): string[] {
  const kept = (file: string, own: number) => layerOf(file) > own || (own < layerOf('runs/') && ASKS_NETWORK.some((service) => file === `${service}.ts`));
  return LAYERS.flatMap((_, own) => [...loadedBy(sources, [...sources.keys()].filter((file) => layerOf(file) === own), (file) => layerOf(file) <= own)]
    .filter(([file]) => kept(file, own)).map(([, way]) => way));
}

/**
 * The ways from a page to another one that go through a file outside the pages. What opens the pages (`OPEN_PAGES`)
 * knows all of them: nobody goes on from there
 */
function betweenPages(sources: Sources): string[] {
  const pages = [...new Set([...sources.keys()].filter((file) => file.startsWith('features/')).map(pageOf))];
  return pages.flatMap((page) => {
    const own = [...sources.keys()].filter((file) => file.startsWith(`features/${page}/`));
    const another = (file: string) => file.startsWith('features/') && pageOf(file) !== page;
    return [...loadedBy(sources, own, (file) => !another(file) && !OPEN_PAGES.includes(file))].filter(([file]) => another(file)).map(([, way]) => way);
  });
}

/** The files of the pages that nothing in the program uses, not even as a type */
function unopened(sources: Sources): string[] {
  const used = loadedBy(sources, ['main.tsx'], undefined, (source) => source);
  return [...sources.keys()].filter((file) => file.startsWith('features/') && !used.has(file) && !(file in HELD_BACK))
    .map((file) => `${file}: no page of the program uses it. A new page is opened by components/shell/DesktopAppShell.tsx`);
}

/** What a file loads that answers from its arguments alone, and that has, or could have, state: a way there for each */
function stateBehind(sources: Sources, answers: (file: string) => boolean, but = OLD_CROSSINGS): string[] {
  const allowed = (file: string) => answers(file) || PLAIN.some((place) => file.startsWith(place));
  const ways = loadedBy(sources, [...sources.keys()].filter(answers), (file) => allowed(file) && file !== UI_LANGUAGE, atRunTime, but);
  return [...ways].flatMap(([file, way]) => {
    if (!allowed(file)) return [way];
    if (file === UI_LANGUAGE) return [];
    const source = atRunTime(sources.get(file)!);
    const packages = importNames(source).filter((name) => !/^(?:\.|@\/|@resource-data\/)/.test(name) && !PLAIN_PACKAGES.includes(name));
    const browser = withoutComments(source).match(BROWSER) ?? [];
    return [...new Set([...packages, ...browser])].filter((name) => !but.has(`${file} -> ${name}`)).map((name) => `${way} uses ${name}`);
  });
}

/**
 * The modules of records/ that only say what is so: what all of them rest on, and what is recorded of the player, each for itself. Whoever works
 * something out asks them, so they ask one another at most: a module that one of them leans on can never ask it, and whoever wants the one fact
 * gets all of that module as well. `cooking` is not among them, as it also works out what the stock is enough for.
 */
const FACTS = ['ingredientGroups', 'inventory', 'neighbors', 'wishlist'];

/**
 * A folder in records/ is a module: one thing, and what others may ask of it. They use its openings only: `index.ts`, which works
 * something out of what it is given and has the types, and `store.ts`, which reads and saves. No two modules lean on each other,
 * not by way of a third either. Nothing lies beside the folders: of such a file nobody can say whose it is, or which way it leans.
 */
function modules(sources: Sources): { loose: string[]; past: string[]; upward: string[]; round: string[]; leaning: string[] } {
  const moduleOf = (file: string) => /^records\/(\w+)\//.exec(file)?.[1];
  /** The files beside the folders, each with the modules it has to do with */
  const beside = new Map([...sources.keys()].filter((file) => /^records\/[^/]+$/.test(file)).map((file) => [file, new Set<string>()]));
  const past: string[] = [];
  const upward = new Set<string>();
  const leaning: string[] = [];
  const leans = new Map<string, Set<string>>();
  for (const [file, source] of sources) {
    for (const target of importsOf(file, source).map((module) => fileOf(sources, module))) {
      const [from, to] = [moduleOf(file), target && moduleOf(target)];
      if (to) beside.get(file)?.add(to);
      if (from && target) beside.get(target)?.add(from);
      if (!target || !to || from === to) continue;
      if (!/^records\/\w+\/(?:index|store)\.ts$/.test(target)) past.push(`${file} uses ${target}: ask records/${to} for it, by its index.ts or store.ts`);
      if (!from) continue;
      leaning.push(`${file} -> ${target}`);
      if (OLD_CROSSINGS.has(`${file} -> ${target}`)) continue;
      leans.set(from, (leans.get(from) ?? new Set()).add(to));
      if (FACTS.includes(from) && !FACTS.includes(to)) upward.add(`${file} uses records/${to}, which could then never ask records/${from}. Work out what takes `
        + 'both in a module above them, as records/giftPlan is above records/neighbors, or let whoever asks hand in what is needed. If that one only says what is so itself, '
        + 'it belongs into FACTS of client/tests/layers.test.ts');
    }
  }
  const reaches = (from: string, seen = new Set<string>()): Set<string> => {
    for (const next of leans.get(from) ?? []) if (!seen.has(next)) { seen.add(next); reaches(next, seen); }
    return seen;
  };
  const loose = [...beside].map(([file, near]) => `${file}: everything in records/ is part of a module. Put it into the folder of what it is about`
    + `${[...near].map((module, index) => `${index ? ' or' : ', here perhaps'} records/${module}/`).join('')}; something of its own gets a new folder, with an index.ts for the others`);
  return { loose, past, upward: [...upward], leaning, round: [...leans.keys()].filter((module) => reaches(module).has(module)).sort() };
}

/** What `catalog` loads that has, or could have, state */
const stateInCatalog = (sources: Sources, but = OLD_CROSSINGS) => stateBehind(sources, (file) => file.startsWith('catalog/'), but);

/** Whether a file of `records` reads and saves, by its name: a store, the record as it is kept, or a hook. All the others only calculate */
const keeps = (file: string) => /^records\/(?:(?:device|account)\/|\w+\/store\.ts$|\w+\/(?:use[A-Z]\w*|\w+(?:Store|Record))\.tsx?$)/.test(file);
const stateInCalculations = (sources: Sources, but = OLD_CROSSINGS) => stateBehind(sources, (file) => file.startsWith('records/') && !keeps(file), but)
  .map((way) => `${way}. A file of records/ whose name does not end in Store or Record only calculates: hand it what was read, and put what reads or saves into one that does`);

/** Who in `catalog` does not answer the same for everybody */
const personal = (sources: Sources): string[] => [...sources].filter(([file]) => file.startsWith('catalog/')).flatMap(([file, source]) =>
  [...new Set([...withoutComments(source).matchAll(SOMEBODYS)].map(([, name]) => name))]
    .map((name) => `${file}: what is worked out from \`${name}\` is not the same for everybody who plays, so it goes to records/`));

const client: Sources = new Map(readdirSync('src', { recursive: true, encoding: 'utf8' })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => /\.tsx?$/.test(file) && !file.endsWith('.d.ts'))
  .map((file) => [file, readFileSync(path.join('src', file), 'utf8')]));

/** The files outside the layers that a problem starts with: it names the one that has it, or both that do the same */
const others = (problem: string) => problem.split(/: | uses | is a /)[0].split(' and ').filter((file) => !inLayers(file));

/** Refuses each problem that only files of the layers have, and reports the others */
function refuse(problems: string[]) {
  report(problems.flatMap((problem) => others(problem).map((file) => ({ file: `client/src/${file}`, problem }))));
  expect(problems.filter((problem) => !others(problem).length)).toEqual([]);
}

/** Reports what only looks wrong, wherever it is: a name or a word may mean something else there */
const advise = (problems: string[]) => report(problems.map((problem) => ({ file: `client/src/${problem.split(':')[0]}`, problem })));

/** The client without the files that are only reported, so that an example added to it is all there is to see */
const reported = new Set(misplaced(client).map((problem) => problem.split(':')[0]));
const tidy: Sources = new Map([...client].filter(([file]) => !reported.has(file)));

describe('client layers', () => {
  it('are used from the top down only', () => {
    const files = [...client.keys()].filter((file) => layerOf(file) >= 0);
    for (const layer of LAYERS) expect(files.some((file) => file.startsWith(`${layer}/`)), layer).toBe(true);
    refuse([...crossings(client)].filter(([pair]) => !OLD_CROSSINGS.has(pair)).map(([, why]) => why));
    expect(['services/hostClient', 'services/workbenchTask', 'services/configService'].map((module) => nowAt(client, module)))
      .toEqual(['utils/hostClient', 'runs/workbenchTask', 'services/configService.ts']);
  });

  it('list only crossings that are still there', () => {
    const all = new Set<string>();
    const steps = [...stateInCatalog(client, all), ...stateInCalculations(client, all)].map((found) => found.split('. ')[0].split(/ -> | uses /));
    const found = new Set([...crossings(client).keys(), ...modules(client).leaning, ...steps.flatMap((way) => way.slice(1).map((next, step) => `${way[step]} -> ${next}`))]);
    expect([...OLD_CROSSINGS].filter((pair) => !found.has(pair)), 'not any more: take these lines out of old-crossings.txt').toEqual([]);
  });

  it('are refused what is wrong in them, and in another file it is only reported', () => {
    const said = vi.spyOn(stderr, 'write').mockImplementation(() => true);
    vi.stubEnv('GITHUB_ACTIONS', undefined);
    vi.stubEnv('GITHUB_STEP_SUMMARY', undefined);
    expect(() => refuse(['records/a.ts uses features/living/B of a higher layer'])).toThrow();
    expect(() => refuse(['records/a.ts and records/b.ts: both ask the host for get_umbrellas'])).toThrow();
    expect(said).not.toHaveBeenCalled();
    const elsewhere = ['components/ui/A.tsx is a general control and uses records/b', 'records/a.ts and components/B.tsx: both ask the host for get_umbrellas'];
    refuse(elsewhere);
    expect(said.mock.calls.flat()).toEqual(elsewhere.map((problem) => `Layers (advisory) ${problem}\n`));
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('take in every new file of these pages', () => {
    advise(misplaced(client));
    const adding = (file: string, source = '', user = 'components/shell/DesktopAppShell.tsx') => misplaced(new Map([...tidy, [file, source],
      [user, `${tidy.get(user) ?? ''}\nimport '@/${file.replace(/\.tsx?$/, '')}';`]]));
    expect(adding('components/CookingTimer.tsx', "import { cookingItems } from '@/catalog/handbookCooking';")).toHaveLength(1);
    expect(adding('components/living/Shelf.tsx')).toHaveLength(1);
    expect(adding('hooks/useRecipeNotes.ts', '', 'features/cooking/CookingWorkbenchModal.tsx')).toHaveLength(1);
    expect(adding('services/wishNotes.ts', "import { x } from '@/records/wishlist/wishlist';")).toHaveLength(1);
    expect(adding('utils/whatIsMissing.ts', "import { knownTotal } from '@/records/inventory/inventory';", 'features/cooking/RecipeCards.tsx')).toHaveLength(1);
    // What asks the network is a service. A task is none: with the record that it fills it is a thing done with both, however few use it
    expect(adding('services/wishOffers.ts', "import { aggregatorFetch } from './aggregatorService';", 'flows/wishShops.ts')).toEqual([]);
    expect(adding('services/recipeWatchService.ts', "import { createScanRun } from '@/runs';")).toHaveLength(1);
    expect(adding('flows/recipeWatch.ts', "import { createScanRun } from '@/runs';\nimport { useCuisineRecordStore } from '@/records/cooking/store';")).toEqual([]);
    // Neither what a scan found nor what is worked out from it asks anybody any more
    expect(adding('services/recipeWatchReport.ts', '', 'flows/cookingRun.ts')).toHaveLength(1);
    expect(adding('services/dishPrices.ts', "import type { DishStack } from '@/records/dishShop/dishShopPlan';", 'features/cooking/DishShopPanel.tsx')).toHaveLength(1);
    expect(adding('features/cooking/CookingTimer.tsx')).toEqual([]);
    expect(adding('components/FishingTimer.tsx')).toEqual([]);
    // Of the photo album and the gift codes, not of the handbooks: the name says one of their words, and nothing else does
    expect(adding('components/AlbumLightbox.tsx', "import { photoDate } from '@/utils/photoAlbum';", 'components/PhotoAlbumPage.tsx')).toEqual([]);
    expect(adding('utils/albumExport.ts', '', 'services/photoAlbumService.ts')).toEqual([]);
    expect(adding('hooks/useGiftCodes.ts', "import { useEffect } from 'react';")).toEqual([]);
    // General helpers, also those that so far only one of these pages uses
    expect(adding('utils/percent.ts', '', 'features/cooking/RecipeCards.tsx')).toEqual([]);
    expect(adding('hooks/useDebounced.ts', "import { useEffect } from 'react';", 'features/cooking/CookingWorkbenchModal.tsx')).toEqual([]);
  });

  it('name their files with the words of the glossary', () => {
    const wrong = (file: string) => Object.entries(RETIRED).filter(([word]) => wordsOf(file).some((said) => said === word || said === `${word}s`))
      .map(([word, say]) => `${file}: say ${say}, not ${word}`);
    const named = [...client.keys()].filter(inLayers);
    expect(named).toContain('flows/backpackScan.ts');
    advise(named.flatMap(wrong));
    expect(wrong('records/bagStore.ts')).toEqual(['records/bagStore.ts: say backpack, not bag']);
    expect(['features/cooking/useOwnedDishes.ts', 'components/items/IsletTiers.tsx'].flatMap(wrong)).toHaveLength(2);
    expect(['features/neighbors/CabbageNote.tsx', 'flows/frontierScan.ts', 'catalog/drownedBell.ts'].flatMap(wrong)).toEqual([]);
  });

  it('have a page to open for everything in them', () => {
    expect(unopened(client)).toEqual([]);
    const adding = (files: Record<string, string>) => unopened(new Map([...client, ...Object.entries(files)]));
    // A page that nobody can open is work that no player ever sees
    expect(adding({ 'features/photos/PhotosPage.tsx': '' })).toHaveLength(1);
    // What two files of a page share may be a type alone
    const page = 'features/creatures/CreatureWorkbenchModal.tsx';
    expect(adding({ 'features/creatures/types.ts': 'export interface Marks { id: string }', [page]: `import type { Marks } from './types';\n${client.get(page)}` })).toEqual([]);
    // Whoever opens one to players does right, and need not know of our list
    const loaded = loadedBy(client, ['main.tsx']);
    report(Object.keys(HELD_BACK).filter((file) => !client.has(file) || loaded.has(file))
      .map((file) => ({ file: `client/src/${file}`, problem: `${file} is no longer held back: its line in HELD_BACK of client/tests/layers.test.ts can go` })));
  });

  it('do not reach a higher layer, or another page, through another module', () => {
    expect(detours(client)).toEqual([]);
    expect(betweenPages(client)).toEqual([]);
  });

  it('cut records into modules with an opening each', () => {
    const { loose, past, round } = modules(client);
    refuse(loose);
    refuse(past);
    expect(round, 'modules of records/ that lean on each other: what both need belongs below them').toEqual([]);
    const made = (files: Record<string, string>) => modules(new Map(Object.entries(files)));
    expect(made({ 'records/a/index.ts': "export { x } from './x';", 'records/a/x.ts': '', 'records/a/xStore.ts': '', 'features/p/P.tsx': "import { x } from '@/records/a/x';" }).past).toHaveLength(1);
    expect(made({ 'records/a/index.ts': '', 'records/a/store.ts': '', 'features/p/P.tsx': "import { x } from '@/records/a';\nimport { y } from '@/records/a/store';" }).past).toEqual([]);
    expect(made({ 'records/a/index.ts': "import type { Y } from '@/records/b';", 'records/b/index.ts': "import type { X } from '@/records/a';" }).round).toEqual(['a', 'b']);
    // Beside the folders it would lean on a, and a on it, and nobody would see it go round
    const seeds = "import { x } from '@/records/a';\nexport const seeds = (held: number) => held > x;";
    expect(made({ 'records/a/index.ts': '', 'records/seeds.ts': seeds }).loose).toEqual([expect.stringMatching(/^records\/seeds\.ts: .* records\/a\/;/)]);
    expect(made({ 'records/a/index.ts': '', 'records/seeds/index.ts': seeds }).loose).toEqual([]);
  });

  it('let whoever works something out ask what is recorded', () => {
    refuse(modules(client).upward);
    expect(FACTS.filter((name) => !client.has(`records/${name}/index.ts`)), 'gone, or called something else: then nothing is looked at here').toEqual([]);
    // Not among the files there are: the first of these may be one of them one day
    const made = (files: Record<string, string>) => modules(new Map([
      ...['cooking', 'giftPlan', 'inventory', 'neighbors', 'wishlist'].map((name) => [`records/${name}/index.ts`, ''] as const), ...Object.entries(files),
    ]));
    const downward = { 'records/cooking/giftDishes.ts': "import { foundState } from '@/records/neighbors';" };
    const upward = { 'records/neighbors/giftIdeas.ts': "import { dishesFromStock } from '@/records/cooking';" };
    expect(made(downward)).toMatchObject({ upward: [], round: [] });
    // This one alone goes round nowhere. Let in, it is found only when somebody writes the one above, who does nothing wrong and is refused
    expect(made(upward)).toMatchObject({ upward: [expect.stringMatching(/^records\/neighbors\/giftIdeas\.ts uses records\/cooking, /)], round: [] });
    expect(made({ ...upward, ...downward }).round).toEqual(['cooking', 'neighbors']);
    // The same idea in a module above both, or with the dishes handed in; and a fact that asks another one
    expect(made({ 'records/giftPlan/giftIdeas.ts': `${Object.values(upward)[0]}\n${Object.values(downward)[0]}` })).toMatchObject({ upward: [], round: [] });
    expect(made({ 'records/neighbors/giftIdeas.ts': 'export const ideas = (found: FoundGifts, dishes: Iterable<string>) => [...dishes].filter((dish) => !(dish in found));' }).upward).toEqual([]);
    expect(made({ 'records/wishlist/enough.ts': "import type { HeldCount } from '@/records/inventory';\nexport const enough = (held: HeldCount, count: number) => held.known >= count;" }))
      .toMatchObject({ upward: [], round: [] });
  });

  it('run a task without knowing whose record it is about', () => {
    refuse(recordsInRuns(client));
    const made = (source: string) => recordsInRuns(new Map([['runs/scanRun.ts', source]]));
    expect(made("import { fetchBackpack } from '@/records/inventory/store';\nconst ended = () => fetchBackpack();")).toHaveLength(1);
    // How its record is shown the flow hands in. Whose a reading is, and what became of it, is the same for every scan
    expect(made("import type { Kept } from '@/records/reading';\nimport { saveTexts } from '@/records/device';\nconst ended = (kept: Kept, show: (account: string) => Promise<void>) => kept.outcome === 'saved' && show(kept.account);")).toEqual([]);
  });

  it('ask runs for a task by its one opening', () => {
    refuse(pastRuns(client));
    const past = (file: string, source: string) => pastRuns(new Map([['runs/index.ts', "export { createScanRun } from './scanRun';"], ['runs/scanRun.ts', ''], [file, source]]));
    expect(past('flows/crops.ts', "import { createScanRun } from '@/runs';")).toEqual([]);
    expect(past('flows/crops.ts', "import { createScanRun } from '@/runs/scanRun';")).toEqual(['flows/crops.ts uses runs/scanRun.ts: ask runs/ for it, by its index.ts']);
    // Those of others who import it by its old name are not told to change that; whoever works in the layers goes the way of the others there
    const passedOn = "/** Moved */\nexport { createScanRun } from '@/runs/scanRun';";
    expect([past('services/scanRun.ts', passedOn), past('flows/scanRun.ts', passedOn)].map(({ length }) => length)).toEqual([0, 1]);
  });

  it('keep item data free of state', () => {
    expect(stateInCatalog(client)).toEqual([]);
    // `utils` is open to it, but not the calls to the host, which lie there for `records`
    const asking = "import { query } from '@/utils/hostClient';";
    expect(stateInCatalog(new Map([...client, ['catalog/a.ts', asking]]))).toContain('catalog/a.ts -> utils/hostClient.ts uses @tauri-apps/api/core');
  });

  it('keep apart what calculates in records and what reads and saves', () => {
    expect(stateInCalculations(client)).toEqual([]);
    const adding = (source: string, file = 'records/dishHints/dishHints.ts') => stateInCalculations(new Map([...client, [file, source]]));
    // Handed in, however it is written: a value, a question to ask, the shape of a record
    for (const honest of [
      "import type { Wishes } from '@/records/wishlist';\nexport const wanted = (wishes: Wishes) => Object.keys(wishes).length;",
      "import { knownTotal } from '@/records/inventory';\nimport type { CuisineInventory } from '@/records/cooking';\nexport const enough = (inventory: CuisineInventory | null, held = (id: string) => knownTotal(inventory, id)) => held('1') > 0;",
      "import i18n from '@/i18n';\nexport const title = (count: number) => i18n.t('common.save', { count });",
    ]) expect(adding(honest), honest).toEqual([]);
    // Whoever looks at the record of the moment gives another answer once the account changes, and nobody who asked hears of it
    expect(adding("import { useWishlistStore } from '@/records/wishlist/store';\nexport const any = () => useWishlistStore.getState().record !== null;")[0])
      .toMatch(/^records\/dishHints\/dishHints\.ts -> records\/wishlist\/store\.ts\. A file of records\/ .* only calculates/);
    expect(adding("import { fetchBackpack } from '@/records/inventory/store';")).toHaveLength(1);
    expect(adding("import { query } from '@/utils/hostClient';")[0]).toContain('only calculates');
    expect(adding("export const last = () => sessionStorage.getItem('dish');")[0]).toContain('uses sessionStorage');
    expect(adding("import { create } from 'zustand';\nexport const useHints = create(() => ({}));")[0]).toContain('uses zustand');
    expect(adding("import { create } from 'zustand';\nexport const useHints = create(() => ({}));", 'records/dishHints/dishHintsStore.ts')).toEqual([]);
  });

  it('keep item data the same for everybody', () => {
    advise(personal(client));
    const adding = (source: string) => personal(new Map([['catalog/a.ts', source]]));
    expect(adding('export const missing = (kind: string, collected: ReadonlySet<string>) => [];')[0]).toContain('goes to records/');
    expect(adding('export function enough({ stock, recipe }: { stock?: Stock; recipe: Recipe }) {}')).toHaveLength(1);
    expect(adding("// owned: by the player\nexport const birdHandbook = { marksKey: 'maapetit-bird-owned-v1' };")).toEqual([]);
  });

  it('notices the usual mistakes', () => {
    expect(importsOf('records/a.ts', "import { A } from '@/catalog/x';\nconst b = await import('../features/living/B');"))
      .toEqual(['catalog/x', 'features/living/B']);
    expect(problem('catalog/a.ts', 'records/b')).toBeTruthy();
    expect(problem('catalog/a.ts', 'components/ui/Modal')).toBeTruthy();
    expect(problem('components/items/A.tsx', 'features/living/B')).toBeTruthy();
    expect(problem('features/living/A.tsx', 'features/cooking/B')).toBeTruthy();
    expect(problem('records/a.ts', 'components/TaskList')).toBeTruthy();
    expect(problem('records/a.ts', 'runs/index')).toBeTruthy();
    expect(problem('records/a.ts', 'services/aggregatorService')).toBeTruthy();
    expect(problem('records/a.ts', 'utils/hostClient')).toBeNull();
    expect(problem('catalog/a.ts', 'services/aggregatorService')).toBeTruthy();
    expect(problem('records/a.ts', 'flows/b')).toBeTruthy();
    expect(problem('runs/a.ts', 'features/cooking/B')).toBeTruthy();
    expect(problem('runs/a.ts', 'components/items/B')).toBeTruthy();
    expect(problem('runs/a.ts', 'components/TaskList')).toBeTruthy();
    expect(problem('runs/a.ts', 'flows/b')).toBeTruthy();
    expect(problem('runs/a.ts', 'records/b')).toBeNull();
    expect(problem('runs/a.ts', 'services/maaService')).toBeNull();
    expect(problem('runs/a.ts', 'components/connection/callbackCache')).toBeNull();
    expect(problem('flows/a.ts', 'components/items/B')).toBeTruthy();
    expect(problem('flows/a.ts', 'components/TaskList')).toBeTruthy();
    expect(problem('flows/a.ts', 'runs/index')).toBeNull();
    expect(problem('flows/a.ts', 'services/shopOffersService')).toBeNull();
    expect(problem('flows/a.ts', 'records/b')).toBeNull();
    expect(problem('components/items/A.tsx', 'flows/b')).toBeNull();
    expect(problem('components/items/A.tsx', 'runs/index')).toBeNull();
    expect(problem('features/living/A.tsx', 'components/items/B')).toBeNull();
    expect(problem('components/items/A.tsx', 'components/ui/Modal')).toBeNull();
    expect(problem('components/ui/A.tsx', 'components/items/B')).toBeTruthy();
    expect(problem('components/ui/A.tsx', 'runs/index')).toBeTruthy();
    expect(problem('components/ui/A.tsx', 'stores/appStore')).toBeNull();
  });

  it('notices a detour, whichever way it is imported', () => {
    const through = (line: string) => detours(new Map([
      ['records/a.ts', "import { b } from '@/utils/b';"], ['utils/b.ts', line], ['components/items/index.ts', ''], ['features/living/C.tsx', ''],
      ['runs/index.ts', ''], ['flows/album.ts', "import { createScanRun } from '@/runs';"], ['services/configService.ts', ''], ['services/aggregatorService.ts', ''],
      ['services/routeStudioService.ts', "import { createWorkbenchRun } from '@/runs';"],
    ]));
    expect(through("import { C } from '@/features/living/C';")).toEqual(['records/a.ts -> utils/b.ts -> features/living/C.tsx']);
    expect(through("import { startAlbum } from '@/flows/album';")).toEqual(['records/a.ts -> utils/b.ts -> flows/album.ts']);
    expect(through("import { createScanRun } from '@/runs';")).toEqual(['records/a.ts -> utils/b.ts -> runs/index.ts']);
    // By way of a service of the program, too. That one itself is no harm, but the network is
    expect(through("import { runRoute } from '@/services/routeStudioService';")).toEqual(['records/a.ts -> utils/b.ts -> services/routeStudioService.ts -> runs/index.ts']);
    expect(through("import { loadConfig } from '@/services/configService';")).toEqual([]);
    expect(through("import { aggregatorFetch } from '@/services/aggregatorService';")).toEqual(['records/a.ts -> utils/b.ts -> services/aggregatorService.ts']);
    expect(through("export * from '../features/living/C';")).toHaveLength(1);
    expect(through("const load = () => import('@/features/living/C');")).toHaveLength(1);
    expect(through("import '@/components/items';")).toHaveLength(1);
    expect(through("import type { Props } from '@/features/living/C';")).toEqual([]);
  });

  it('notices a page that gets to another one through a file outside, and says the shortest way', () => {
    const through = (files: Record<string, string>) => betweenPages(new Map(Object.entries({
      'features/cooking/Stove.tsx': "import { b } from '@/utils/b';", 'utils/b.ts': '', 'utils/c.ts': '',
      'features/neighbors/Gifts.tsx': '', 'features/neighbors/NeighborPage.tsx': '', 'components/shell/DesktopAppShell.tsx': "import '@/features/neighbors/NeighborPage';", ...files,
    })));
    // Whoever changes or takes out the neighbors' page breaks the stove's, and nothing in either folder says so
    expect(through({ 'utils/b.ts': "export { gifts } from '@/features/neighbors/Gifts';" })).toEqual(['features/cooking/Stove.tsx -> utils/b.ts -> features/neighbors/Gifts.tsx']);
    expect(through({ 'utils/b.ts': "import './c';\nconst load = () => import('./d');", 'utils/c.ts': "import '@/features/neighbors/Gifts';", 'utils/d.ts': "import './c';" }))
      .toEqual(['features/cooking/Stove.tsx -> utils/b.ts -> utils/c.ts -> features/neighbors/Gifts.tsx']);
    // Two pages may use the same file, name each other's types there, and have the shell open the other one
    expect(through({ 'utils/b.ts': "import type { Props } from '@/features/neighbors/Gifts';", 'features/neighbors/Gifts.tsx': "import { b } from '@/utils/b';" })).toEqual([]);
    expect(through({ 'utils/b.ts': "import { openPage } from '@/components/shell/DesktopAppShell';" })).toEqual([]);
  });

  it('notices state in item data, also in what it loads', () => {
    const using = (catalog: string, util = '') => stateInCatalog(new Map([
      ['catalog/a.ts', catalog], ['utils/b.ts', util], ['stores/appStore.ts', ''], ['services/c.ts', ''], ['i18n/index.ts', 'localStorage'],
    ]));
    expect(using("export const owned = () => localStorage.getItem('key');")).toEqual(['catalog/a.ts uses localStorage']);
    expect(using("import { useState } from 'react';")).toEqual(['catalog/a.ts uses react']);
    expect(using("import { create } from 'zustand';")).toHaveLength(1);
    expect(using("import { useAppStore } from '@/stores/appStore';")).toEqual(['catalog/a.ts -> stores/appStore.ts']);
    expect(using("import { b } from '@/utils/b';", 'export const b = sessionStorage;')).toEqual(['catalog/a.ts -> utils/b.ts uses sessionStorage']);
    expect(using("import { b } from '@/utils/b';", "export { c } from '../services/c';")).toEqual(['catalog/a.ts -> utils/b.ts -> services/c.ts']);
    expect(using("import { b } from '@/utils/b';", "export const b = () => fetch('/api');")).toEqual(['catalog/a.ts -> utils/b.ts uses fetch']);
    expect(using("import type { Stock } from '@/utils/b';\nimport i18n from '@/i18n'; // not localStorage", 'localStorage')).toEqual([]);
    expect(using("export const seat = { en: 'Window seat', path: Array.from('window') };")).toEqual([]);
  });
});
