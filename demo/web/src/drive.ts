/** The page showed a problem of its own, in its own words. */
export class PageProblem extends Error {}
/** The page did not get to where it should. */
export class Stuck extends Error {}

const LOOK_MS = 100;
/** Slow enough to see what is being filled in. */
const FIELD_MS = 220;

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const all = <T extends Element>(selector: string): T[] => [...document.querySelectorAll<T>(`main ${selector}`)];

/** Waits until `look` finds something, or until the page shows a problem. */
export async function waitFor<T>(look: () => T | null | undefined | false, ms: number): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = look();
    if (found !== null && found !== undefined && found !== false) return found;
    if (all('.problem, .notice[role="alert"]').some((one) => one.textContent.trim() !== "")) throw new PageProblem();
    if (Date.now() > end) throw new Stuck();
    await pause(LOOK_MS);
  }
}

export const field = (name: string) => (): HTMLInputElement | HTMLTextAreaElement | null =>
  all<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`).find((one) => !one.matches(":disabled")) ?? null;

export const button = (label: RegExp) => (): HTMLButtonElement | null =>
  all<HTMLButtonElement>("button").find((one) => label.test(one.textContent.trim()) && !one.matches(":disabled")) ?? null;

export const link = (label: RegExp) => (): HTMLAnchorElement | null =>
  all<HTMLAnchorElement>("a").find((one) => label.test(one.textContent.trim())) ?? null;

export const text = (pattern: RegExp) => (): boolean => pattern.test(document.querySelector("main")?.textContent ?? "");

export const element = (selector: string) => (): Element | null => all(selector)[0] ?? null;

export function show(target: Element): void {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
}

/** Types in a field as a person does, so the page learns of it. */
export async function type(name: string, value: string, ms = 10_000): Promise<void> {
  const input = await waitFor(field(name), ms);
  show(input);
  const kind = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  // React replaces the setter of each field and would not notice a change made through it
  Object.getOwnPropertyDescriptor(kind.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await pause(FIELD_MS);
}

export async function press(label: RegExp, ms: number): Promise<void> {
  const target = await waitFor(button(label), ms);
  show(target);
  await pause(FIELD_MS * 2);
  // The page may have drawn it again meanwhile
  (await waitFor(button(label), ms)).click();
}

/** Leaves checked only the suppliers in `ids`. */
export async function invite(ids: string[], ms: number): Promise<void> {
  const boxes = () => all<HTMLInputElement>('input[name="supplier"]');
  await waitFor(() => ids.every((id) => boxes().some((box) => box.value === id)), ms);
  for (const box of boxes()) {
    if (box.checked === ids.includes(box.value)) continue;
    show(box);
    box.click();
    await pause(FIELD_MS);
  }
}
