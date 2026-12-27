import { Navigate, Route, Routes } from "react-router";
import { Auditor } from "./pages/Auditor.tsx";
import { Company } from "./pages/Company.tsx";
import { Home } from "./pages/Home.tsx";
import { NewRfq } from "./pages/NewRfq.tsx";
import { NotFound } from "./pages/NotFound.tsx";
import { RfqList } from "./pages/RfqList.tsx";
import { RfqPublic } from "./pages/RfqPublic.tsx";
import { Verify } from "./pages/Verify.tsx";
import { Wallet } from "./pages/Wallet.tsx";
import { Layout } from "./ui/Layout.tsx";

/** Every page of the app, by its address. */
export function Screens() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="auditor" element={<Auditor />} />
        <Route path="balance" element={<Navigate to="/wallet" replace />} />
        <Route path="company" element={<Company />} />
        <Route path="rfqs" element={<RfqList />} />
        <Route path="rfqs/new" element={<NewRfq />} />
        <Route path="rfqs/:id" element={<RfqPublic />} />
        <Route path="verify" element={<Verify />} />
        <Route path="wallet" element={<Wallet />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
