const LOOKS = 20;
const LOOK_MS = 2000;

/** Looks every two seconds how something sent ended. "unknown" when 40 seconds do not tell. */
export async function until(done: () => Promise<boolean>, failed: () => Promise<boolean>): Promise<"done" | "refused" | "unknown"> {
  for (let look = 0; look < LOOKS; look++) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
    try {
      if (await done()) return "done";
      if (await failed()) return "refused";
    } catch {
      // The network did not answer this time: asked again
    }
  }
  return "unknown";
}
