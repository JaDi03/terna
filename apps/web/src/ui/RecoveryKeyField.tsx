import { readRecoveryKey, RecoveryKeyError, type RecoveryProblem } from "@terna/client";
import { useState, type SyntheticEvent } from "react";

const PROBLEMS: Record<RecoveryProblem, string> = {
  "not-a-key": "There is no Terna recovery key there. It starts with terna-recovery-v1.",
  mistyped: "Part of the recovery key is missing or changed. Copy it again, whole.",
};

interface Props {
  action: string;
  /** Returns what is wrong with a well-formed key, or nothing when it was accepted. */
  onKey: (secret: Uint8Array<ArrayBuffer>) => string | undefined | Promise<string | undefined>;
}

/** Takes a recovery key from the saved file or pasted. It stays in the page. */
export function RecoveryKeyField({ action, onKey }: Props) {
  const [problem, setProblem] = useState("");

  const read = async (text: string) => {
    setProblem("");
    try {
      setProblem((await onKey(await readRecoveryKey(text))) ?? "");
    } catch (error) {
      setProblem(error instanceof RecoveryKeyError ? PROBLEMS[error.problem] : "The file could not be read. Try again.");
    }
  };
  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("recovery");
    void read(typeof value === "string" ? value : "");
  };

  return (
    <form onSubmit={submit}>
      <fieldset>
        <label>
          Recovery key file
          <input
            type="file"
            accept=".txt,text/plain"
            onChange={(event) => {
              const file = event.target.files?.[0];
              // Choosing the same file again must read it again
              event.target.value = "";
              if (file) void file.text().then(read, () => { setProblem("The file could not be read. Try again."); });
            }}
          />
        </label>
        <label>
          Or paste the key
          <input name="recovery" type="password" required autoComplete="off" />
        </label>
        <button type="submit" className="button">
          {action}
        </button>
      </fieldset>
      <p className="problem" role="alert">
        {problem}
      </p>
    </form>
  );
}
