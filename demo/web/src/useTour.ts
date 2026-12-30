import { companyId, readRecoveryKey, ServerError } from "@terna/client";
import { network, reader } from "@terna/web/chain.ts";
import { usePool } from "@terna/web/session/pool.ts";
import { markRecoverySaved } from "@terna/web/session/recovery.ts";
import { useSession } from "@terna/web/session/session.ts";
import { explain } from "@terna/web/ui/problems.ts";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { buyerOf, cheat, draft, findRfq, introduce, open, perform, receipt, signIn, suppliersOf, type Hands } from "./actions.ts";
import { borrow, giveBack, renew } from "./api.ts";
import type { Cheat } from "./cheats.ts";
import { useDemoAuditor } from "./demo-auditor.ts";
import { PageProblem, pause, Stuck } from "./drive.ts";
import { readFacts, standOf, suppliersWith, type Fact, type Stand, type Step } from "./progress.ts";
import type { TestResult } from "./flow.ts";
import { isStray, savedRun, saveRun, stopsAtReload, type Run } from "./run.ts";
import { clearTurn, holdTurn, rememberTurn } from "./turn.ts";
import { testName } from "./words.ts";

const RENEW_MS = 45_000;
const LOOK_MS = 5000;
/** After a step, how long the contract may take to announce it. */
const CONFIRM_LOOKS = 20;
const CONFIRM_MS = 1500;
/** Between one step and the next when it goes on its own. */
const BREATH_MS = 1500;
/** To read what a security test tries, and how it ended. */
const TRYING_MS = 3000;
const READ_MS = 5000;
/** Less than this before the deadline, an attempt to open the quotes early could come late. */
const EARLY_MS = 10_000;
/** Stopping does not wait longer for the server: the next start gives the companies back if this one could not. */
const LEAVE_MS = 1000;

function problemOf(error: unknown): string {
  if (error instanceof PageProblem) return "The page below says what happened. Nothing is repeated: the tour checks the contract first.";
  if (error instanceof Stuck) return "This took longer than it should. Try again: the tour checks the contract first and repeats nothing.";
  return error instanceof ServerError ? explain(error) : "This did not finish. Try again: the tour checks the contract first and repeats nothing.";
}

interface Doing {
  stand: Stand;
  what: string;
  since: number;
}

