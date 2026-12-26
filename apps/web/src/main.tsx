import "@fontsource-variable/inter/wght.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "./styles/app.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { Layout } from "./ui/Layout.tsx";
import { Auditor } from "./pages/Auditor.tsx";
import { Company } from "./pages/Company.tsx";
import { Home } from "./pages/Home.tsx";
import { NewRfq } from "./pages/NewRfq.tsx";
import { NotFound } from "./pages/NotFound.tsx";
import { RfqList } from "./pages/RfqList.tsx";
import { RfqPublic } from "./pages/RfqPublic.tsx";
import { Wallet } from "./pages/Wallet.tsx";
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
            <Routes>
              <Route element={<Layout />}>
                <Route index element={<Home />} />
                <Route path="auditor" element={<Auditor />} />
                <Route path="balance" element={<Navigate to="/wallet" replace />} />
                <Route path="company" element={<Company />} />
                <Route path="rfqs" element={<RfqList />} />
                <Route path="rfqs/new" element={<NewRfq />} />
                <Route path="rfqs/:id" element={<RfqPublic />} />
                <Route path="wallet" element={<Wallet />} />
                <Route path="*" element={<NotFound />} />
              </Route>
            </Routes>
          </AuditorProvider>
        </PoolProvider>
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
