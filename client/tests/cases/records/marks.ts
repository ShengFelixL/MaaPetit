import { creatureHandbook } from '@/catalog/handbookCreatures';
import { cropHandbook } from '@/catalog/handbookCrops';
import { flowerHandbook } from '@/catalog/handbookFlowers';
import { furnitureCatalog } from '@/catalog/furnitureCatalog';
import type { MarksRecord } from '@/records/marks/handbookMarks';
import { loadMarks, saveMarks, tick, useMarksStore } from '@/records/marks/handbookMarksStore';
import { ME, type RecordPages } from '../pages';

type Told = MarksRecord & { account_key: string; left_out?: number };
const AT = '2026-12-25T00:00:00Z';
const OTHERS = { crop: { 30214: AT }, furniture: { 1128: AT } };

export default {
  open: () => loadMarks(),
  changes: [
    // The player
    [() => tick(creatureHandbook, { add: ['41002', '41006'], remove: [] }),
      { account_key: ME, marks: { creature: { 41002: AT, 41006: AT } }, whole: { creature: true } } satisfies Told],
    // The album, which showed all of the crops and the flowers, and a piece of furniture that was made
    [() => saveMarks(ME, {
      seen: [{ handbook: cropHandbook, ids: [30214] }, { handbook: flowerHandbook, ids: ['daisy:yellow'] }, { handbook: furnitureCatalog, ids: ['1128'] }],
      whole: { crop: true, flower: true },
    }), {
      account_key: ME, marks: { creature: { 41002: AT, 41006: AT }, flower: { 'daisy:yellow': AT }, ...OTHERS },
      whole: { creature: true, crop: true, flower: true, furniture: false },
    } satisfies Told],
    // No flower is left, and that is not the same as nobody having marked one
    [() => tick(flowerHandbook, { add: [], remove: ['daisy:yellow'] }),
      { account_key: ME, marks: { creature: { 41002: AT, 41006: AT }, ...OTHERS }, whole: { creature: true, crop: true, flower: true, furniture: false } } satisfies Told],
    // The album again: there are more fish than are marked, with a name that nobody could read
    [() => saveMarks(ME, { whole: { 'creature/fish': false } }), {
      account_key: ME, marks: { creature: { 41002: AT, 41006: AT }, ...OTHERS },
      whole: { creature: true, 'creature/fish': false, crop: true, flower: true, furniture: false },
    } satisfies Told],
    [() => tick(creatureHandbook, { add: ['41010'], remove: [] }),
      { account_key: ME, marks: { creature: { 41010: AT, 'of a later version': AT } }, whole: { creature: true }, left_out: 1 } satisfies Told],
  ],
  shown: () => {
    const { accountKey, marks, whole, leftOut } = useMarksStore.getState().record!;
    return { account_key: accountKey, marks, whole, left_out: leftOut };
  },
} satisfies RecordPages;
