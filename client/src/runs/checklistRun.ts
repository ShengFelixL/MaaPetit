/**
 * A task that does what is on a list of the player's, like 「自动制作」: what is done is ticked off while the task goes on, and nothing
 * is done twice.
 *
 * The host goes on with a run whether the page that started it is still there or not. So the run is noted with the list from the moment
 * the host gets it, until nothing more can come of it: whichever page is opened next goes on with this one, and no other starts before.
 * Unlike a scan, whose finds the host keeps, it reads on after a stop, until the run is over: what was done just before the stop would
 * stay on the list, and be done again.
 */
import { taskEnded } from '@/records/account/store';
import { notifyToast } from '@/utils/notifyToast';
import { hasEnded, newSession, polling, reportPage, type ReadReport, type ReportPage, type TaskReport } from './reportRun';

/** A run that was noted: the session it reports under, and what the host calls it. */
interface NotedRun {
  session: string;
  run: string;
}

/**
 * The list, and with it the run that is not settled yet and what was ticked off for it. All of it is saved in one write: with only a part of
 * it, a page that is opened again ticks off too much, or too little.
 */
interface Checklist<R> {
  unsettled: () => NotedRun | null;
  begin: (session: string, run: string) => void;
  /** Tick off what the report says was done in this run. It says all that was done so far, and may come again, on another page as well. */
  tick: (session: string, report: R) => void;
  finish: (session: string) => void;
}

/** `texts` also has `lost`, for when nobody can say how much was done. */
interface ChecklistTask<R> extends ReportPage {
  read: ReadReport<R>;
  list: Checklist<R>;
  /** Take what the page still shows of the last run off it. */
  clear: () => void;
}

/** What else becomes of the report in the end, whichever way it came. null: there is none, or it cannot be read. */
type Ended<R> = (report: R | null) => Promise<void>;

export function createChecklistRun<R extends TaskReport>({ read, list, clear, ...page }: ChecklistTask<R>) {
  const { run, task, text, addLine, showLines } = reportPage(page);
  const { store } = page;
  const lastLine = (): string | undefined => store.getState().lines.slice(-1)[0];

  /** `last`: go on with this one instead of starting another. */
  const go = (last: NotedRun | null, params: Record<string, unknown>, ended: Ended<R>): Promise<void> => run.start(async ({ signal, perform, follow, hostRuns }) => {
    const session = last?.session ?? newSession();
    let finished = false;
    let failure: string | null = null;
    const take = (report: R | null): void => {
      showLines(report);
      if (report) list.tick(session, report);
    };
    const poll = polling(() => read(session), take, () => finished);
    /** As it is now; undefined when it cannot be read. */
    const latest = async (): Promise<R | null | undefined> => {
      finished = true;
      try {
        const report = await read(session);
        take(report);
        return report;
      } catch {
        return undefined;
      }
    };
    clear();
    store.setState({ lines: [text('connecting')] });
    try {
      if (last) {
        await follow(last.run, poll);
        if (signal.aborted) failure = text('stopped');
      } else await perform({
        ...task(session, params),
        onSubmit: (id) => list.begin(session, id),
        poll,
        failureDetail: async () => {
          const report = await latest();
          return (hasEnded(report) && lastLine()) || text('failed');
        },
        onSuccess: async () => {
          if ((await latest())?.status !== 'succeeded') throw new Error(text('failed'));
          notifyToast('success', lastLine() ?? text('task'));
        },
        onError: (message, aborted) => { failure = aborted ? text('stopped') : message; },
      });
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    const noted = list.unsettled();
    const open = noted?.session === session ? noted : null; // else another page has settled it
    // The host is asked first: only what is read after the run has ended is the last of it.
    const over = open !== null && (await hostRuns(open.run).catch(() => null)) === false;
    const report = await latest();
    // When nobody can say whose game it was, nothing of it is kept in anybody's records
    if (report?.account) taskEnded({ account: report.account });
    await ended(report ?? null);
    if (over || hasEnded(report)) list.finish(session);
    if (report && !hasEnded(report)) failure ??= text('failed');
    // Every report that is read replaces the log, so how the run ended is written last.
    if (failure) addLine(failure);
    // Watched from its start, a run without a report was over before anything was done. Any other time nobody can say how much was.
    if (open && !report && (last || report === undefined)) addLine(text('lost'));
  });

  return {
    /** Goes on with the run that is not settled, if there is one, and starts another only when there is none. */
    start: (params: Record<string, unknown>, ended: Ended<R>): Promise<void> => go(list.unsettled(), params, ended),
    /** When a page is opened: goes on with the run that is not settled, and does nothing when there is none. */
    resume: async (ended: Ended<R>): Promise<void> => {
      const last = list.unsettled();
      if (last) await go(last, {}, ended);
    },
    stop: run.stop,
    running: run.running,
  };
}
