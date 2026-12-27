import "@fontsource-variable/inter/wght.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "@terna/web/styles/app.css";
import "./tour.css";
import { Screens } from "@terna/web/Screens.tsx";
import { PoolProvider } from "@terna/web/session/PoolProvider.tsx";
import { SessionProvider } from "@terna/web/session/SessionProvider.tsx";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { DemoAuditorProvider } from "./DemoAuditorProvider.tsx";
import { Tour } from "./Tour.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <PoolProvider>
          <DemoAuditorProvider>
            <Tour />
            <Screens />
          </DemoAuditorProvider>
        </PoolProvider>
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
