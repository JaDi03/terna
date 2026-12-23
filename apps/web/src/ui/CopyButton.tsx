import { useEffect, useState } from "react";

const SHOWN_MS = 2000;

interface Props {
  text: string;
  label: string;
  /** What to do when the browser does not allow copying. */
  otherwise: string;
}

export function CopyButton({ text, label, otherwise }: Props) {
  const [result, setResult] = useState<"copied" | "refused" | null>(null);

  useEffect(() => {
    if (result !== "copied") return;
    const timer = setTimeout(() => { setResult(null); }, SHOWN_MS);
    return () => { clearTimeout(timer); };
  }, [result]);

  const copy = async () => {
    setResult(null);
    try {
      await navigator.clipboard.writeText(text);
      setResult("copied");
    } catch {
      setResult("refused");
    }
  };

  return (
    <>
      <button type="button" className="button" onClick={() => void copy()}>
        {result === "copied" ? "Copied" : label}
      </button>
      <span role="status" className="visually-hidden">
        {result === "copied" && "Copied"}
      </span>
      {result === "refused" && (
        <p className="problem" role="alert">
          The browser did not let Terna copy it. {otherwise}
        </p>
      )}
    </>
  );
}