/** The tour under way: where it stands, what it is doing and how to move it. */
export function useTour() {
  const { session, start, end } = useSession();
  const { pool, refresh } = usePool();
  const audit = useDemoAuditor();
  const navigate = useNavigate();
  const [run, setRun] = useState<Run | null>(savedRun);
  /** After a reload nothing goes on by itself: the person may have reloaded to stop it. */
  const [paused, setPaused] = useState(() => stopsAtReload(run));
  const [facts, setFacts] = useState<Fact[]>([]);
  const [doing, setDoing] = useState<Doing | null>(null);
  /** The security test under way, and its result once it is in. */
  const [test, setTest] = useState<{ cheat: Cheat; result: TestResult | null } | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [lost, setLost] = useState(false);
  const [now, setNow] = useState(Date.now);
  /** A receipt is on the page that checks it, brought there by the tour. */
  const [receiptShown, setReceiptShown] = useState(false);

  const live = useRef({ session, pool, refresh });
  useEffect(() => {
    live.current = { session, pool, refresh };
  });
  const hands = useMemo<Hands>(
    () => ({
      session: () => live.current.session,
      pool: () => live.current.pool,
      reopenPool: () => live.current.refresh(),
      start,
      signOut: end,
      audit,
      go: (path) => void navigate(path),
      say: (what) => {
        setDoing((last) => last && { ...last, what });
      },
    }),
    [start, end, audit, navigate],
  );

  const kept = useRef(run);
  const update = useCallback((next: Run | null) => {
    kept.current = next;
    saveRun(next);
    setRun(next);
  }, []);
  const change = (part: Partial<Run>) => {
    if (kept.current) update({ ...kept.current, ...part });
  };

  const look = useCallback(async ({ rfq, since, companies }: Run): Promise<Fact[]> => {
    if (!rfq) return [];
    const found = await readFacts(network, rfq.id, suppliersOf({ companies }).map(({ id }) => id), new Date(since));
    // Asked before the person moved on to another RFQ
    if (kept.current?.rfq?.id !== rfq.id) return found;
    // A node a little behind does not take back what another one already said
    setFacts((last) => (found.length >= last.length ? found : last));
    return found;
  }, []);

  const suppliers = run ? suppliersOf(run).map(({ id }) => id) : [];
  const stand = doing?.stand ?? standOf(run?.rfq ?? null, facts, suppliers, now);
  const working = doing !== null;
  const left = (run?.rfq?.closesAt ?? 0) - now;

  useEffect(() => {
    if (!run) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [run]);

  // Its own buttons are not the only way: the person may use the ones on the page
  useEffect(() => {
    if (!run?.rfq) return;
    const read = () =>
      void look(run).then(
        () => {
          if (run.over) clearInterval(timer);
        },
        () => undefined,
      );
    const timer = setInterval(read, LOOK_MS);
    read();
    return () => {
      clearInterval(timer);
    };
  }, [run, look]);

  const token = run && !run.over ? run.token : null;
  const underWay = token !== null;
  useEffect(() => (underWay ? holdTurn() : undefined), [underWay]);
  /** Nobody may be there: the companies go to the next person in a few minutes, unless this one goes on. */
  const resting = run !== null && run.auto && (paused || problem !== "" || stand === "late" || stand === "ended") && !working;
  useEffect(() => {
    if (token === null || resting) return;
    const keep = () =>
      void renew(token).then(
        (ours) => {
          if (!ours) setLost(true);
        },
        () => undefined,
      );
    keep();
    const timer = setInterval(keep, RENEW_MS);
    return () => {
      clearInterval(timer);
    };
  }, [token, resting]);

  // The end: the public page, with nobody signed in, and the companies free for the next person
  useEffect(() => {
    if (stand !== "done" || working || !run?.rfq || run.over) return;
    end();
    audit(null);
    void navigate(`/rfqs/${String(run.rfq.id)}`);
    scrollTo(0, 0);
    void giveBack(run.token).catch(() => undefined);
    update({ ...run, over: true });
  }, [stand, working, run, end, audit, navigate, update]);

  /** The companies borrowed again for the receipt, until they are given back. */
  const lent = useRef<string | null>(null);
  const stray = !working && isStray(run, session && companyId(session));
  useEffect(() => {
    if (!stray) return;
    end();
    void clearTurn().catch(() => undefined);
  }, [stray, end]);

  /** Makes a security test, once per RFQ. The purchase goes on whatever comes out of it. */
  const attempt = async (which: Cheat, id: number) => {
    const current = kept.current;
    if (!current || current.tried[which]) return;
    setTest({ cheat: which, result: null });
    let result: TestResult = "unanswered";
    try {
      const [blocked] = await Promise.all([cheat(which, hands, current, id), pause(TRYING_MS)]);
      result = blocked ? "passed" : "failed";
    } catch (error) {
      console.error("tour, security test:", error);
    }
    if (kept.current?.rfq?.id === id) {
      change({ tried: { ...kept.current.tried, [which]: result } });
      setTest({ cheat: which, result });
      hands.say(`${testName(which)} ${result === "unanswered" ? "got no answer" : result}`);
      await pause(READ_MS);
    }
    setTest(null);
  };

  const begin = async (auto: boolean) => {
    setDoing({ stand: "create", what: "Preparing the companies", since: Date.now() });
    setProblem("");
    setBusy(false);
    setLost(false);
    setPaused(false);
    setFacts([]);
    try {
      if (!(await clearTurn())) {
        setProblem("The demo is already running in another tab of this browser. Go to that tab, or close it and try again.");
        return;
      }
      const loan = await borrow();
      if (!loan) {
        update(null);
        setBusy(true);
        return;
      }
      rememberTurn(loan.token);
      const next: Run = { ...loan, since: Date.now() - 60_000, before: null, rfq: null, auto, tried: {}, over: false };
      for (const { id } of loan.companies) markRecoverySaved(id);
      // Before the tour is saved: if Terna's server does not answer, the next try starts from here again
      await introduce(suppliersOf(next));
      update(next);
      const buyer = buyerOf(next);
      await start(await readRecoveryKey(buyer.recoveryKey), buyer.name);
      void navigate("/rfqs/new");
      if (auto) return;
      await draft(hands, next);
      scrollTo(0, 0);
    } catch (error) {
      setProblem(problemOf(error));
    } finally {
      setDoing(null);
    }
  };

  /** Does a step and waits until the contract announces it. Before that, it looks whether it is already done. */
  const complete = async (step: Exclude<Step, "wait">) => {
    if (step === "create") {
      const made = kept.current && (await findRfq(kept.current));
      if (made) {
        change({ rfq: made });
        return;
      }
      if (kept.current?.before === null) change({ before: await reader.count() });
    }
    const current = kept.current;
    if (!current) return;
    const before = await look(current);
    if (step !== "create" && standOf(current.rfq, before, suppliers, Date.now()) !== step) return;
    // With a single quote there is no higher one to award to
    if (current.rfq && step === "award" && suppliersWith(before, "quoted").length > 1) await attempt("higher", current.rfq.id);
    if (current.rfq && step === "pay") await attempt("less", current.rfq.id);
    await perform(step, hands, current, before);
    hands.say("Reading the result from the contract");
    for (let i = 0; i < CONFIRM_LOOKS; i++) {
      if (step === "create") {
        const rfq = await findRfq(current);
        if (rfq) {
          change({ rfq });
          await look({ ...current, rfq });
          return;
        }
      } else if (standOf(current.rfq, await look(current), suppliers, Date.now()) !== step) return;
      await pause(CONFIRM_MS);
    }
    throw new Stuck();
  };

  /** The step that already failed once on its own: the next time, the person decides. */
  const failed = useRef<Step | null>(null);

  const act = async (step: Exclude<Step, "wait">) => {
    if (!run || doing) return;
    setProblem("");
    setDoing({ stand: step, what: "Checking the contract", since: Date.now() });
    try {
      await complete(step);
      failed.current = null;
    } catch (error) {
      console.error("tour:", error);
      if (run.auto && failed.current !== step) {
        failed.current = step;
        hands.say("Trying again");
        await pause(READ_MS);
      } else {
        setProblem(problemOf(error));
      }
    } finally {
      setDoing(null);
    }
  };

  const next = useEffectEvent(() => {
    if (stand === "late" || stand === "ended" || stand === "done" || stand === "wait") return;
    void act(stand);
  });
  const goesOn = run !== null && run.auto && !run.over && !lost && !paused && !working && problem === "";
  useEffect(() => {
    if (!goesOn) return;
    const timer = setTimeout(() => {
      next();
    }, BREATH_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [goesOn, stand]);

  const tryEarly = useEffectEvent(async () => {
    if (!run?.rfq || run.tried.early || left < EARLY_MS) return;
    setDoing({ stand: "wait", what: "Asking drand for its newest key", since: Date.now() });
    await attempt("early", run.rfq.id);
    setDoing(null);
  });
  const waiting = stand === "wait" && !working && !lost && !paused;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => void tryEarly(), BREATH_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [waiting]);

  const resume = () => {
    setPaused(false);
  };

  const another = () => {
    if (!run) return;
    setPaused(false);
    setFacts([]);
    setProblem("");
    update({ ...run, before: null, rfq: null, tried: {} });
    void signIn(hands, buyerOf(run)).then(() => navigate("/rfqs/new"));
  };

  /**
   * At the end, the winner's receipt. Its balance is open again for it, so the companies are borrowed again: two
   * people with them at once could spend the same notes. While someone else has them, `sample` is checked instead.
   */
  const showReceipt = async (sample: string | null) => {
    if (!run?.over || !run.rfq || doing) return;
    setProblem("");
    setDoing({ stand: "done", what: "Asking for the winner's keys", since: Date.now() });
    setReceiptShown(false);
    let release: (() => void) | null = null;
    try {
      const loan = (await clearTurn()) ? await borrow() : null;
      if (!loan) {
        // At the top of the page, where the tour says why it is not the receipt of this purchase
        setProblem(`Someone else is using the demo's companies now${sample === null ? ". Try again in a few minutes." : ", so below is a sample receipt, of an earlier purchase."}`);
        if (sample === null) return;
        await open(hands, sample);
        setReceiptShown(true);
        return;
      }
      lent.current = loan.token;
      rememberTurn(loan.token);
      release = holdTurn();
      const { companies } = loan;
      await receipt(hands, companies, run.rfq.id, () => void renew(loan.token).catch(() => undefined));
      setReceiptShown(true);
    } catch (error) {
      console.error("tour, receipt:", error);
      // The page of the winner closes with its session, and what it said goes with it
      setProblem(error instanceof ServerError ? explain(error) : "The receipt could not be made or checked this time. Your purchase is paid either way. Try again.");
    } finally {
      end();
      release?.();
      if (lent.current !== null) void giveBack(lent.current).catch(() => undefined);
      lent.current = null;
      setDoing(null);
    }
  };

  const leave = async () => {
    const token = run && !run.over ? run.token : lent.current;
    if (token !== null) await Promise.race([giveBack(token).catch(() => undefined), pause(LEAVE_MS)]);
    end();
    // A step that ends right now has nothing left to save
    kept.current = null;
    saveRun(null);
    // A new page: whatever step was under way ends with this one
    location.assign("/");
  };

  return { run, facts, stand, doing, test, problem, busy, lost, paused, now, left, begin, resume, act, another, showReceipt, receiptShown, leave };
}
