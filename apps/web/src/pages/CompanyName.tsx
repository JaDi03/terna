import { isCompanyName } from "@terna/client";
import { useState, type SyntheticEvent } from "react";

export const NAME_PROBLEM = "Write your company's name with letters, numbers and spaces, up to 64 characters.";

interface Props {
  action: string;
  note: string;
  busy?: boolean;
  onName: (name: string) => void;
}

export function CompanyName({ action, note, busy = false, onName }: Props) {
  const [problem, setProblem] = useState("");
  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("company");
    const name = typeof value === "string" ? value.trim() : "";
    const good = isCompanyName(name);
    setProblem(good ? "" : NAME_PROBLEM);
    if (good) onName(name);
  };
  return (
    <form onSubmit={submit}>
      <fieldset disabled={busy}>
        <label>
          Company name
          <input name="company" required maxLength={64} autoComplete="organization" />
          <small>{note}</small>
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
