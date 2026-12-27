import "@fontsource-variable/inter/wght.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "./styles/app.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { Screens } from "./Screens.tsx";
import { AuditorProvider } from "./session/AuditorProvider.tsx";
import { PoolProvider } from "./session/PoolProvider.tsx";
import { SessionProvider } from "./session/SessionProvider.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <PoolProvider>
          <AuditorProvider>
            <Screens />
          </AuditorProvider>
        </PoolProvider>
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
